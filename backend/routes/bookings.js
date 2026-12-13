const router = require('express').Router();
const db = require('../db');
const { auth, requireRole } = require('../middleware/auth');
const cfg = require('../config');

function notify(io, userId, payload) {
  db.prepare(`INSERT INTO notifications (user_id,type,title,body,link)
    VALUES (?,?,?,?,?)`).run(
    userId, payload.type, payload.title, payload.body || '', payload.link || ''
  );
  const n = db.prepare('SELECT * FROM notifications WHERE id=last_insert_rowid()').get();
  io.to(`user_${userId}`).emit('notification', n);
}

// If money was already verified for a booking that is declined/cancelled, tell the admin.
function refundCheck(io, b) {
  const paid = db.prepare("SELECT 1 FROM service_fees WHERE booking_id=? AND role='customer' AND status='paid'").get(b.id)
            || db.prepare("SELECT 1 FROM payments WHERE booking_id=? AND status='paid'").get(b.id);
  if (!paid) return;
  db.prepare("SELECT id FROM users WHERE role='admin'").all().forEach(a =>
    notify(io, a.id, { type: 'revenue', title: '↩️ Refund may be needed',
      body: `Booking #${b.id} was ended after a payment was verified.`, link: '/admin?tab=fees' }));
}

// Price of a stay: monthly price, 30 days = 1 month, plus the 5% service fee.
function priceFor(prop, check_in, check_out) {
  const days = Math.ceil((new Date(check_out) - new Date(check_in)) / 86400000);
  const months = Math.max(1, Math.round(days / 30 * 10) / 10);
  const subtotal = months * prop.price_per_night;
  const serviceFee = Math.round(subtotal * cfg.CUSTOMER_FEE_RATE * 100) / 100;
  return { days, months, subtotal, serviceFee, total: subtotal + serviceFee };
}

function overlaps(propertyId, checkIn, checkOut, ignoreId = null) {
  const q = `SELECT 1 FROM bookings
    WHERE property_id=? AND status IN ('pending','confirmed')
    AND NOT (status='pending' AND created_at < datetime('now','-2 day')
        AND NOT EXISTS (SELECT 1 FROM service_fees sf WHERE sf.booking_id=bookings.id AND sf.role='customer' AND sf.status IN ('pending','paid')))
    AND NOT (check_out <= ? OR check_in >= ?)
    ${ignoreId ? 'AND id != ?' : ''}`;
  const args = ignoreId
    ? [propertyId, checkIn, checkOut, ignoreId]
    : [propertyId, checkIn, checkOut];
  return !!db.prepare(q).get(...args);
}

router.post('/', auth(), (req, res) => {
  const { property_id, check_in, check_out, guests = 1 } = req.body;

  if (!property_id || !check_in || !check_out)
    return res.status(400).json({ error: 'Missing fields' });
  if (new Date(check_in) >= new Date(check_out))
    return res.status(400).json({ error: 'check_out must be after check_in' });
  if (new Date(check_in) < new Date(new Date().toDateString()))
    return res.status(400).json({ error: 'check_in cannot be in the past' });

  // RULE 1: one booking is at most 3 months (90 days).
  const nights = Math.round((new Date(check_out) - new Date(check_in)) / 86400000);
  if (nights > cfg.MAX_BOOKING_DAYS)
    return res.status(400).json({ error: `One booking can be at most 3 months (90 days). To stay longer, extend during the last ${cfg.EXTEND_WINDOW_DAYS} days of your stay.` });

  const prop = db.prepare('SELECT * FROM properties WHERE id=?').get(property_id);
  if (!prop) return res.status(404).json({ error: 'Property not found' });
  if (prop.owner_id === req.user.id)
    return res.status(400).json({ error: 'Cannot book your own property' });
  if (guests > prop.max_guests)
    return res.status(400).json({ error: `Max ${prop.max_guests} guests allowed` });
  if (overlaps(property_id, check_in, check_out))
    return res.status(409).json({ error: 'Dates unavailable. Please select other dates.' });

  // RULE 2: continuing a stay is only possible in the LAST 7 DAYS before it ends.
  // A new booking that starts right after (within 7 days of) the customer's own
  // booking at the same home counts as a continuation.
  const prev = db.prepare(`SELECT id, check_out FROM bookings
    WHERE customer_id=? AND property_id=? AND status IN ('pending','confirmed','completed')
      AND check_out <= ? AND check_out >= date(?, ?)
    ORDER BY check_out DESC LIMIT 1`).get(req.user.id, property_id, check_in, check_in, `-${cfg.EXTEND_GAP_DAYS} day`);
  if (prev) {
    const opens = new Date(new Date(prev.check_out).getTime() - cfg.EXTEND_WINDOW_DAYS * 86400000).toISOString().slice(0, 10);
    const today = new Date().toISOString().slice(0, 10);
    if (today < opens) {
      return res.status(400).json({
        error: `You can continue this stay only during the last ${cfg.EXTEND_WINDOW_DAYS} days before it ends (from ${opens}).`
      });
    }
  }

  // The `price_per_night` field in the database represents the MONTHLY price.
  const { subtotal, serviceFee, total } = priceFor(prop, check_in, check_out);

  const info = db.prepare(`INSERT INTO bookings
    (property_id,customer_id,check_in,check_out,guests,total_price,status)
    VALUES (?,?,?,?,?,?,'pending')`).run(
    property_id, req.user.id, check_in, check_out, guests, total
  );

  const booking = db.prepare('SELECT * FROM bookings WHERE id=?').get(info.lastInsertRowid);

  notify(req.io, prop.owner_id, {
    type: 'booking',
    title: '📩 New booking request',
    body: `${req.user.username} requested ${prop.title} (${check_in} → ${check_out})`,
    link: '/owner/bookings'
  });

  req.io.to(`user_${prop.owner_id}`).emit('booking:new', { booking, property: prop });

  res.json({ booking, subtotal, serviceFee, total });
});

