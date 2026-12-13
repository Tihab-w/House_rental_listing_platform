const router = require('express').Router();
const db = require('../db');
const { auth, requireRole } = require('../middleware/auth');

router.use(auth(), requireRole('owner'));

// Payment details the owner receives the RENT on. A customer sees them only after
// the admin has verified that customer's service fee.
router.get('/payout', (req, res) => {
  const u = db.prepare('SELECT pay_account_number, pay_account_name, pay_phone FROM users WHERE id=?').get(req.user.id);
  res.json({
    pay_account_number: u.pay_account_number || '',
    pay_account_name: u.pay_account_name || '',
    pay_phone: u.pay_phone || ''
  });
});

router.put('/payout', (req, res) => {
  const name = String(req.body.pay_account_name || '').trim();
  const account = String(req.body.pay_account_number || '').replace(/[\s-]/g, '');
  const phone = String(req.body.pay_phone || '').replace(/[\s()-]/g, '');

  if (!/^[\p{L}\p{M}\s.'-]{2,80}$/u.test(name)) return res.status(400).json({ error: 'Enter the account holder name (2–80 letters).' });
  if (!/^\d{8,20}$/.test(account)) return res.status(400).json({ error: 'CBE account number must be 8–20 digits.' });
  if (!/^\+?\d{9,15}$/.test(phone)) return res.status(400).json({ error: 'Enter a valid phone number (for Telebirr).' });

  db.prepare('UPDATE users SET pay_account_number=?, pay_account_name=?, pay_phone=? WHERE id=?')
    .run(account, name, phone, req.user.id);
  res.json({ ok: true, pay_account_number: account, pay_account_name: name, pay_phone: phone });
});

module.exports = router;
