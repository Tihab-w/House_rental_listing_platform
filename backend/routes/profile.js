const router = require('express').Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const multer = require('multer');
const db = require('../db');
const { auth } = require('../middleware/auth');
const { UPLOAD_DIR } = require('../config');

router.use(auth());

const COLUMNS = 'id, username, email, phone, avatar, role, created_at';
const sign = (u) =>
  jwt.sign({ id: u.id, role: u.role, username: u.username }, process.env.JWT_SECRET, { expiresIn: '7d' });

// ---- Read my profile ------------------------------------------------------
router.get('/', (req, res) => {
  res.json(db.prepare(`SELECT ${COLUMNS} FROM users WHERE id=?`).get(req.user.id));
});

// ---- Update my details (customer, owner, admin) -----------------------------
router.put('/', (req, res) => {
  const username = String(req.body.username || '').trim().replace(/\s+/g, ' ');
  const email = String(req.body.email || '').trim();
  const phone = String(req.body.phone || '').replace(/[\s()-]/g, '');
  const avatar = String(req.body.avatar || '').trim();

  if (username.length < 3 || username.length > 30 || /[<>]/.test(username))
    return res.status(400).json({ error: 'Name must be 3–30 characters.' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 120)
    return res.status(400).json({ error: 'Enter a valid email address.' });
  if (phone && !/^\+?\d{9,15}$/.test(phone))
    return res.status(400).json({ error: 'Phone number looks wrong (9–15 digits, e.g. +251911000000).' });
  if (avatar && !(avatar.length < 500 && /^(\/uploads\/[\w.-]+|https:\/\/\S+)$/.test(avatar)))
    return res.status(400).json({ error: 'Photo must be an uploaded file or an https link.' });

  const taken = db.prepare(
    'SELECT id FROM users WHERE id!=? AND (lower(email)=lower(?) OR lower(username)=lower(?))'
  ).get(req.user.id, email, username);
  if (taken) return res.status(409).json({ error: 'That name or email is already used by another account.' });

  db.prepare('UPDATE users SET username=?, email=?, phone=?, avatar=? WHERE id=?')
    .run(username, email, phone, avatar || null, req.user.id);

  const user = db.prepare(`SELECT ${COLUMNS} FROM users WHERE id=?`).get(req.user.id);
  res.json({ user, token: sign(user) }); // new token so the changed name is used everywhere
});

// ---- Change password --------------------------------------------------------
router.put('/password', (req, res) => {
  const { current_password, new_password } = req.body;
  if (!current_password || !new_password) return res.status(400).json({ error: 'Fill in both passwords.' });
  if (String(new_password).length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters.' });
  if (new_password === current_password) return res.status(400).json({ error: 'New password must be different.' });

  const row = db.prepare('SELECT password FROM users WHERE id=?').get(req.user.id);
  if (!row || !bcrypt.compareSync(current_password, row.password))
    return res.status(400).json({ error: 'Your current password is wrong.' });

  db.prepare('UPDATE users SET password=? WHERE id=?').run(bcrypt.hashSync(new_password, 10), req.user.id);
  res.json({ ok: true });
});

// ---- Profile photo from the device ---------------------------------------------
const IMAGE_TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
    filename: (_req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex') + IMAGE_TYPES[file.mimetype])
  }),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (IMAGE_TYPES[file.mimetype]) return cb(null, true);
    const e = new Error('Only JPG, PNG or WEBP photos are allowed.');
    e.status = 400;
    cb(e);
  }
});

router.post('/avatar', upload.single('avatar'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Choose a photo first.' });
  const url = `/uploads/${req.file.filename}`;
  db.prepare('UPDATE users SET avatar=? WHERE id=?').run(url, req.user.id);
  res.json({ avatar: url });
});

module.exports = router;
