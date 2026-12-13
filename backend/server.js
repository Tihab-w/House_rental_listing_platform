require('dotenv').config();

const isProd = process.env.NODE_ENV === 'production';

// ---- Refuse to start with an unsafe secret --------------------------------
if (!process.env.JWT_SECRET || (isProd && process.env.JWT_SECRET.length < 32)) {
  console.error('❌ JWT_SECRET is missing' + (isProd ? ' or shorter than 32 characters.' : '.'));
  console.error('   Generate one with:  node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"');
  process.exit(1);
}

const express = require('express');
const http = require('http');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { Server } = require('socket.io');

const db = require('./db');
const { UPLOAD_DIR, BACKUP_DIR } = require('./config');
const { auth } = require('./middleware/auth');

const app = express();
const server = http.createServer(app);

// ---- CORS: same-origin in production, so nothing is opened by default ------
const allowedOrigins = (process.env.CLIENT_ORIGIN || '').split(',').map(s => s.trim()).filter(Boolean);
const corsOptions = allowedOrigins.length ? { origin: allowedOrigins } : { origin: !isProd };

const io = new Server(server, { cors: corsOptions });

app.set('trust proxy', 1); // hosts like Render/Railway put one proxy in front of the app
app.use(helmet({
  contentSecurityPolicy: false,                         // keep simple; images may come from other https hosts
  crossOriginResourcePolicy: { policy: 'cross-origin' } // allow /uploads images when the frontend runs on another port in dev
}));
app.use(cors(corsOptions));
app.use(express.json({ limit: '1mb' }));
app.use((req, _res, next) => { req.io = io; next(); });

// ---- Rate limits (stop password guessing and spam) -------------------------
const tooMany = { error: 'Too many requests. Please wait a few minutes and try again.' };
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false, message: tooMany });
const apiLimiter = rateLimit({ windowMs: 60 * 1000, limit: 300, standardHeaders: true, legacyHeaders: false, message: tooMany });
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/register', authLimiter);
app.use('/api', apiLimiter);

// ---- Photo uploads ---------------------------------------------------------
// Only logged-in owners/admins, only real image types, random file names,
// saved in DATA_DIR/uploads (the persistent folder), returned as RELATIVE urls.
const IMAGE_TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
    filename: (_req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex') + IMAGE_TYPES[file.mimetype])
  }),
  limits: { fileSize: 5 * 1024 * 1024, files: 10 },
  fileFilter: (_req, file, cb) => {
    if (IMAGE_TYPES[file.mimetype]) return cb(null, true);
    const e = new Error('Only JPG, PNG or WEBP photos are allowed.');
    e.status = 400;
    cb(e);
  }
});

const ownersAndAdmins = (req, res, next) =>
  ['owner', 'admin'].includes(req.user?.role) ? next() : res.status(403).json({ error: 'Only owners can upload photos.' });

app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '7d' }));

app.post('/api/upload', auth(), ownersAndAdmins, upload.array('images', 10), (req, res) => {
  res.json({ urls: (req.files || []).map(f => `/uploads/${f.filename}`) });
});

// ---- API routes ------------------------------------------------------------
app.use('/api/auth',          require('./routes/auth'));
app.use('/api/properties',    require('./routes/properties'));
app.use('/api/bookings',      require('./routes/bookings'));
app.use('/api/payments',      require('./routes/payments'));
app.use('/api/messages',      require('./routes/messages'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/cleaning',      require('./routes/cleaning'));
app.use('/api/analytics',     require('./routes/analytics'));
app.use('/api/admin',         require('./routes/admin'));
app.use('/api/owner',         require('./routes/owner'));
app.use('/api/profile',       require('./routes/profile'));

app.get('/api/health', (_req, res) => res.json({ ok: true }));
app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

require('./sockets')(io);

// ---- Serve the built React app (one address for everything) ----------------
const distDir = path.join(__dirname, '..', 'frontend', 'dist');
if (fs.existsSync(path.join(distDir, 'index.html'))) {
  app.use(express.static(distDir, { index: false, maxAge: '1h' }));
  // Any other page address (/login, /property/5 ...) is handled by React Router.
  app.get(/^\/(?!api\/|uploads\/|socket\.io\/).*/, (_req, res) =>
    res.sendFile(path.join(distDir, 'index.html')));
} else {
  console.log('ℹ️  frontend/dist not found — API only. Run "npm run build" to include the website.');
}

// ---- Errors (always JSON) --------------------------------------------------
app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Each photo must be 5 MB or smaller.'
      : err.code === 'LIMIT_UNEXPECTED_FILE' ? 'You can upload at most 10 photos at once.'
      : err.message;
    return res.status(400).json({ error: msg });
  }
  if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: 'Server error. Please try again.' });
});

// ---- Automatic database backups (daily, keep the last 14) ------------------
function backupNow() {
  try {
    const stamp = new Date().toISOString().slice(0, 10);
    const file = path.join(BACKUP_DIR, `rental-${stamp}.db`);
    if (fs.existsSync(file)) fs.unlinkSync(file);
    db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
    const all = fs.readdirSync(BACKUP_DIR).filter(f => /^rental-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
    all.slice(0, Math.max(0, all.length - 14)).forEach(f => fs.unlinkSync(path.join(BACKUP_DIR, f)));
    console.log(`💾 Backup saved: ${path.basename(file)}`);
  } catch (e) {
    console.error('Backup failed:', e.message);
  }
}
backupNow();
setInterval(backupNow, 24 * 60 * 60 * 1000).unref();

const PORT = process.env.PORT || 5000;
server.listen(PORT, () => console.log(`🚀 Server running on port ${PORT}${isProd ? ' (production)' : ''}`));
