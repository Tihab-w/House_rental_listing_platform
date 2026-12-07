const router = require('express').Router();
const path = require('path');
const fs = require('fs');
const db = require('../db');
const { auth, requireRole } = require('../middleware/auth');
const { BACKUP_DIR } = require('../config');

router.use(auth(), requireRole('admin'));

function notify(io, userId, { type, title, body, link }) {
  db.prepare('INSERT INTO notifications (user_id,type,title,body,link) VALUES (?,?,?,?,?)')
    .run(userId, type, title, body || '', link || '');
  const n = db.prepare('SELECT * FROM notifications WHERE id=last_insert_rowid()').get();
  io.to(`user_${userId}`).emit('notification', n);
}

// ---- Overview ----------------------------------------------------------
router.get('/stats', (_req, res) => {
  const one = (sql) => db.prepare(sql).get().c;
  const sum = (sql) => db.prepare(sql).get().s;

  res.json({
    totalUsers: one('SELECT COUNT(*) c FROM users'),
    totalOwners: one("SELECT COUNT(*) c FROM users WHERE role='owner'"),
    totalCustomers: one("SELECT COUNT(*) c FROM users WHERE role='customer'"),
    totalProps: one('SELECT COUNT(*) c FROM properties'),
    totalBookings: one('SELECT COUNT(*) c FROM bookings'),
    totalRevenue: sum("SELECT COALESCE(SUM(amount),0) s FROM service_fees WHERE status='paid'"),
    ownerFees: sum("SELECT COALESCE(SUM(amount),0) s FROM service_fees WHERE role='owner' AND status='paid'"),
    customerFees: sum("SELECT COALESCE(SUM(amount),0) s FROM service_fees WHERE role='customer' AND status='paid'"),
    pendingFees: one("SELECT COUNT(*) c FROM service_fees WHERE status='pending'"),
    bookingStatus: db.prepare('SELECT status, COUNT(*) c FROM bookings GROUP BY status').all(),
    monthlyRevenue: db.prepare(`SELECT strftime('%Y-%m', created_at) AS month, SUM(amount) AS amount
      FROM service_fees WHERE status='paid' GROUP BY month ORDER BY month DESC LIMIT 6`).all()
  });
});

router.get('/users', (_req, res) => {
  res.json(db.prepare('SELECT id, username, email, role, created_at FROM users ORDER BY created_at DESC').all());
});

// ---- Listings (view + hide/show) ---------------------------------------
router.get('/properties', (_req, res) => {
  const rows = db.prepare(`SELECT p.*, u.username AS owner_name, u.email AS owner_email
    FROM properties p JOIN users u ON u.id=p.owner_id ORDER BY p.created_at DESC`).all();
  res.json(rows.map(r => ({
    ...r,
    images: JSON.parse(r.images || '[]'),
    amenities: JSON.parse(r.amenities || '[]'),
    rules: JSON.parse(r.rules || '[]')
  })));
});

// Hide a listing (status 'rejected') or show it again ('available').
router.patch('/properties/:id/status', (req, res) => {
  const { status } = req.body;
  if (!['available', 'rejected'].includes(status)) return res.status(400).json({ error: 'Bad status' });
  const p = db.prepare('SELECT * FROM properties WHERE id=?').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Not found' });
  db.prepare('UPDATE properties SET status=? WHERE id=?').run(status, p.id);
  notify(req.io, p.owner_id, {
    type: 'payment',
    title: status === 'rejected' ? '🚫 Your listing was hidden' : '✅ Your listing is live',
    body: p.title, link: '/owner/properties'
  });
  res.json({ ok: true });
});

router.get('/bookings', (_req, res) => {
  res.json(db.prepare(`SELECT b.*, p.title AS property_title,
      u.username AS customer_name, u.email AS customer_email, o.username AS owner_name
    FROM bookings b
    JOIN properties p ON p.id=b.property_id
    JOIN users u ON u.id=b.customer_id
    JOIN users o ON o.id=p.owner_id
    ORDER BY b.created_at DESC`).all());
});

