#!/usr/bin/env node
// Reset a forgotten admin password:
//   node scripts/set-admin-password.js admin@yourmail.com "a-new-long-password"
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const bcrypt = require('bcryptjs');
const db = require('../db');

const [email, password] = process.argv.slice(2);
if (!email || !password || password.length < 10) {
  console.log('Usage: node scripts/set-admin-password.js <email> "<new password, 10+ characters>"');
  process.exit(1);
}
const r = db.prepare("UPDATE users SET password=? WHERE email=? AND role='admin'")
  .run(bcrypt.hashSync(password, 10), email.toLowerCase());
console.log(r.changes ? '✅ Admin password updated.' : '❌ No admin with that email.');
process.exit(r.changes ? 0 : 1);
