import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import api from '../api';
import OwnerPayoutForm, { emptyPayout, checkPayout } from '../components/OwnerPayoutForm';
import { shrinkImage } from '../utils/image';

const empty = {
  title: '',
  description: '',
  property_type: 'apartment',
  address: '',
  city: '',
  neighborhood: '',
  country: 'Ethiopia',
  price_per_night: '',
  bedrooms: '',
  bathrooms: '',
  max_guests: '',
  area_sqft: '',
  floor_number: '',
  year_built: '',
  furnished: 'unfurnished',
  contact_phone: '',
  amenities: [],
  rules: [],
  images: [] // will hold either uploaded URLs or manually pasted URLs
};

const AMENITIES = ['WiFi','Kitchen','Parking','Air Conditioning','Pool','Gym','Garden','Lake View','TV','Washer','Heating','Pet Friendly','Elevator','Balcony','Security','Backup Generator','Water Tank'];
const RULES = ['No smoking','No pets','No parties','Quiet hours after 10pm','No overnight guests','ID required at check-in'];
const PROPERTY_TYPES = ['apartment','house','villa','studio','condo','townhouse','room','other'];
const TYPE_LABELS = { condo: 'Condominium' };
const typeLabel = (t) => TYPE_LABELS[t] || t.charAt(0).toUpperCase() + t.slice(1);
// A floor number only makes sense for these types (a house or villa has no "floor number").
const FLOOR_TYPES = ['apartment', 'studio', 'condo', 'room', 'other'];
const LISTING_FEE = 100;

