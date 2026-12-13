const router = require('express').Router();
const db = require('../db');
const { auth, requireRole } = require('../middleware/auth');
const cfg = require('../config');
const { notify, notifyAdmins, markHandled } = require('../notify');

// ------------------------------------------------------------------
// MANUAL, TWO-STAGE PAYMENT FOR A BOOKING
//
//  Stage 1  Customer pays the 5% SERVICE FEE to the admin (CBE / Telebirr)
//           and submits the transaction ID + their name + account/phone.
//           -> admin verifies it.
//  Stage 2  Only now the customer sees the OWNER's payment details and pays
//           the RENT to the owner, again submitting transaction ID + name +
//           account/phone.  -> the OWNER checks his own account and confirms it;
//           the booking is then confirmed.
//
// Nothing is ever "paid" automatically.
// ------------------------------------------------------------------

const round2 = (n) => Math.round(n * 100) / 100;
const NAME_RE = /^[\p{L}\p{M}\s.'-]{2,80}$/u;

function cleanRef(raw) {
  const ref = String(raw || '').replace(/\s+/g, '').toUpperCase();
  return /^[A-Z0-9\-_./]{6,40}$/.test(ref) ? ref : null;
}

// Reads what the payer typed. CBE -> name + account number. Telebirr -> name + phone.
function readPayer(method, body) {
  const ref = cleanRef(body.reference);
  if (!ref) return { error: 'Enter the transaction ID from your receipt (6–40 letters/numbers).' };

  const name = String(body.payer_name || '').trim().replace(/\s+/g, ' ');
  if (!NAME_RE.test(name)) return { error: 'Enter your full name (the name on the account).' };

  if (method === 'cbe') {
    const account = String(body.payer_account || '').replace(/[\s-]/g, '');
    if (!/^\d{8,20}$/.test(account)) return { error: 'Enter the CBE account number you paid from (8–20 digits).' };
    return { ref, name, account, phone: '' };
  }
  if (method === 'telebirr') {
    const phone = String(body.payer_phone || '').replace(/[\s()-]/g, '');
    if (!/^\+?\d{9,15}$/.test(phone)) return { error: 'Enter the phone number you paid from.' };
    return { ref, name, account: '', phone };
  }
  return { error: 'Choose a payment method.' };
}

// One transaction ID can be used once, across ALL payments.
const refInUse = (ref) =>
  !!db.prepare("SELECT 1 FROM service_fees WHERE transaction_ref=? AND status IN ('pending','paid')").get(ref) ||
  !!db.prepare("SELECT 1 FROM payments WHERE transaction_ref=? AND status IN ('pending','paid')").get(ref);

const isConstraint = (e) => String(e.code || e.message).includes('CONSTRAINT');
const rentOf = (b) => round2(b.total_price / (1 + cfg.CUSTOMER_FEE_RATE));

function ownerMethods(o) {
  const m = [];
  if (o.pay_account_number) m.push({ id: 'cbe', label: 'CBE (Commercial Bank of Ethiopia)', account_number: o.pay_account_number, account_name: o.pay_account_name || '' });
  if (o.pay_phone) m.push({ id: 'telebirr', label: 'Telebirr', account_number: o.pay_phone, account_name: o.pay_account_name || '' });
  return m;
}

function bookingOfCustomer(bookingId, customerId) {
  return db.prepare(`SELECT b.*, p.owner_id, p.title, p.contact_phone,
      o.username AS owner_name, o.pay_account_number, o.pay_account_name, o.pay_phone
    FROM bookings b
    JOIN properties p ON p.id=b.property_id
    JOIN users o ON o.id=p.owner_id
    WHERE b.id=? AND b.customer_id=?`).get(bookingId, customerId);
}
const feePaid = (bookingId) =>
  !!db.prepare("SELECT 1 FROM service_fees WHERE booking_id=? AND role='customer' AND status='paid'").get(bookingId);

// ---- Where to send the SERVICE FEE (admin's accounts) -------------------
router.get('/instructions', auth(), (_req, res) => {
  res.json({
    currency: 'ETB',
    methods: cfg.payeeMethods(),
    customer_fee_rate: cfg.CUSTOMER_FEE_RATE,
    owner_listing_fee: cfg.OWNER_LISTING_FEE,
    support_phone: process.env.SUPPORT_PHONE || ''
  });
});

// ---- STAGE 1: customer submits the service-fee payment ------------------
router.post('/', auth(), requireRole('customer'), (req, res) => {
  const { booking_id, method } = req.body;
  const methods = cfg.payeeMethods();
  if (!methods.length) return res.status(503).json({ error: 'Payments are not set up yet. Please contact the admin.' });
  if (!methods.some(m => m.id === method)) return res.status(400).json({ error: 'Choose a payment method.' });
  const payer = readPayer(method, req.body);
  if (payer.error) return res.status(400).json({ error: payer.error });

  const b = bookingOfCustomer(booking_id, req.user.id);
  if (!b) return res.status(404).json({ error: 'Booking not found.' });
  if (b.status !== 'pending') return res.status(400).json({ error: `This booking is ${b.status}, so it cannot be paid.` });

  const open = db.prepare("SELECT 1 FROM service_fees WHERE booking_id=? AND role='customer' AND status IN ('pending','paid')").get(b.id);
  if (open) return res.status(400).json({ error: 'The service fee for this booking was already submitted.' });
  if (refInUse(payer.ref)) return res.status(409).json({ error: 'This transaction ID was already used.' });

  const rent = rentOf(b);
  const fee = round2(b.total_price - rent);

  let feeId;
  try {
    feeId = db.prepare(`INSERT INTO service_fees
      (user_id,booking_id,role,amount,method,status,transaction_ref,payer_name,payer_account,payer_phone)
      VALUES (?,?,'customer',?,?,'pending',?,?,?,?)`)
      .run(req.user.id, b.id, fee, method, payer.ref, payer.name, payer.account, payer.phone).lastInsertRowid;
  } catch (e) {
    if (isConstraint(e)) return res.status(409).json({ error: 'This transaction ID was already used.' });
    throw e;
  }

  notifyAdmins(req.io, {
    type: 'revenue', title: `💵 Verify service fee: ${fee} ETB`,
    body: `Booking #${b.id} • ${method.toUpperCase()} • ID ${payer.ref}`,
    ref_type: 'fee', ref_id: feeId
  });
  res.json({ stage: 'fee_pending', serviceFee: fee, rent, confirmed: false });
});

// ---- STAGE 2a: owner's payment details (only after the fee is verified) ---
router.get('/rent-instructions/:bookingId', auth(), requireRole('customer'), (req, res) => {
  const b = bookingOfCustomer(req.params.bookingId, req.user.id);
  if (!b) return res.status(404).json({ error: 'Booking not found.' });
  if (b.status !== 'pending') return res.status(400).json({ error: `This booking is ${b.status}.` });
  if (!feePaid(b.id)) return res.status(403).json({ error: 'Pay and verify the service fee first.' });

  const methods = ownerMethods(b);
  if (!methods.length) return res.status(409).json({ error: 'The owner has not added payment details yet. Please contact the admin.' });

  res.json({
    amount: rentOf(b),
    methods,
    owner_name: b.owner_name,
    owner_phone: b.contact_phone || '',
    property_title: b.title
  });
});

// ---- STAGE 2b: customer submits the rent payment made to the owner --------
router.post('/rent', auth(), requireRole('customer'), (req, res) => {
  const { booking_id, method } = req.body;
  const b = bookingOfCustomer(booking_id, req.user.id);
  if (!b) return res.status(404).json({ error: 'Booking not found.' });
  if (b.status !== 'pending') return res.status(400).json({ error: `This booking is ${b.status}, so it cannot be paid.` });
  if (!feePaid(b.id)) return res.status(403).json({ error: 'The service fee must be verified first.' });

  const methods = ownerMethods(b);
  if (!methods.some(m => m.id === method)) return res.status(400).json({ error: 'Choose a payment method.' });
  const payer = readPayer(method, req.body);
  if (payer.error) return res.status(400).json({ error: payer.error });

  const open = db.prepare("SELECT 1 FROM payments WHERE booking_id=? AND status IN ('pending','paid')").get(b.id);
  if (open) return res.status(400).json({ error: 'The rent payment for this booking was already submitted.' });
  if (refInUse(payer.ref)) return res.status(409).json({ error: 'This transaction ID was already used.' });

  const rent = rentOf(b);
  let payId;
  try {
    payId = db.prepare(`INSERT INTO payments
      (booking_id,method,amount,status,transaction_ref,payer_name,payer_account,payer_phone)
      VALUES (?,?,?,'pending',?,?,?,?)`)
      .run(b.id, method, rent, payer.ref, payer.name, payer.account, payer.phone).lastInsertRowid;
  } catch (e) {
    if (isConstraint(e)) return res.status(409).json({ error: 'This transaction ID was already used.' });
    throw e;
  }

  notify(req.io, b.owner_id, {
    type: 'payment', title: `💰 Confirm rent received: ${rent} ETB`,
    body: `${b.title} • ${method.toUpperCase()} • ID ${payer.ref} • from ${payer.name}. Check your account, then confirm.`,
    link: '/owner/bookings', ref_type: 'rent', ref_id: payId
  });
  res.json({ stage: 'rent_pending', rent, confirmed: false });
});

// ---- OWNER: confirm (or reject) the rent paid to him --------------------
function rentOfOwner(paymentId, ownerId) {
  return db.prepare(`SELECT pay.*, b.customer_id, b.status AS booking_status, b.check_in, b.check_out,
      b.property_id, p.owner_id, p.title
    FROM payments pay
    JOIN bookings b ON b.id=pay.booking_id
    JOIN properties p ON p.id=b.property_id
    WHERE pay.id=? AND p.owner_id=?`).get(paymentId, ownerId);
}

router.patch('/rent/:id/confirm', auth(), requireRole('owner'), (req, res) => {
  const pay = rentOfOwner(req.params.id, req.user.id);
  if (!pay) return res.status(404).json({ error: 'Payment not found.' });
  if (pay.status !== 'pending') return res.status(400).json({ error: `This payment is already ${pay.status}.` });
  if (pay.booking_status !== 'pending') return res.status(400).json({ error: `This booking is already ${pay.booking_status}.` });
  if (!feePaid(pay.booking_id)) return res.status(400).json({ error: 'The customer’s service fee is not verified yet.' });

  db.transaction(() => {
    db.prepare("UPDATE payments SET status='paid', verified_at=CURRENT_TIMESTAMP, verified_by=? WHERE id=?").run(req.user.id, pay.id);
    db.prepare("UPDATE bookings SET status='confirmed' WHERE id=?").run(pay.booking_id);
  })();

  markHandled(req.io, 'rent', pay.id);
  notify(req.io, pay.customer_id, {
    type: 'payment', title: '✅ Booking confirmed',
    body: `The owner confirmed your rent payment. ${pay.title}: ${pay.check_in} → ${pay.check_out}.`, link: '/bookings'
  });
  req.io.to(`user_${pay.customer_id}`).emit('booking:update', { bookingId: pay.booking_id, status: 'confirmed' });
  res.json({ ok: true });
});

router.patch('/rent/:id/reject', auth(), requireRole('owner'), (req, res) => {
  const reason = String(req.body.reason || '').trim().slice(0, 200);
  if (!reason) return res.status(400).json({ error: 'Please write a short reason (for example: money not received).' });
  const pay = rentOfOwner(req.params.id, req.user.id);
  if (!pay) return res.status(404).json({ error: 'Payment not found.' });
  if (pay.status !== 'pending') return res.status(400).json({ error: `This payment is already ${pay.status}.` });

  db.prepare("UPDATE payments SET status='failed', reject_reason=?, verified_at=CURRENT_TIMESTAMP, verified_by=? WHERE id=?")
    .run(reason, req.user.id, pay.id);
  markHandled(req.io, 'rent', pay.id);
  notify(req.io, pay.customer_id, {
    type: 'payment', title: '❌ Rent payment not confirmed',
    body: `${reason} You can submit the correct details again.`, link: `/checkout/${pay.booking_id}`
  });
  res.json({ ok: true });
});

// ---- OWNER: submit the one-time listing fee (paid to the admin) -----------
router.post('/listing', auth(), requireRole('owner'), (req, res) => {
  const { property_id, method } = req.body;
  const methods = cfg.payeeMethods();
  if (!methods.length) return res.status(503).json({ error: 'Payments are not set up yet. Please contact the admin.' });
  if (!methods.some(m => m.id === method)) return res.status(400).json({ error: 'Choose a payment method.' });
  const payer = readPayer(method, req.body);
  if (payer.error) return res.status(400).json({ error: payer.error });

  const p = db.prepare('SELECT * FROM properties WHERE id=? AND owner_id=?').get(property_id, req.user.id);
  if (!p) return res.status(404).json({ error: 'Listing not found.' });
  if (p.status === 'available') return res.status(400).json({ error: 'This listing is already live.' });
  if (p.status === 'rejected') return res.status(400).json({ error: 'This listing was hidden by the admin. Please contact support.' });

  const open = db.prepare("SELECT 1 FROM service_fees WHERE property_id=? AND role='owner' AND status IN ('pending','paid')").get(p.id);
  if (open) return res.status(400).json({ error: 'A listing-fee payment was already submitted for this listing.' });
  if (refInUse(payer.ref)) return res.status(409).json({ error: 'This transaction ID was already used.' });

  let listFeeId;
  try {
    listFeeId = db.prepare(`INSERT INTO service_fees
      (user_id,property_id,role,amount,method,status,transaction_ref,payer_name,payer_account,payer_phone)
      VALUES (?,?,'owner',?,?,'pending',?,?,?,?)`)
      .run(req.user.id, p.id, cfg.OWNER_LISTING_FEE, method, payer.ref, payer.name, payer.account, payer.phone).lastInsertRowid;
  } catch (e) {
    if (isConstraint(e)) return res.status(409).json({ error: 'This transaction ID was already used.' });
    throw e;
  }

  notifyAdmins(req.io, {
    type: 'revenue', title: `🏠 Verify listing fee: ${cfg.OWNER_LISTING_FEE} ETB`,
    body: `${p.title} • ${method.toUpperCase()} • ID ${payer.ref}`,
    ref_type: 'fee', ref_id: listFeeId
  });
  res.json({ ok: true, fee: cfg.OWNER_LISTING_FEE });
});

// ---- Rent payments of one booking (customer, that property's owner, admin) --
router.get('/booking/:bookingId', auth(), (req, res) => {
  const b = db.prepare(`SELECT b.customer_id, p.owner_id FROM bookings b
    JOIN properties p ON p.id=b.property_id WHERE b.id=?`).get(req.params.bookingId);
  if (!b) return res.status(404).json({ error: 'Booking not found.' });
  const allowed = req.user.role === 'admin' || b.customer_id === req.user.id || b.owner_id === req.user.id;
  if (!allowed) return res.status(403).json({ error: 'Forbidden' });
  res.json(db.prepare('SELECT * FROM payments WHERE booking_id=? ORDER BY id DESC').all(req.params.bookingId));
});

module.exports = router;