// ---- Service fees: pending ones first -----------------------------------
router.get('/fees', (_req, res) => {
  res.json(db.prepare(`SELECT sf.*, u.username, u.email, p.title AS property_title,
      b.check_in, b.check_out, bp.title AS booking_title
    FROM service_fees sf
    JOIN users u ON u.id=sf.user_id
    LEFT JOIN properties p ON p.id=sf.property_id
    LEFT JOIN bookings b ON b.id=sf.booking_id
    LEFT JOIN properties bp ON bp.id=b.property_id
    ORDER BY (sf.status='pending') DESC, sf.created_at DESC`).all());
});

// VERIFY: you checked your bank/Telebirr statement and the money arrived.
router.patch('/fees/:id/verify', (req, res) => {
  const fee = db.prepare('SELECT * FROM service_fees WHERE id=?').get(req.params.id);
  if (!fee) return res.status(404).json({ error: 'Not found' });
  if (fee.status !== 'pending') return res.status(400).json({ error: `Already ${fee.status}.` });

  let booking = null;
  if (fee.role === 'customer') {
    booking = db.prepare('SELECT * FROM bookings WHERE id=?').get(fee.booking_id);
    if (!booking) return res.status(404).json({ error: 'Booking not found.' });
    if (booking.status !== 'pending') {
      return res.status(400).json({
        error: `This booking is already ${booking.status}. Reject this fee (and refund the customer if money arrived).`
      });
    }
  }

  db.transaction(() => {
    db.prepare("UPDATE service_fees SET status='paid', verified_at=CURRENT_TIMESTAMP, verified_by=? WHERE id=?")
      .run(req.user.id, fee.id);
    if (fee.role === 'owner' && fee.property_id) {
      db.prepare("UPDATE properties SET status='available' WHERE id=? AND status='pending_payment'").run(fee.property_id);
    }
    if (fee.role === 'customer') {
      db.prepare("UPDATE payments SET status='paid' WHERE booking_id=? AND status='pending'").run(fee.booking_id);
      db.prepare("UPDATE bookings SET status='confirmed' WHERE id=?").run(fee.booking_id);
    }
  })();

  notify(req.io, fee.user_id, {
    type: 'payment', title: '✅ Payment verified',
    body: fee.role === 'owner' ? 'Your listing is now live.' : 'Your booking is confirmed. Pay the rent directly to the owner as agreed.',
    link: fee.role === 'owner' ? '/owner/properties' : '/bookings'
  });
  if (booking) {
    const prop = db.prepare('SELECT owner_id, title FROM properties WHERE id=?').get(booking.property_id);
    notify(req.io, prop.owner_id, {
      type: 'booking', title: '✅ Booking confirmed',
      body: `${prop.title}: ${booking.check_in} → ${booking.check_out}`, link: '/owner/bookings'
    });
    req.io.to(`user_${booking.customer_id}`).emit('booking:update', { bookingId: booking.id, status: 'confirmed' });
  }
  res.json({ ok: true });
});

// REJECT: the money was not found / wrong amount. The user can submit again.
router.patch('/fees/:id/reject', (req, res) => {
  const reason = String(req.body.reason || '').trim().slice(0, 200);
  if (!reason) return res.status(400).json({ error: 'Please write a short reason.' });

  const fee = db.prepare('SELECT * FROM service_fees WHERE id=?').get(req.params.id);
  if (!fee) return res.status(404).json({ error: 'Not found' });
  if (fee.status !== 'pending') return res.status(400).json({ error: `Already ${fee.status}.` });

  db.transaction(() => {
    db.prepare("UPDATE service_fees SET status='failed', reject_reason=?, verified_at=CURRENT_TIMESTAMP, verified_by=? WHERE id=?")
      .run(reason, req.user.id, fee.id);
    if (fee.role === 'customer') {
      db.prepare("UPDATE payments SET status='failed' WHERE booking_id=? AND status='pending'").run(fee.booking_id);
    }
  })();

  notify(req.io, fee.user_id, {
    type: 'payment', title: '❌ Payment not verified',
    body: `${reason} You can submit the correct reference again.`,
    link: fee.role === 'owner' ? '/owner/properties' : `/checkout/${fee.booking_id}`
  });
  res.json({ ok: true });
});

// ---- Download a fresh copy of the database (keep it somewhere safe!) ----
router.get('/backup', (_req, res) => {
  const name = `rental-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.db`;
  const file = path.join(BACKUP_DIR, name);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  res.download(file, name, () => fs.unlink(file, () => {}));
});

module.exports = router;