export default function AddProperty() {
  const { id } = useParams();
  const nav = useNavigate();
  const [form, setForm] = useState(empty);
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadMode, setUploadMode] = useState('device'); // 'device' or 'url'
  const [manualUrl, setManualUrl] = useState('');
  const [urlNote, setUrlNote] = useState('');
  const [broken, setBroken] = useState({});          // photo links that could not be shown
  const [customAmenity, setCustomAmenity] = useState('');
  const [customRule, setCustomRule] = useState('');
  const [payout, setPayout] = useState(emptyPayout); // where customers pay the rent

  // New listing: load the payment details the owner saved before.
  useEffect(() => {
    if (id) return;
    api.get('/owner/payout').then(r => setPayout({ ...emptyPayout, ...r.data })).catch(() => {});
  }, [id]);

  useEffect(() => {
    if (!id) return;
    api.get(`/properties/${id}`).then(r => {
      const p = r.data;
      setForm({
        title: p.title || '',
        description: p.description || '',
        property_type: p.property_type || 'apartment',
        address: p.address || '',
        city: p.city || '',
        neighborhood: p.neighborhood || '',
        country: p.country || 'Ethiopia',
        price_per_night: p.price_per_night || '',
        bedrooms: p.bedrooms || '',
        bathrooms: p.bathrooms || '',
        max_guests: p.max_guests || '',
        area_sqft: p.area_sqft || '',
        floor_number: p.floor_number ?? '',
        year_built: p.year_built || '',
        furnished: p.furnished || 'unfurnished',
        contact_phone: p.contact_phone || '',
        amenities: p.amenities || [],
        rules: p.rules || [],
        images: p.images || []
      });
    }).catch(e => setErr(e.response?.data?.error || 'Failed to load'));
  }, [id]);

  const setField = (key, value) => setForm(prev => ({ ...prev, [key]: value }));

  const toggleArray = (key, value) => {
    setForm(prev => ({
      ...prev,
      [key]: prev[key].includes(value) ? prev[key].filter(x => x !== value) : [...prev[key], value]
    }));
  };

  // ----- "OTHER" amenities / rules written by the owner -----
  const addCustom = (key, text, clear) => {
    const t = text.trim().replace(/\s+/g, ' ');
    if (!t) return;
    if (t.length > 40) return setErr('Keep each item under 40 characters.');
    if (/[<>]/.test(t)) return setErr('Please do not use < or > characters.');
    if (form[key].some(x => x.toLowerCase() === t.toLowerCase())) { clear(''); return; }
    if (form[key].length >= 30) return setErr('You can add at most 30 items.');
    setErr('');
    setForm(prev => ({ ...prev, [key]: [...prev[key], t] }));
    clear('');
  };
  const onEnter = (fn) => (e) => { if (e.key === 'Enter') { e.preventDefault(); fn(); } };

  // ----- FILE UPLOAD -----
  const handleFileUpload = async (e) => {
    const files = Array.from(e.target.files);
    if (files.length === 0) return;
    if (form.images.length + files.length > 10) {
      return setErr('You can upload a maximum of 10 images.');
    }
    setUploading(true);
    setErr('');
    try {
      // Phone photos are big: shrink them first so the upload is fast and never too large.
      const small = await Promise.all(files.map(f => shrinkImage(f)));
      const formData = new FormData();
      small.forEach(file => formData.append('images', file));
      const res = await api.post('/upload', formData);
      setForm(prev => ({ ...prev, images: [...prev.images, ...res.data.urls] }));
    } catch (e) {
      setErr(e.response?.data?.error || 'Failed to upload the photos. Check your internet and try again.');
    } finally {
      setUploading(false);
      e.target.value = null;
    }
  };

  // ----- PASTE PHOTO LINKS (one or many; separate with space, comma or new line) -----
  const addManualUrl = () => {
    const parts = manualUrl.split(/[\s,]+/).map(x => x.trim()).filter(Boolean);
    if (parts.length === 0) return setUrlNote('Paste a photo link first.');

    const good = [], bad = [];
    for (const u of parts) {
      if (!/^https:\/\/\S+$/i.test(u)) bad.push(u);
      else if (!form.images.includes(u) && !good.includes(u)) good.push(u);
    }
    const room = 10 - form.images.length;
    const added = good.slice(0, Math.max(0, room));

    if (added.length) setForm(prev => ({ ...prev, images: [...prev.images, ...added] }));
    setManualUrl(bad.join('\n'));  // keep only the links that did not work, so they can be fixed

    const notes = [];
    if (added.length) notes.push(`✅ ${added.length} photo${added.length > 1 ? 's' : ''} added.`);
    if (good.length > added.length) notes.push('Maximum 10 photos.');
    if (bad.length) notes.push(`${bad.length} link${bad.length > 1 ? 's' : ''} must start with https:// — fix and add again.`);
    setUrlNote(notes.join(' '));
    setErr('');
  };

  const removeImage = (indexToRemove) => {
    setForm(prev => ({ ...prev, images: prev.images.filter((_, idx) => idx !== indexToRemove) }));
    setBroken({});
  };

  const submit = async (e) => {
    e.preventDefault();
    setErr('');

    // ----- STRICT VALIDATION (Blocks invalid / negative numbers) -----
    if (!form.title.trim()) return setErr('Title is required');
    if (!form.city.trim()) return setErr('City is required');
    if (!form.neighborhood.trim()) return setErr('Neighborhood is required');
    if (form.description.trim().length < 30) return setErr('Description must be at least 30 characters');

    const price = Number(form.price_per_night);
    if (!Number.isFinite(price) || price <= 0) return setErr('Price must be a positive number.');
    
    const bedrooms = Number(form.bedrooms);
    if (!Number.isInteger(bedrooms) || bedrooms < 1) return setErr('Bedrooms must be a positive integer (1 or more).');

    const bathrooms = Number(form.bathrooms);
    if (!Number.isFinite(bathrooms) || bathrooms < 1) return setErr('Bathrooms must be 1 or more.');

    const guests = Number(form.max_guests);
    if (!Number.isInteger(guests) || guests < 1) return setErr('Max guests must be a positive integer.');

    const area = Number(form.area_sqft);
    if (!Number.isFinite(area) || area <= 0) return setErr('Area must be a positive number.');

    if (FLOOR_TYPES.includes(form.property_type) && form.floor_number !== '' && form.floor_number !== null) {
      const floor = Number(form.floor_number);
      if (!Number.isInteger(floor) || floor < 0) return setErr('Floor number cannot be negative.');
    }

    if (form.year_built !== '' && form.year_built !== null) {
      const year = Number(form.year_built);
      const currentYear = new Date().getFullYear();
      if (!Number.isInteger(year) || year < 1800 || year > currentYear) {
        return setErr(`Year built must be between 1800 and ${currentYear}.`);
      }
    }

    if (form.images.length < 5) {
      return setErr(`At least 5 photos required (uploaded or pasted links). You have ${form.images.length}.`);
    }
    const brokenCount = form.images.filter(u => broken[u]).length;
    if (brokenCount > 0) {
      return setErr(`${brokenCount} photo link${brokenCount > 1 ? 's' : ''} cannot be shown (marked in red). Remove them or paste a direct link to the picture.`);
    }
    if (!/^\+?\d{9,15}$/.test(form.contact_phone.replace(/[\s()-]/g, ''))) {
      return setErr('Your phone number is required so customers can contact you (e.g. +251911000000).');
    }
    if (!id) {
      const problem = checkPayout(payout);
      if (problem) return setErr(problem);
    }

    const payload = {
      ...form,
      price_per_night: price,
      bedrooms: bedrooms,
      bathrooms: bathrooms,
      max_guests: guests,
      area_sqft: area,
      floor_number: FLOOR_TYPES.includes(form.property_type) && form.floor_number !== '' ? Number(form.floor_number) : null,
      year_built: form.year_built !== '' ? Number(form.year_built) : null
    };

    setSaving(true);
    try {
      if (id) {
        await api.put(`/properties/${id}`, payload);
        nav('/owner/properties');
      } else {
        await api.put('/owner/payout', payout); // save where customers pay the rent
        await api.post('/properties', payload);
        alert(`✅ Listing saved!\n\nIt goes live after you pay the one-time listing fee (${LISTING_FEE} ETB) and the admin verifies it. Next: press "Pay listing fee" on your listing.`);
        nav('/owner/properties');
      }
    } catch (e) {
      setErr(e.response?.data?.error || 'Save failed');
    } finally { setSaving(false); }
  };

  return (
    <div className="auth-card wide">
      <h2>{id ? 'Edit' : 'Add'} Property</h2>
      {err && <div className="error">{err}</div>}

      <form onSubmit={submit}>
        {/* BASIC INFO */}
        <h3 style={{ marginTop: 10 }}>Basic Info</h3>
        <label>Title *</label>
        <input value={form.title} onChange={e => setField('title', e.target.value)} required />

        <label>Description * (min 30 chars)</label>
        <textarea rows="4" value={form.description} onChange={e => setField('description', e.target.value)} />

        <div className="two">
          <div>
            <label>Property Type</label>
            <select value={form.property_type} onChange={e => {
              const t = e.target.value;
              setForm(prev => ({ ...prev, property_type: t, floor_number: FLOOR_TYPES.includes(t) ? prev.floor_number : '' }));
            }}>
              {PROPERTY_TYPES.map(t => <option key={t} value={t}>{typeLabel(t)}</option>)}
            </select>
          </div>
          <div>
            <label>Furnished?</label>
            <select value={form.furnished} onChange={e => setField('furnished', e.target.value)}>
              <option value="unfurnished">Unfurnished</option>
              <option value="semi-furnished">Semi-furnished</option>
              <option value="furnished">Fully furnished</option>
            </select>
          </div>
        </div>

        {/* LOCATION */}
        <h3 style={{ marginTop: 20 }}>Location</h3>
        <label>Address</label>
        <input value={form.address} onChange={e => setField('address', e.target.value)} />

        <div className="three">
          <div><label>City *</label><input value={form.city} onChange={e => setField('city', e.target.value)} required /></div>
          <div><label>Neighborhood *</label><input value={form.neighborhood} onChange={e => setField('neighborhood', e.target.value)} required /></div>
          <div><label>Country</label><input value={form.country} onChange={e => setField('country', e.target.value)} /></div>
        </div>

        {/* DETAILS */}
        <h3 style={{ marginTop: 20 }}>Details</h3>
        <div className="four">
          <div>
            <label>Price / month (ETB) *</label>
            <input type="number" min="1" step="1" value={form.price_per_night} onChange={e => setField('price_per_night', e.target.value)} required placeholder="e.g. 25000" />
          </div>
          <div>
            <label>Bedrooms *</label>
            <input type="number" min="1" step="1" value={form.bedrooms} onChange={e => setField('bedrooms', e.target.value)} required placeholder="e.g. 2" />
          </div>
          <div>
            <label>Bathrooms *</label>
            <input type="number" min="1" step="1" value={form.bathrooms} onChange={e => setField('bathrooms', e.target.value)} required placeholder="e.g. 1" />
          </div>
          <div>
            <label>Max guests *</label>
            <input type="number" min="1" step="1" value={form.max_guests} onChange={e => setField('max_guests', e.target.value)} required placeholder="e.g. 3" />
          </div>
        </div>

        <div className="four">
          <div><label>Area (sq ft) *</label><input type="number" min="1" value={form.area_sqft} onChange={e => setField('area_sqft', e.target.value)} required placeholder="e.g. 80" /></div>
          {FLOOR_TYPES.includes(form.property_type) && (
            <div><label>Floor number</label><input type="number" min="0" value={form.floor_number} onChange={e => setField('floor_number', e.target.value)} placeholder="e.g. 2 (0 = ground floor)" /></div>
          )}
          <div><label>Year built</label><input type="number" min="1800" max={new Date().getFullYear()} value={form.year_built} onChange={e => setField('year_built', e.target.value)} placeholder="e.g. 2020" /></div>
          <div><label>Your phone number * (customers will see it)</label><input value={form.contact_phone} onChange={e => setField('contact_phone', e.target.value)} placeholder="+251 9.." /></div>
        </div>

        {/* AMENITIES */}
        <h3 style={{ marginTop: 20 }}>Amenities</h3>
        <div className="chips">
          {AMENITIES.map(a => <button type="button" key={a} className={`chip clickable ${form.amenities.includes(a) ? 'chip-active' : ''}`} onClick={() => toggleArray('amenities', a)}>{a}</button>)}
          {form.amenities.filter(a => !AMENITIES.includes(a)).map(a => (
            <button type="button" key={a} className="chip clickable chip-active" title="Click to remove" onClick={() => toggleArray('amenities', a)}>{a} ✕</button>
          ))}
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <input value={customAmenity} maxLength={40} placeholder="Other: write your own amenity…" onChange={e => setCustomAmenity(e.target.value)}
            onKeyDown={onEnter(() => addCustom('amenities', customAmenity, setCustomAmenity))} />
          <button type="button" className="btn-ghost" onClick={() => addCustom('amenities', customAmenity, setCustomAmenity)}>+ Add</button>
        </div>

        {/* HOUSE RULES */}
        <h3 style={{ marginTop: 20 }}>House Rules</h3>
        <div className="chips">
          {RULES.map(r => <button type="button" key={r} className={`chip clickable ${form.rules.includes(r) ? 'chip-active' : ''}`} onClick={() => toggleArray('rules', r)}>{r}</button>)}
          {form.rules.filter(r => !RULES.includes(r)).map(r => (
            <button type="button" key={r} className="chip clickable chip-active" title="Click to remove" onClick={() => toggleArray('rules', r)}>{r} ✕</button>
          ))}
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <input value={customRule} maxLength={40} placeholder="Other: write your own house rule…" onChange={e => setCustomRule(e.target.value)}
            onKeyDown={onEnter(() => addCustom('rules', customRule, setCustomRule))} />
          <button type="button" className="btn-ghost" onClick={() => addCustom('rules', customRule, setCustomRule)}>+ Add</button>
        </div>

        {/* PHOTOS */}
        <h3 style={{ marginTop: 24 }}>
          Photos — {form.images.length} of 10
          {form.images.length < 5
            ? <span style={{ color: '#dc2626' }}> (need {5 - form.images.length} more)</span>
            : <span style={{ color: '#16a34a' }}> ✓ enough</span>}
        </h3>
        <p className="muted small" style={{ marginBottom: 12 }}>
          You need at least 5 photos in total. Use <b>either way</b> — or mix both. The first photo is the cover.
        </p>

        {/* Upload mode toggle */}
        <div className="two" style={{ marginBottom: 14 }}>
          <button type="button" className={`btn-${uploadMode === 'device' ? 'primary' : 'ghost'}`} onClick={() => setUploadMode('device')}>
            📁 Upload from Device
          </button>
          <button type="button" className={`btn-${uploadMode === 'url' ? 'primary' : 'ghost'}`} onClick={() => setUploadMode('url')}>
            🔗 Paste Image URL
          </button>
        </div>

        {uploadMode === 'device' && (
          <div style={{ border: '2px dashed #cbd5e1', padding: 20, borderRadius: 12, textAlign: 'center', marginBottom: 20 }}>
            <input type="file" multiple accept="image/*" onChange={handleFileUpload} disabled={uploading} style={{ display: 'none' }} id="file-upload" />
            <label htmlFor="file-upload" className="btn-primary" style={{ cursor: 'pointer', display: 'inline-block' }}>
              {uploading ? 'Uploading...' : 'Choose Photos from Device'}
            </label>
          </div>
        )}

        {uploadMode === 'url' && (
          <div style={{ marginBottom: 20 }}>
            <textarea
              rows="3"
              placeholder={'Paste photo links here (https://…).\nYou can paste several at once, one per line.'}
              value={manualUrl}
              onChange={e => setManualUrl(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); addManualUrl(); } }}
              style={{ marginBottom: 8 }}
            />
            <button type="button" className="btn-primary" onClick={addManualUrl}>+ Add photo link(s)</button>
            {urlNote && <p className="muted small" style={{ marginTop: 8 }}>{urlNote}</p>}
            <p className="muted small" style={{ marginTop: 4 }}>The link must start with https:// and open directly as a picture.</p>
          </div>
        )}

        {/* Preview */}
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(100px, 1fr))', gap: 10 }}>
          {form.images.map((url, i) => (
            <div key={i} style={{ position: 'relative', height: 100 }}>
              <img src={url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: 8, border: broken[url] ? '3px solid #dc2626' : 'none', boxSizing: 'border-box', background: '#f1f5f9' }}
                onError={() => setBroken(prev => (prev[url] ? prev : { ...prev, [url]: true }))}
                onLoad={() => setBroken(prev => { if (!prev[url]) return prev; const n = { ...prev }; delete n[url]; return n; })} />
              {broken[url] && <span style={{ position: 'absolute', top: '40%', left: 0, right: 0, textAlign: 'center', color: '#dc2626', fontSize: 11, fontWeight: 700 }}>Can't load</span>}
              <button type="button" onClick={() => removeImage(i)} style={{ position: 'absolute', top: 4, right: 4, background: 'rgba(220, 38, 38, 0.9)', color: 'white', border: 'none', borderRadius: '50%', width: 24, height: 24, cursor: 'pointer', fontWeight: 'bold' }}>✕</button>
              {i === 0 && <span style={{ position: 'absolute', bottom: 4, left: 4, background: 'var(--primary)', color: 'white', fontSize: 10, padding: '2px 6px', borderRadius: 4 }}>Cover</span>}
            </div>
          ))}
        </div>

        {/* WHERE CUSTOMERS PAY THE RENT */}
        {!id && (
          <>
            <h3 style={{ marginTop: 28 }}>💳 Where customers pay you the rent</h3>
            <OwnerPayoutForm value={payout} onChange={setPayout} />
          </>
        )}

        {/* LISTING FEE INFO */}
        {!id && (
          <div className="panel" style={{ background: '#f7f8fa', border: '1px solid #e5e8ee', padding: 20, marginTop: 30 }}>
            <h3>Listing fee</h3>
            <p>A one-time fee of <b>{LISTING_FEE} ETB</b> activates your listing. After saving, you will see the payment details on <b>My Listings</b>. Your listing goes live once the admin verifies your payment.</p>
          </div>
        )}

        <button className="btn-primary full" disabled={saving || uploading} style={{ marginTop: 20 }}>
          {saving ? 'Saving...' : id ? 'Save Changes' : 'Save Listing'}
        </button>
      </form>
    </div>
  );
}