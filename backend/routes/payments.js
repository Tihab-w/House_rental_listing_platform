const router = require('express').Router();
const db = require('../db');
const { auth, requireRole } = require('../middleware/auth');
const cfg = require('../config');

// ------------------------------------------------------------------
// MANUAL PAYMENTS
// Nothing is ever "paid" automatically. The customer/owner sends money to
// YOUR CBE account / Telebirr, then submits the transaction reference.
// The payment stays PENDING until the admin checks the bank/Telebirr
// statement and clicks Verify in the Admin dashboard.
// ------------------------------------------------------------------

const round2 = (n) => Math.round(n * 100) / 100;

// A transaction reference: letters/digits (and - _ . /), 6–40 chars. Stored in UPPERCASE.
function cleanRef(raw) {
  const ref = String(raw || '').replace(/\s+/g, '').toUpperCase();
  return /^[A-Z0-9\-_./]{6,40}$/.test(ref) ? ref : null;
}

function cleanPhone(raw) {
  const p = String(raw || '').replace(/[\s()-]/g, '');
  if (!p) return '';
  return /^\+?\d{9,15}$/.test(p) ? p : null;
}

function notify(io, userId, { type, title, body, link }) {
  db.prepare('INSERT INTO notifications (user_id,type,title,body,link) VALUES (?,?,?,?,?)')
    .run(userId, type, title, body || '', link || '');
  const n = db.prepare('SELECT * FROM notifications WHERE id=last_insert_rowid()').get();
  io.to(`user_${userId}`).emit('notification', n);
}

function notifyAdmins(io, payload) {
  db.prepare("SELECT id FROM users WHERE role='admin'").all().forEach(a => notify(io, a.id, payload));
}

// Reference already used by a pending/paid fee?
const refInUse = (ref) =>
  !!db.prepare("SELECT 1 FROM service_fees WHERE transaction_ref=? AND status IN ('pending','paid')").get(ref);

// ---- What the customer/owner needs to see to pay -----------------------
router.get('/instructions', auth(), (_req, res) => {
  res.json({
    currency: 'ETB',
    methods: cfg.payeeMethods(),
    customer_fee_rate: cfg.CUSTOMER_FEE_RATE,
    owner_listing_fee: cfg.OWNER_LISTING_FEE,
    support_phone: process.env.SUPPORT_PHONE || ''
  });
});

// ---- Customer: submit the booking service-fee payment ------------------
router.post('/', auth(), requireRole('customer'), (req, res) => {
  const { booking_id, method } = req.body;
  const ref = cleanRef(req.body.reference);
  const phone = cleanPhone(req.body.payer_phone);

  const methods = cfg.payeeMethods();
  if (!methods.length) return res.status(503).json({ error: 'Payments are not set up yet. Please contact the admin.' });
  if (!methods.some(m => m.id === method)) return res.status(400).json({ error: 'Choose a payment method.' });
  if (!ref) return res.status(400).json({ error: 'Enter the transaction reference from your receipt (6–40 letters/numbers).' });
  if (phone === null) return res.status(400).json({ error: 'Phone number looks wrong.' });

  const b = db.prepare(`SELECT b.*, p.owner_id, p.title FROM bookings b
    JOIN properties p ON p.id=b.property_id WHERE b.id=? AND b.customer_id=?`).get(booking_id, req.user.id);
  if (!b) return res.status(404).json({ error: 'Booking not found.' });
  if (b.status !== 'pending') return res.status(400).json({ error: `This booking is ${b.status}, so it cannot be paid.` });

  const open = db.prepare("SELECT 1 FROM payments WHERE booking_id=? AND status IN ('pending','paid')").get(b.id);
  if (open) return res.status(400).json({ error: 'A payment for this booking was already submitted.' });
  if (refInUse(ref)) return res.status(409).json({ error: 'This transaction reference was already used.' });

  // total_price = rent + 5% service fee. The customer pays only the fee here;
  // the rent itself is paid directly to the owner.
  const rent = round2(b.total_price / (1 + cfg.CUSTOMER_FEE_RATE));
  const fee = round2(b.total_price - rent);

  const save = db.transaction(() => {
    const info = db.prepare(`INSERT INTO payments (booking_id,method,amount,status,transaction_ref)
      VALUES (?,?,?,'pending',?)`).run(b.id, method, b.total_price, ref);
    db.prepare(`INSERT INTO service_fees (user_id,booking_id,role,amount,method,status,transaction_ref,payer_phone)
      VALUES (?,?,'customer',?,?,'pending',?,?)`).run(req.user.id, b.id, fee, method, ref, phone);
    return info.lastInsertRowid;
  });

  let paymentId;
  try { paymentId = save(); }
  catch (e) {
    if (String(e.code || e.message).includes('CONSTRAINT')) return res.status(409).json({ error: 'This transaction reference was already used.' });
    throw e;
  }

  notifyAdmins(req.io, {
    type: 'revenue', title: `💵 Verify service fee: ${fee} ETB`,
    body: `Booking #${b.id} • ${method.toUpperCase()} • Ref ${ref}`, link: '/admin'
  });
  notify(req.io, b.owner_id, {
    type: 'payment', title: '⏳ Customer submitted payment',
    body: `${b.title}: waiting for the admin to verify the service fee.`, link: '/owner/bookings'
  });

  const payment = db.prepare('SELECT * FROM payments WHERE id=?').get(paymentId);
  res.json({ payment, confirmed: false, serviceFee: fee, rent });
});