// ---------------------------------------------------------------------------
// EXTENDING A STAY
// During the last 7 days of a confirmed booking (any length) the customer can extend.
// The extension is a NEW booking that starts the day the old one ends. It goes through
// the same two steps again: service fee (5%) to the platform, then the rent to the owner.
// ---------------------------------------------------------------------------
const DAY = 86400000;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const HOLDS_DATES = `status IN ('pending','confirmed')
  AND NOT (status='pending' AND created_at < datetime('now','-2 day')
    AND NOT EXISTS (SELECT 1 FROM service_fees sf WHERE sf.booking_id=bookings.id AND sf.role='customer' AND sf.status IN ('pending','paid')))`;

function extensionState(bookingId, customerId) {
  const old = db.prepare(`SELECT b.*, p.title, p.price_per_night, p.max_guests, p.owner_id
    FROM bookings b JOIN properties p ON p.id=b.property_id
    WHERE b.id=? AND b.customer_id=?`).get(bookingId, customerId);
  if (!old) return { code: 404, error: 'Booking not found.' };

  const W = cfg.EXTEND_WINDOW_DAYS;
  const opens = isoDay(Date.parse(old.check_out) - W * DAY);
  const today = isoDay(Date.now());
  const check_in = old.check_out;                 // the extension starts when the stay ends
  const base = { old, opens, check_in };

  if (!['confirmed', 'completed'].includes(old.status))
    return { ...base, can: false, reason: 'Only a confirmed booking can be extended.' };
  if (today > old.check_out)
    return { ...base, can: false, reason: 'This stay has already ended. Please make a new booking.' };
  if (today < opens)
    return { ...base, can: false, reason: `You can extend during the last ${W} days of your stay (from ${opens}).` };

  const already = db.prepare(`SELECT id FROM bookings
    WHERE customer_id=? AND property_id=? AND id!=? AND ${HOLDS_DATES}
      AND check_in >= ? AND check_in <= date(?, ?)`)
    .get(old.customer_id, old.property_id, old.id, check_in, check_in, `+${cfg.EXTEND_GAP_DAYS} day`);
  if (already) return { ...base, can: false, reason: 'You already booked the next period.' };

  const next = db.prepare(`SELECT MIN(check_in) AS d FROM bookings
    WHERE property_id=? AND id!=? AND ${HOLDS_DATES} AND check_in >= ?`).get(old.property_id, old.id, check_in).d;
  let max = isoDay(Date.parse(check_in) + cfg.MAX_BOOKING_DAYS * DAY);
  if (next && next < max) max = next;
  if (max <= check_in)
    return { ...base, can: false, reason: 'Someone else has booked this home right after your stay, so it cannot be extended.' };

  return { ...base, can: true, max_check_out: max, available_until: next || null };
}

router.get('/:id/extend-info', auth(), requireRole('customer'), (req, res) => {
  const s = extensionState(req.params.id, req.user.id);
  if (s.code) return res.status(s.code).json({ error: s.error });
  res.json({
    can_extend: !!s.can, reason: s.reason || null,
    opens: s.opens, check_in: s.check_in,
    max_check_out: s.max_check_out || null, available_until: s.available_until || null,
    price_per_month: s.old.price_per_night, fee_rate: cfg.CUSTOMER_FEE_RATE,
    guests: s.old.guests, title: s.old.title
  });
});

