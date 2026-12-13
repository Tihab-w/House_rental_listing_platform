const router = require('express').Router();
const path = require('path');
const fs = require('fs');
const db = require('../db');
const { auth, requireRole } = require('../middleware/auth');
const { BACKUP_DIR } = require('../config');
const { notify, markHandled } = require('../notify');

router.use(auth(), requireRole('admin'));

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
      u.username AS customer_name, u.email AS customer_email, o.username AS owner_name,
      (SELECT status FROM service_fees WHERE booking_id=b.id AND role='customer' ORDER BY id DESC LIMIT 1) AS fee_status,
      (SELECT status FROM payments WHERE booking_id=b.id ORDER BY id DESC LIMIT 1) AS rent_status
    FROM bookings b
    JOIN properties p ON p.id=b.property_id
    JOIN users u ON u.id=b.customer_id
    JOIN users o ON o.id=p.owner_id
    ORDER BY b.created_at DESC`).all());
});

// ---- Payments to check: pending first ------------------------------------
// Only money paid to YOU (the admin): customers' service fees and owners' listing fees.
// The RENT is paid to the owner and is confirmed by the owner, not by the admin.
// Checked (verified/rejected) rows stay in the list for ONE MONTH after they were
// handled, then move to the archive (?archive=1). They still count in all totals.
const PAYMENT_ROWS = `
  SELECT 'fee' AS kind, sf.id, sf.role, sf.amount, sf.method, sf.status, sf.transaction_ref,
         sf.payer_name, sf.payer_account, sf.payer_phone, sf.reject_reason, sf.created_at, sf.verified_at,
         u.username, u.email, p.title AS property_title,
         sf.booking_id, b.check_in, b.check_out, bp.title AS booking_title
  FROM service_fees sf
  JOIN users u ON u.id=sf.user_id
  LEFT JOIN properties p ON p.id=sf.property_id
  LEFT JOIN bookings b ON b.id=sf.booking_id
  LEFT JOIN properties bp ON bp.id=b.property_id`;

router.get('/fees', (req, res) => {
  const where = req.query.archive
    ? "status!='pending' AND verified_at IS NOT NULL AND verified_at < datetime('now','-1 month')"
    : "status='pending' OR (verified_at IS NOT NULL AND verified_at >= datetime('now','-1 month')) OR verified_at IS NULL";
  res.json(db.prepare(`SELECT * FROM (${PAYMENT_ROWS}) WHERE ${where}
    ORDER BY (status='pending') DESC, created_at DESC`).all());
});

// ---------- STAGE 1 / listing fee: money paid to the admin ----------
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
    // customer fee: the booking stays 'pending' until the owner confirms the RENT payment.
  })();
  markHandled(req.io, 'fee', fee.id);

  if (fee.role === 'owner') {
    notify(req.io, fee.user_id, { type: 'payment', title: '✅ Payment verified', body: 'Your listing is now live.', link: '/owner/properties' });
  } else {
    notify(req.io, fee.user_id, {
      type: 'payment', title: '✅ Service fee verified — now pay the rent',
      body: 'Open your booking to see the owner’s payment details and pay the rent to the owner.', link: `/checkout/${fee.booking_id}`
    });
    req.io.to(`user_${fee.user_id}`).emit('booking:update', { bookingId: fee.booking_id, status: 'pending' });
  }
  res.json({ ok: true });
});

router.patch('/fees/:id/reject', (req, res) => {
  const reason = String(req.body.reason || '').trim().slice(0, 200);
  if (!reason) return res.status(400).json({ error: 'Please write a short reason.' });

  const fee = db.prepare('SELECT * FROM service_fees WHERE id=?').get(req.params.id);
  if (!fee) return res.status(404).json({ error: 'Not found' });
  if (fee.status !== 'pending') return res.status(400).json({ error: `Already ${fee.status}.` });

  db.prepare("UPDATE service_fees SET status='failed', reject_reason=?, verified_at=CURRENT_TIMESTAMP, verified_by=? WHERE id=?")
    .run(reason, req.user.id, fee.id);
  markHandled(req.io, 'fee', fee.id);

  notify(req.io, fee.user_id, {
    type: 'payment', title: '❌ Payment not verified',
    body: `${reason} You can submit the correct details again.`,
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
