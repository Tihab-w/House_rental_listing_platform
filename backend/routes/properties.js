const router = require('express').Router();
const db = require('../db');
const { auth, requireRole } = require('../middleware/auth');

function parseFull(p) {
  if (!p) return p;
  return {
    ...p,
    amenities: JSON.parse(p.amenities || '[]'),
    images: JSON.parse(p.images || '[]'),
    rules: JSON.parse(p.rules || '[]')
  };
}
// Lists never include the owner's phone (only the detail page, for logged-in users).
function parse(p) {
  const x = parseFull(p);
  if (x) delete x.contact_phone;
  return x;
}

// Floor number only makes sense for these types (a house or villa has no "floor number").
const FLOOR_TYPES = ['apartment', 'studio', 'condo', 'room', 'other'];
const hasFloor = (type) => FLOOR_TYPES.includes(String(type || '').toLowerCase());

// Phone: 9–15 digits, optional +. Returns the cleaned number or null.
function cleanPhone(raw) {
  const p = String(raw || '').replace(/[\s()-]/g, '');
  return /^\+?\d{9,15}$/.test(p) ? p : null;
}

// Amenities / rules may include the owner's own ("Other") entries.
// Trim, remove duplicates and empty ones, limit the length and the count.
function cleanList(arr) {
  if (!Array.isArray(arr)) return null;
  const out = [];
  for (const v of arr) {
    if (typeof v !== 'string') return null;
    const t = v.trim().replace(/\s+/g, ' ');
    if (!t) continue;
    if (t.length > 40 || /[<>]/.test(t)) return null;
    if (!out.some(x => x.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out.length <= 30 ? out : null;
}

// Photos must be our own uploads (/uploads/...) or a secure https link.
function validImages(arr) {
  return Array.isArray(arr) && arr.every(u =>
    typeof u === 'string' && u.length < 500 && /^(\/uploads\/[\w.-]+|https:\/\/\S+)$/.test(u));
}

// Helper to validate numbers
function isValidNum(val, { min = 0, integer = false } = {}) {
  const n = Number(val);
  if (!Number.isFinite(n)) return false;
  if (integer && !Number.isInteger(n)) return false;
  return n >= min;
}

router.get('/', (req, res) => {
  const { city, min, max, guests, q } = req.query;
  const all = db.prepare(`
    SELECT p.*, u.username AS owner_name,
      (SELECT AVG(rating) FROM reviews WHERE property_id=p.id) AS avg_rating,
      (SELECT COUNT(*) FROM reviews WHERE property_id=p.id) AS review_count
    FROM properties p
    JOIN users u ON u.id=p.owner_id
    WHERE p.status = 'available'
    ORDER BY p.created_at DESC
  `).all();

  const hasFilters = city || min || max || guests || q;
  if (!hasFilters) return res.json(all.map(parse));

  const scored = all.map(p => {
    let score = 0;
    const why = {};
    if (city && city.trim()) {
      const c = city.toLowerCase().trim();
      if (p.city && p.city.toLowerCase().includes(c)) { score += 50; why.city = 'exact'; }
      else if (p.country && p.country.toLowerCase().includes(c)) { score += 20; why.city = 'country'; }
    }
    if (q && q.trim()) {
      const qq = q.toLowerCase().trim();
      const haystack = [p.title, p.description, p.neighborhood, p.city].filter(Boolean).join(' ').toLowerCase();
      if (haystack.includes(qq)) { score += 30; why.text = 'yes'; }
    }
    if (min || max) {
      const price = p.price_per_night;
      const nMin = min ? Number(min) : 0;
      const nMax = max ? Number(max) : Infinity;
      if (price >= nMin && price <= nMax) { score += 40; why.price = 'in-range'; }
      else {
        const distance = price < nMin ? nMin - price : price - nMax;
        score += Math.max(0, 30 - distance / 1000);
        why.price = 'near';
      }
    }
    if (guests) {
      const g = Number(guests);
      if (p.max_guests >= g) { score += 30; why.guests = 'ok'; }
      else score += Math.max(0, 10 - (g - p.max_guests) * 2);
    }
    return { ...parse(p), _score: score, _why: why };
  });

  scored.sort((a, b) => b._score - a._score);
  res.json(scored);
});

router.get('/mine', auth(), requireRole('owner'), (req, res) => {
  const rows = db.prepare(`SELECT p.*,
      (SELECT status FROM service_fees WHERE property_id=p.id AND role='owner' ORDER BY id DESC LIMIT 1) AS fee_status,
      (SELECT reject_reason FROM service_fees WHERE property_id=p.id AND role='owner' ORDER BY id DESC LIMIT 1) AS fee_reject_reason
    FROM properties p WHERE p.owner_id=? ORDER BY p.created_at DESC`).all(req.user.id).map(parseFull);
  res.json(rows);
});

router.get('/:id', auth(false), (req, res) => {
  const row = db.prepare(`SELECT p.*, u.username AS owner_name
    FROM properties p JOIN users u ON u.id=p.owner_id WHERE p.id=?`).get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Not found' });
  // Listings that are not live are visible only to their owner and the admin.
  if (row.status !== 'available' && !(req.user && (req.user.role === 'admin' || req.user.id === row.owner_id)))
    return res.status(404).json({ error: 'Not found' });

  const booked = db.prepare(`SELECT check_in, check_out FROM bookings
    WHERE property_id=? AND status IN ('pending','confirmed')`).all(req.params.id);
  const reviews = db.prepare(`SELECT r.*, u.username FROM reviews r
    JOIN users u ON u.id=r.customer_id WHERE r.property_id=? ORDER BY r.created_at DESC`).all(req.params.id);

  const out = parseFull(row);
  if (!req.user) delete out.contact_phone; // only logged-in users see the owner's phone
  res.json({ ...out, bookedRanges: booked, reviews });
});

router.post('/', auth(), requireRole('owner'), (req, res) => {
  const b = req.body;

  if (!b.title || !b.title.trim()) return res.status(400).json({ error: 'Title required' });
  if (!b.city || !b.city.trim()) return res.status(400).json({ error: 'City required' });
  if (!b.neighborhood || !b.neighborhood.trim()) return res.status(400).json({ error: 'Neighborhood required' });
  if (!b.description || b.description.trim().length < 30) return res.status(400).json({ error: 'Description must be at least 30 characters' });

  const phone = cleanPhone(b.contact_phone);
  if (!phone) return res.status(400).json({ error: 'Your phone number is required so customers can contact you (e.g. +251911000000).' });
  const amenities = cleanList(b.amenities);
  const rules = cleanList(b.rules);
  if (!amenities) return res.status(400).json({ error: 'Amenities: each item max 40 characters, up to 30 items.' });
  if (!rules) return res.status(400).json({ error: 'House rules: each item max 40 characters, up to 30 items.' });

  // The owner must have saved the account where customers pay the rent.
  const me = db.prepare('SELECT pay_account_number, pay_account_name, pay_phone FROM users WHERE id=?').get(req.user.id);
  if (!me.pay_account_number || !me.pay_account_name || !me.pay_phone)
    return res.status(400).json({ error: 'Please save your payment details (account number, name, phone) first. Customers pay the rent there.' });

  // ----- STRICT NUMBER VALIDATION -----
  if (!isValidNum(b.price_per_night, { min: 1 })) return res.status(400).json({ error: 'Price must be a positive number' });
  if (!isValidNum(b.bedrooms, { min: 1, integer: true })) return res.status(400).json({ error: 'Bedrooms must be ≥ 1 (integer)' });
  if (!isValidNum(b.bathrooms, { min: 1 })) return res.status(400).json({ error: 'Bathrooms must be ≥ 1' });
  if (!isValidNum(b.max_guests, { min: 1, integer: true })) return res.status(400).json({ error: 'Max guests must be ≥ 1 (integer)' });
  if (!isValidNum(b.area_sqft, { min: 1 })) return res.status(400).json({ error: 'Area must be positive' });

  const floorOk = hasFloor(b.property_type);
  if (floorOk && b.floor_number !== null && b.floor_number !== undefined && b.floor_number !== '') {
    if (!isValidNum(b.floor_number, { min: 0, integer: true })) return res.status(400).json({ error: 'Floor number cannot be negative' });
  }
  const floorValue = floorOk && b.floor_number !== '' && b.floor_number !== null && b.floor_number !== undefined
    ? Number(b.floor_number) : null;

  if (b.year_built !== null && b.year_built !== undefined && b.year_built !== '') {
    const year = Number(b.year_built);
    const currentYear = new Date().getFullYear();
    if (!Number.isInteger(year) || year < 1800 || year > currentYear) {
      return res.status(400).json({ error: `Year built must be between 1800 and ${currentYear}` });
    }
  }

  if (!Array.isArray(b.images) || b.images.length < 5) {
    return res.status(400).json({ error: 'At least 5 images required' });
  }
  if (!validImages(b.images)) {
    return res.status(400).json({ error: 'Photos must be uploaded files or https links.' });
  }
  // The listing starts hidden. It goes live after the owner pays the listing fee
  // (My Listings page) and the admin verifies that payment.

  const info = db.prepare(`INSERT INTO properties
    (owner_id,title,description,property_type,address,city,neighborhood,country,
     price_per_night,bedrooms,bathrooms,max_guests,area_sqft,floor_number,
     year_built,furnished,amenities,rules,images,contact_phone,status)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    req.user.id, b.title, b.description || '', b.property_type || 'apartment',
    b.address || '', b.city, b.neighborhood || '', b.country || '',
    Number(b.price_per_night),
    Number(b.bedrooms), Number(b.bathrooms), Number(b.max_guests),
    Number(b.area_sqft),
    floorValue,
    b.year_built !== '' && b.year_built !== null ? Number(b.year_built) : null,
    b.furnished || 'unfurnished',
    JSON.stringify(amenities),
    JSON.stringify(rules),
    JSON.stringify(b.images || []),
    phone,
    'pending_payment'
  );

  const propertyId = info.lastInsertRowid;

  res.json({ id: propertyId, status: 'pending_payment' });
});

router.put('/:id', auth(), requireRole('owner'), (req, res) => {
  const p = db.prepare('SELECT * FROM properties WHERE id=?').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Not found' });
  if (p.owner_id !== req.user.id) return res.status(403).json({ error: 'Forbidden' });

  const b = req.body;
  if (!Array.isArray(b.images) || b.images.length < 5) return res.status(400).json({ error: 'At least 5 images required' });
  if (!validImages(b.images)) return res.status(400).json({ error: 'Photos must be uploaded files or https links.' });
  const phone = cleanPhone(b.contact_phone);
  if (!phone) return res.status(400).json({ error: 'Your phone number is required so customers can contact you (e.g. +251911000000).' });
  const amenities = cleanList(b.amenities);
  const rules = cleanList(b.rules);
  if (!amenities) return res.status(400).json({ error: 'Amenities: each item max 40 characters, up to 30 items.' });
  if (!rules) return res.status(400).json({ error: 'House rules: each item max 40 characters, up to 30 items.' });

  const floorOk = hasFloor(b.property_type);
  if (floorOk && b.floor_number !== null && b.floor_number !== undefined && b.floor_number !== '') {
    if (!isValidNum(b.floor_number, { min: 0, integer: true })) return res.status(400).json({ error: 'Floor number cannot be negative' });
  }
  const floorValue = floorOk && b.floor_number !== '' && b.floor_number !== null && b.floor_number !== undefined
    ? Number(b.floor_number) : null;

  if (!isValidNum(b.price_per_night, { min: 1 })) return res.status(400).json({ error: 'Price must be positive' });
  if (!isValidNum(b.bedrooms, { min: 1, integer: true })) return res.status(400).json({ error: 'Bedrooms must be ≥ 1' });
  if (!isValidNum(b.bathrooms, { min: 1 })) return res.status(400).json({ error: 'Bathrooms must be ≥ 1' });
  if (!isValidNum(b.max_guests, { min: 1, integer: true })) return res.status(400).json({ error: 'Max guests must be ≥ 1' });
  if (!isValidNum(b.area_sqft, { min: 1 })) return res.status(400).json({ error: 'Area must be positive' });

  db.prepare(`UPDATE properties SET
    title=?, description=?, property_type=?, address=?, city=?, neighborhood=?, country=?,
    price_per_night=?, bedrooms=?, bathrooms=?, max_guests=?, area_sqft=?,
    floor_number=?, year_built=?, furnished=?, amenities=?, rules=?, images=?, contact_phone=?
    WHERE id=?`).run(
    b.title, b.description, b.property_type, b.address, b.city, b.neighborhood, b.country,
    Number(b.price_per_night), Number(b.bedrooms), Number(b.bathrooms),
    Number(b.max_guests), Number(b.area_sqft),
    floorValue,
    b.year_built !== '' && b.year_built !== null ? Number(b.year_built) : null,
    b.furnished, JSON.stringify(amenities),
    JSON.stringify(rules), JSON.stringify(b.images || []),
    phone, req.params.id
  );
  res.json({ ok: true });
});

router.delete('/:id', auth(), requireRole('owner'), (req, res) => {
  const p = db.prepare('SELECT * FROM properties WHERE id=?').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Not found' });
  if (p.owner_id !== req.user.id) return res.status(403).json({ error: 'Forbidden' });
  try {
    db.prepare('DELETE FROM properties WHERE id=?').run(req.params.id);
    res.json({ ok: true });
  } catch (e) {
    // It already has bookings/schedules, so it cannot be erased. Hide it instead.
    db.prepare("UPDATE properties SET status='rejected' WHERE id=?").run(req.params.id);
    res.json({ ok: true, hidden: true });
  }
});

router.post('/:id/reviews', auth(), (req, res) => {
  const { rating, comment } = req.body;
  const done = db.prepare(`SELECT 1 FROM bookings WHERE property_id=? AND customer_id=? AND status='completed'`).get(req.params.id, req.user.id);
  if (!done) return res.status(403).json({ error: 'You must complete a stay first' });
  db.prepare('INSERT INTO reviews (property_id,customer_id,rating,comment) VALUES (?,?,?,?)').run(req.params.id, req.user.id, rating, comment || '');
  res.json({ ok: true });
});

module.exports = router;