router.post('/:id/extend', auth(), requireRole('customer'), (req, res) => {
  const s = extensionState(req.params.id, req.user.id);
  if (s.code) return res.status(s.code).json({ error: s.error });
  if (!s.can) return res.status(400).json({ error: s.reason });

  const check_out = String(req.body.check_out || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(check_out) || Number.isNaN(Date.parse(check_out)))
    return res.status(400).json({ error: 'Choose the new end date.' });
  if (check_out <= s.check_in)
    return res.status(400).json({ error: `The new end date must be after ${s.check_in}.` });
  if (check_out > s.max_check_out)
    return res.status(400).json({
      error: s.available_until && s.available_until === s.max_check_out
        ? `Someone else booked this home from ${s.available_until}, so you can extend until then at most.`
        : `One booking can be at most 3 months (90 days), so you can extend until ${s.max_check_out} at most.`
    });
  if (overlaps(s.old.property_id, s.check_in, check_out))
    return res.status(409).json({ error: 'Dates unavailable. Please select another end date.' });

  const { subtotal, serviceFee, total } = priceFor(s.old, s.check_in, check_out);
  const info = db.prepare(`INSERT INTO bookings
    (property_id,customer_id,check_in,check_out,guests,total_price,status,extends_booking_id)
    VALUES (?,?,?,?,?,?,'pending',?)`)
    .run(s.old.property_id, req.user.id, s.check_in, check_out, s.old.guests, total, s.old.id);
  const booking = db.prepare('SELECT * FROM bookings WHERE id=?').get(info.lastInsertRowid);

  notify(req.io, s.old.owner_id, {
    type: 'booking', title: '🔁 Stay extension requested',
    body: `${req.user.username} wants to extend ${s.old.title} (${s.check_in} → ${check_out})`,
    link: '/owner/bookings'
  });
  res.json({ booking, subtotal, serviceFee, total });
});

router.get('/availability/:propertyId', (req, res) => {
  const bookings = db.prepare(`
    SELECT check_in, check_out FROM bookings 
    WHERE property_id = ? AND status IN ('pending', 'confirmed')
    AND NOT (status='pending' AND created_at < datetime('now','-2 day')
        AND NOT EXISTS (SELECT 1 FROM service_fees sf WHERE sf.booking_id=bookings.id AND sf.role='customer' AND sf.status IN ('pending','paid')))
  `).all(req.params.propertyId);
  res.json(bookings);
});

router.get('/mine', auth(), (req, res) => {
  const rows = db.prepare(`
    SELECT b.*, p.title, p.city, p.images, p.owner_id, p.contact_phone AS owner_phone,
           u.username AS owner_name,
           pay.status AS payment_status,
           pay.method AS payment_method,
           pay.transaction_ref,
           (SELECT status FROM service_fees WHERE booking_id=b.id AND role='customer' ORDER BY id DESC LIMIT 1) AS fee_status,
           (SELECT transaction_ref FROM service_fees WHERE booking_id=b.id AND role='customer' ORDER BY id DESC LIMIT 1) AS fee_ref,
           (SELECT reject_reason FROM service_fees WHERE booking_id=b.id AND role='customer' ORDER BY id DESC LIMIT 1) AS fee_reject_reason,
           pay.reject_reason AS rent_reject_reason
    FROM bookings b
    JOIN properties p ON p.id = b.property_id
    JOIN users u ON u.id = p.owner_id
    LEFT JOIN payments pay ON pay.id = (SELECT MAX(id) FROM payments WHERE booking_id = b.id)
    WHERE b.customer_id = ?
    ORDER BY b.created_at DESC
  `).all(req.user.id);

  res.json(rows.map(r => ({
    ...r,
    images: JSON.parse(r.images || '[]')
  })));
});

router.get('/owner', auth(), requireRole('owner'), (req, res) => {
  const rows = db.prepare(`
    SELECT b.*,
           p.title, p.images,
           u.username AS customer_name,
           u.email AS customer_email,
           pay.id AS payment_id,
           pay.status AS payment_status,
           pay.method AS payment_method,
           pay.payer_name AS rent_payer_name,
           pay.payer_account AS rent_payer_account,
           pay.payer_phone AS rent_payer_phone,
           pay.transaction_ref,
           (SELECT status FROM service_fees WHERE booking_id=b.id AND role='customer' ORDER BY id DESC LIMIT 1) AS fee_status,
           (SELECT transaction_ref FROM service_fees WHERE booking_id=b.id AND role='customer' ORDER BY id DESC LIMIT 1) AS fee_ref,
           (SELECT reject_reason FROM service_fees WHERE booking_id=b.id AND role='customer' ORDER BY id DESC LIMIT 1) AS fee_reject_reason,
           pay.reject_reason AS rent_reject_reason
    FROM bookings b
    JOIN properties p ON p.id = b.property_id
    JOIN users u ON u.id = b.customer_id
    LEFT JOIN payments pay ON pay.id = (SELECT MAX(id) FROM payments WHERE booking_id = b.id)
    WHERE p.owner_id = ?
    ORDER BY b.created_at DESC
  `).all(req.user.id);

  res.json(rows.map(r => ({
    ...r,
    images: JSON.parse(r.images || '[]')
  })));
});