// ---- Owner: submit the one-time listing-fee payment ---------------------
router.post('/listing', auth(), requireRole('owner'), (req, res) => {
  const { property_id, method } = req.body;
  const ref = cleanRef(req.body.reference);
  const phone = cleanPhone(req.body.payer_phone);

  const methods = cfg.payeeMethods();
  if (!methods.length) return res.status(503).json({ error: 'Payments are not set up yet. Please contact the admin.' });
  if (!methods.some(m => m.id === method)) return res.status(400).json({ error: 'Choose a payment method.' });
  if (!ref) return res.status(400).json({ error: 'Enter the transaction reference from your receipt (6–40 letters/numbers).' });
  if (phone === null) return res.status(400).json({ error: 'Phone number looks wrong.' });

  const p = db.prepare('SELECT * FROM properties WHERE id=? AND owner_id=?').get(property_id, req.user.id);
  if (!p) return res.status(404).json({ error: 'Listing not found.' });
  if (p.status === 'available') return res.status(400).json({ error: 'This listing is already live.' });
  if (p.status === 'rejected') return res.status(400).json({ error: 'This listing was hidden by the admin. Please contact support.' });

  const open = db.prepare(`SELECT 1 FROM service_fees WHERE property_id=? AND role='owner' AND status IN ('pending','paid')`).get(p.id);
  if (open) return res.status(400).json({ error: 'A listing-fee payment was already submitted for this listing.' });
  if (refInUse(ref)) return res.status(409).json({ error: 'This transaction reference was already used.' });

  try {
    db.prepare(`INSERT INTO service_fees (user_id,property_id,role,amount,method,status,transaction_ref,payer_phone)
      VALUES (?,?,'owner',?,?,'pending',?,?)`).run(req.user.id, p.id, cfg.OWNER_LISTING_FEE, method, ref, phone);
  } catch (e) {
    if (String(e.code || e.message).includes('CONSTRAINT')) return res.status(409).json({ error: 'This transaction reference was already used.' });
    throw e;
  }

  notifyAdmins(req.io, {
    type: 'revenue', title: `🏠 Verify listing fee: ${cfg.OWNER_LISTING_FEE} ETB`,
    body: `${p.title} • ${method.toUpperCase()} • Ref ${ref}`, link: '/admin'
  });
  res.json({ ok: true, fee: cfg.OWNER_LISTING_FEE });
});

// ---- Payments of one booking (customer, that property's owner, or admin) --
router.get('/booking/:bookingId', auth(), (req, res) => {
  const b = db.prepare(`SELECT b.customer_id, p.owner_id FROM bookings b
    JOIN properties p ON p.id=b.property_id WHERE b.id=?`).get(req.params.bookingId);
  if (!b) return res.status(404).json({ error: 'Booking not found.' });
  const allowed = req.user.role === 'admin' || b.customer_id === req.user.id || b.owner_id === req.user.id;
  if (!allowed) return res.status(403).json({ error: 'Forbidden' });
  res.json(db.prepare('SELECT * FROM payments WHERE booking_id=? ORDER BY id DESC').all(req.params.bookingId));
});

module.exports = router;
