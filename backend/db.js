const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const path = require('path');
const fs = require('fs');
const { DATA_DIR, UPLOAD_DIR, BACKUP_DIR } = require('./config');

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(BACKUP_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'rental.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  email TEXT UNIQUE NOT NULL,
  password TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('customer','owner','admin')),
  avatar TEXT,
  phone TEXT,
  pay_account_number TEXT,
  pay_account_name TEXT,
  pay_phone TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS properties (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  property_type TEXT DEFAULT 'apartment',
  address TEXT,
  city TEXT,
  neighborhood TEXT,
  country TEXT,
  price_per_night REAL NOT NULL, -- column name kept so queries don't break; it holds the MONTHLY price
  bedrooms INTEGER DEFAULT 1,
  bathrooms INTEGER DEFAULT 1,
  max_guests INTEGER DEFAULT 2,
  area_sqft INTEGER DEFAULT 500,
  floor_number INTEGER,
  year_built INTEGER,
  furnished TEXT DEFAULT 'unfurnished',
  amenities TEXT DEFAULT '[]',
  rules TEXT DEFAULT '[]',
  images TEXT DEFAULT '[]',
  contact_phone TEXT,
  status TEXT DEFAULT 'available' CHECK(status IN ('available','pending_payment','rejected')),
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(owner_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id INTEGER NOT NULL,
  customer_id INTEGER NOT NULL,
  check_in TEXT NOT NULL,
  check_out TEXT NOT NULL,
  guests INTEGER DEFAULT 1,
  total_price REAL NOT NULL,
  status TEXT DEFAULT 'pending'
    CHECK(status IN ('pending','confirmed','declined','cancelled','completed')),
  extends_booking_id INTEGER,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(property_id) REFERENCES properties(id),
  FOREIGN KEY(customer_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id INTEGER NOT NULL,
  method TEXT NOT NULL,
  amount REAL NOT NULL,
  status TEXT DEFAULT 'pending' CHECK(status IN ('pending','paid','failed','refunded')),
  transaction_ref TEXT,
  payer_name TEXT,
  payer_account TEXT,
  payer_phone TEXT,
  verified_at DATETIME,
  verified_by INTEGER,
  reject_reason TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(booking_id) REFERENCES bookings(id)
);

CREATE TABLE IF NOT EXISTS service_fees (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  booking_id INTEGER,
  property_id INTEGER,
  role TEXT NOT NULL CHECK(role IN ('customer','owner')),
  amount REAL NOT NULL,
  method TEXT NOT NULL,
  status TEXT DEFAULT 'pending' CHECK(status IN ('pending','paid','failed')),
  transaction_ref TEXT,
  payer_name TEXT,
  payer_account TEXT,
  payer_phone TEXT,
  verified_at DATETIME,
  verified_by INTEGER,
  reject_reason TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sender_id INTEGER NOT NULL,
  receiver_id INTEGER NOT NULL,
  property_id INTEGER,
  content TEXT NOT NULL,
  is_read INTEGER DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  link TEXT,
  ref_type TEXT,
  ref_id INTEGER,
  is_read INTEGER DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS cleaning_schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  notes TEXT,
  status TEXT DEFAULT 'scheduled' CHECK(status IN ('scheduled','done','cancelled')),
  FOREIGN KEY(property_id) REFERENCES properties(id)
);

CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id INTEGER NOT NULL,
  customer_id INTEGER NOT NULL,
  rating INTEGER NOT NULL,
  comment TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
`);

// ---------------------------------------------------------------
// Upgrade an OLD local database (created before manual payments).
// Adds the new columns only if they are missing. Safe to run every start.
// ---------------------------------------------------------------
function addColumn(table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
  if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
addColumn('service_fees', 'payer_name', 'TEXT');
addColumn('service_fees', 'payer_account', 'TEXT');
addColumn('service_fees', 'payer_phone', 'TEXT');
addColumn('bookings', 'extends_booking_id', 'INTEGER');
addColumn('users', 'phone', 'TEXT');
addColumn('users', 'pay_account_number', 'TEXT');
addColumn('users', 'pay_account_name', 'TEXT');
addColumn('users', 'pay_phone', 'TEXT');
addColumn('payments', 'payer_name', 'TEXT');
addColumn('payments', 'payer_account', 'TEXT');
addColumn('payments', 'payer_phone', 'TEXT');
addColumn('payments', 'verified_at', 'DATETIME');
addColumn('payments', 'verified_by', 'INTEGER');
addColumn('payments', 'reject_reason', 'TEXT');
addColumn('notifications', 'ref_type', 'TEXT');
addColumn('notifications', 'ref_id', 'INTEGER');
addColumn('service_fees', 'verified_at', 'DATETIME');
addColumn('service_fees', 'verified_by', 'INTEGER');
addColumn('service_fees', 'reject_reason', 'TEXT');

// A payment reference (e.g. a CBE "FT..." number) can only be used ONCE.
// This stops one real transfer being "reused" for many bookings.
db.exec(`
CREATE UNIQUE INDEX IF NOT EXISTS ux_payments_ref
  ON payments(transaction_ref) WHERE status IN ('pending','paid');
CREATE UNIQUE INDEX IF NOT EXISTS ux_fees_ref
  ON service_fees(transaction_ref) WHERE transaction_ref IS NOT NULL AND status IN ('pending','paid');
`);

// ---------------------------------------------------------------
// SAFETY: never run a public site with the old demo accounts.
// ---------------------------------------------------------------
const DEMO_EMAILS = ['admin@demo.com', 'john@demo.com', 'mary@demo.com', 'alice@demo.com', 'bob@demo.com'];
const demoUsers = db.prepare(
  `SELECT email FROM users WHERE email IN (${DEMO_EMAILS.map(() => '?').join(',')})`
).all(...DEMO_EMAILS);

if (demoUsers.length && process.env.NODE_ENV === 'production') {
  console.error('\n❌ This database still contains the DEMO accounts (' +
    demoUsers.map(u => u.email).join(', ') + ').');
  console.error('   Their passwords are public (admin123 / 123456). Refusing to start in production.');
  console.error('   Fix: use a fresh DATA_DIR (empty folder) on your host, or delete these users.\n');
  process.exit(1);
}

// ---------------------------------------------------------------
// The ONE admin account is created from environment variables,
// only if no admin exists yet. No demo data is ever seeded.
// ---------------------------------------------------------------
const adminExists = db.prepare("SELECT 1 FROM users WHERE role='admin' LIMIT 1").get();
if (!adminExists) {
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD || '';
  const username = (process.env.ADMIN_USERNAME || 'admin').trim();

  if (email && password) {
    if (password.length < 10) {
      console.error('❌ ADMIN_PASSWORD must be at least 10 characters.');
      process.exit(1);
    }
    db.prepare('INSERT INTO users (username,email,password,role) VALUES (?,?,?,?)')
      .run(username, email, bcrypt.hashSync(password, 10), 'admin');
    console.log(`✅ Admin account created: ${email}  (you can now remove ADMIN_PASSWORD from the environment)`);
  } else {
    console.warn('⚠️  No admin account exists yet. Set ADMIN_EMAIL and ADMIN_PASSWORD, then restart.');
  }
}

module.exports = db;