router.patch('/:id/status', auth(), requireRole('owner'), (req, res) => {
  const { status } = req.body;
  if (!['declined', 'completed'].includes(status))
    return res.status(400).json({ error: 'Bad status' });

  const b = db.prepare(`
    SELECT b.*, p.owner_id, p.title
    FROM bookings b
    JOIN properties p ON p.id = b.property_id
    WHERE b.id = ?
  `).get(req.params.id);

  if (!b) return res.status(404).json({ error: 'Booking not found' });
  if (b.owner_id !== req.user.id)
    return res.status(403).json({ error: 'Forbidden' });

  // Bookings are confirmed by the admin (after the fee AND the rent payment are verified).
  if (status === 'completed' && b.status !== 'confirmed')
    return res.status(400).json({ error: 'Only a confirmed booking can be marked completed.' });
  if (b.status === 'completed' || b.status === 'cancelled' || b.status === 'declined')
    return res.status(400).json({ error: `This booking is already ${b.status}.` });

  db.prepare('UPDATE bookings SET status=? WHERE id=?').run(status, req.params.id);

  // Declined after the customer already paid the fee: the admin must refund manually.
  if (status === 'declined') {
    refundCheck(req.io, b);
  }

  const titles = {
    declined: '❌ Booking declined',
    completed: '⭐ Stay completed'
  };

  notify(req.io, b.customer_id, {
    type: 'booking',
    title: titles[status],
    body: `${b.title}: ${b.check_in} → ${b.check_out}`,
    link: '/bookings'
  });

  req.io.to(`user_${b.customer_id}`).emit('booking:update', { bookingId: b.id, status });
  res.json({ ok: true });
});

router.patch('/:id/cancel', auth(), (req, res) => {
  const b = db.prepare(`
    SELECT b.*, p.owner_id, p.title
    FROM bookings b
    JOIN properties p ON p.id = b.property_id
    WHERE b.id = ?
  `).get(req.params.id);

  if (!b) return res.status(404).json({ error: 'Booking not found' });
  if (b.customer_id !== req.user.id)
    return res.status(403).json({ error: 'Forbidden' });
  if (['cancelled', 'completed'].includes(b.status))
    return res.status(400).json({ error: 'Cannot cancel this booking' });

  db.prepare("UPDATE bookings SET status='cancelled' WHERE id=?").run(req.params.id);
  refundCheck(req.io, b);

  notify(req.io, b.owner_id, {
    type: 'booking',
    title: '🚫 Booking cancelled',
    body: `${b.title} (${b.check_in} → ${b.check_out})`,
    link: '/owner/bookings'
  });

  req.io.to(`user_${b.owner_id}`).emit('booking:update', { bookingId: b.id, status: 'cancelled' });
  res.json({ ok: true });
});

router.get('/:id', auth(), (req, res) => {
  const b = db.prepare(`
    SELECT b.*,
           p.title, p.images, p.owner_id, p.price_per_night, p.city,
           u.username AS owner_name,
           c.username AS customer_name,
           pay.id AS payment_id,
           pay.status AS payment_status,
           pay.method AS payment_method,
           pay.transaction_ref,
           (SELECT status FROM service_fees WHERE booking_id=b.id AND role='customer' ORDER BY id DESC LIMIT 1) AS fee_status,
           (SELECT transaction_ref FROM service_fees WHERE booking_id=b.id AND role='customer' ORDER BY id DESC LIMIT 1) AS fee_ref,
           (SELECT reject_reason FROM service_fees WHERE booking_id=b.id AND role='customer' ORDER BY id DESC LIMIT 1) AS fee_reject_reason,
           pay.reject_reason AS rent_reject_reason
    FROM bookings b
    JOIN properties p ON p.id = b.property_id
    JOIN users u ON u.id = p.owner_id
    JOIN users c ON c.id = b.customer_id
    LEFT JOIN payments pay ON pay.id = (SELECT MAX(id) FROM payments WHERE booking_id = b.id)
    WHERE b.id = ?
  `).get(req.params.id);

  if (!b) return res.status(404).json({ error: 'Booking not found' });
  if (b.customer_id !== req.user.id && b.owner_id !== req.user.id)
    return res.status(403).json({ error: 'Forbidden' });

  res.json({ ...b, images: JSON.parse(b.images || '[]') });
});

module.exports = router;