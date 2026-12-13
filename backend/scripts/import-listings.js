#!/usr/bin/env node
// Bulk-add REAL listings from a spreadsheet (CSV).
//
//   node scripts/import-listings.js my-listings.csv --photos ./photos --dry-run   (check only)
//   node scripts/import-listings.js my-listings.csv --photos ./photos             (really import)
//
// Rules: the owner (owner_email) must already be registered on the site as an
// "owner" AND must have saved their payment details (account number, name, phone)
// on the My Listings page. contact_phone is required. Each listing needs at least 5 photos (file names inside the photos
// folder, separated by ;  — or https links). Only use photos you have the
// owner's permission to publish. Imported listings go live immediately
// (you, the admin, are vouching for them).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const db = require('../db');
const { UPLOAD_DIR } = require('../config');

const args = process.argv.slice(2);
const csvPath = args.find(a => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--photos');
const dry = args.includes('--dry-run');
const photosDir = path.resolve(args.includes('--photos') ? args[args.indexOf('--photos') + 1] : 'photos');
if (!csvPath) { console.log('Usage: node scripts/import-listings.js listings.csv --photos ./photos [--dry-run]'); process.exit(1); }

// Small CSV reader (handles "quoted, values" and "" escapes).
function parseCSV(text) {
  const rows = []; let row = [], cell = '', q = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some(x => x.trim() !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell); if (row.some(x => x.trim() !== '')) rows.push(row);
  return rows;
}

const EXT = { '.jpg': '.jpg', '.jpeg': '.jpg', '.png': '.png', '.webp': '.webp' };
const list = (s) => String(s || '').split(';').map(x => x.trim()).filter(Boolean);
const num = (v) => (v === '' || v == null ? NaN : Number(v));

const [header, ...lines] = parseCSV(fs.readFileSync(csvPath, 'utf8'));
const col = header.map(h => h.trim());
const records = lines.map(l => Object.fromEntries(col.map((h, i) => [h, (l[i] || '').trim()])));

let ok = 0, bad = 0;
const insert = db.prepare(`INSERT INTO properties
  (owner_id,title,description,property_type,address,city,neighborhood,country,price_per_night,
   bedrooms,bathrooms,max_guests,area_sqft,floor_number,year_built,furnished,amenities,rules,images,contact_phone,status)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'available')`);

records.forEach((r, idx) => {
  const label = `Row ${idx + 2} "${r.title || '?'}"`;
  const errs = [];
  const owner = db.prepare("SELECT id, pay_account_number, pay_account_name, pay_phone FROM users WHERE email=? AND role='owner'").get((r.owner_email || '').toLowerCase());
  if (!owner) errs.push(`owner "${r.owner_email}" is not a registered owner account`);
  else if (!owner.pay_account_number || !owner.pay_account_name || !owner.pay_phone)
    errs.push(`owner "${r.owner_email}" has not saved payment details yet (My Listings page) — customers could not pay the rent`);
  const phone = String(r.contact_phone || '').replace(/[\s()-]/g, '');
  if (!/^\+?\d{9,15}$/.test(phone)) errs.push('contact_phone is required (e.g. +251911000000)');
  if (!r.title) errs.push('title missing');
  if (!r.city) errs.push('city missing');
  if (!r.neighborhood) errs.push('neighborhood missing');
  if (r.description.length < 30) errs.push('description needs 30+ characters');
  const price = num(r.price_per_month), beds = num(r.bedrooms), baths = num(r.bathrooms), guests = num(r.max_guests), area = num(r.area_sqft);
  if (!(price > 0)) errs.push('price_per_month must be a positive number');
  if (!(Number.isInteger(beds) && beds >= 1)) errs.push('bedrooms must be a whole number ≥ 1');
  if (!(baths >= 1)) errs.push('bathrooms must be ≥ 1');
  if (!(Number.isInteger(guests) && guests >= 1)) errs.push('max_guests must be a whole number ≥ 1');
  if (!(area > 0)) errs.push('area_sqft must be positive');

  const photos = list(r.photos);
  if (photos.length < 5) errs.push(`needs at least 5 photos (has ${photos.length})`);
  if (photos.length > 10) errs.push('max 10 photos');
  const sources = photos.map(p => {
    if (/^https:\/\/\S+$/.test(p)) return { url: p };
    const file = path.join(photosDir, p);
    if (!EXT[path.extname(p).toLowerCase()]) { errs.push(`photo "${p}" must be jpg/png/webp`); return null; }
    if (!fs.existsSync(file)) { errs.push(`photo file not found: ${file}`); return null; }
    return { file, ext: EXT[path.extname(p).toLowerCase()] };
  });

  if (errs.length) { bad++; console.log(`✖ ${label}\n   - ${errs.join('\n   - ')}`); return; }
  ok++;
  if (dry) { console.log(`✔ ${label} looks good`); return; }

  const images = sources.map(s => {
    if (s.url) return s.url;
    const name = crypto.randomBytes(16).toString('hex') + s.ext;
    fs.copyFileSync(s.file, path.join(UPLOAD_DIR, name));
    return `/uploads/${name}`;
  });
  insert.run(owner.id, r.title, r.description, r.property_type || 'apartment', r.address || '', r.city, r.neighborhood,
    'Ethiopia', price, beds, baths, guests, area,
    ['apartment', 'studio', 'condo', 'room', 'other'].includes((r.property_type || 'apartment').toLowerCase()) && r.floor_number ? Number(r.floor_number) : null, r.year_built ? Number(r.year_built) : null,
    r.furnished === 'furnished' ? 'furnished' : 'unfurnished',
    JSON.stringify(list(r.amenities)), JSON.stringify(list(r.rules)), JSON.stringify(images), phone);
  console.log(`✔ Imported ${label}`);
});

console.log(`\n${dry ? 'Checked' : 'Done'}: ${ok} good, ${bad} with problems.${dry && ok ? ' Run again without --dry-run to import.' : ''}`);
process.exit(bad ? 2 : 0);
