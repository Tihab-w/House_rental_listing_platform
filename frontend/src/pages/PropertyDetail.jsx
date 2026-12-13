import { useEffect, useState } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import api from '../api';
import { useAuth } from '../context/useAuth';

export default function PropertyDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { user } = useAuth();
  const [search] = useSearchParams();
  // "Extend stay" from My Bookings opens this page with ?extend=<date the stay ends>
  const extendFrom = search.get('extend');
  
  const [p, setP] = useState(null);
  const [bookedDates, setBookedDates] = useState([]);
  const [range, setRange] = useState({
    check_in: extendFrom && /^\d{4}-\d{2}-\d{2}$/.test(extendFrom) ? extendFrom : '',
    check_out: '',
    guests: 1
  });
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(true);
  const [imgIndex, setImgIndex] = useState(0);

  useEffect(() => {
    Promise.all([
      api.get(`/properties/${id}`),
      api.get(`/bookings/availability/${id}`)
    ]).then(([propRes, datesRes]) => {
      setP(propRes.data);
      setBookedDates(datesRes.data);
    })
    .catch(() => setErr('Property not found'))
    .finally(() => setLoading(false));
  }, [id]);

  if (loading) return <div className="container section">Loading…</div>;
  if (!p) return <div className="container section"><div className="error">{err}</div></div>;

  const hasOverlap = () => {
    if (!range.check_in || !range.check_out) return false;
    return bookedDates.some(b => (range.check_in < b.check_out && range.check_out > b.check_in));
  };

  const isOverlapping = hasOverlap();

  // One booking = at most 3 months (90 days).
  const MAX_DAYS = 90;
  const addDays = (iso, n) => new Date(new Date(iso).getTime() + n * 86400000).toISOString().slice(0, 10);
  const today = new Date().toISOString().slice(0, 10);
  const rawDays = range.check_in && range.check_out
    ? Math.round((new Date(range.check_out) - new Date(range.check_in)) / 86400000) : 0;
  const tooLong = rawDays > MAX_DAYS;

  const days = range.check_in && range.check_out && !isOverlapping
    ? Math.max(0, Math.ceil((new Date(range.check_out) - new Date(range.check_in)) / 86400000))
    : 0;

  const months = days > 0 ? Math.max(1, Math.round(days / 30 * 10) / 10) : 0;

  const subtotal = months * p.price_per_night;
  const serviceFee = Math.round(subtotal * 0.05 * 100) / 100;
  const total = subtotal + serviceFee;

  const book = async () => {
    setErr('');
    if (!user) return nav('/login');
    if (user.role !== 'customer') return setErr('Only customers can book properties.');
    if (!range.check_in || !range.check_out) return setErr('Please select check-in and check-out dates.');
    if (new Date(range.check_in) >= new Date(range.check_out)) return setErr('Check-out must be after check-in.');
    if (isOverlapping) return setErr('The house is already taken for these dates. Please select other dates or find another house.');
    if (tooLong) return setErr('One booking can be at most 3 months (90 days). To stay longer, extend during the last 7 days of your stay.');

    try {
      const r = await api.post('/bookings', { 
        property_id: p.id,
        check_in: range.check_in,
        check_out: range.check_out,
        guests: Number(range.guests)
      });
      nav(`/checkout/${r.data.booking.id}`);
    } catch (e) {
      setErr(e.response?.data?.error || 'Booking failed.');
    }
  };

  const contact = async () => {
    if (!user) return nav('/login');
    const text = prompt('Message to owner:');
    if (!text) return;
    try {
      await api.post('/messages', { receiver_id: p.owner_id, content: text, property_id: p.id });
      nav(`/chat/${p.owner_id}`);
    } catch (e) { alert('Failed to send message'); }
  };

  return (
    <div className="container section">
      <div className="gallery">
        <img src={p.images[imgIndex]} alt="" className="main-img" />
        <div className="thumbs">
          {p.images.map((src, i) => (
            <img key={i} src={src} alt="" className={i === imgIndex ? 'active' : ''} onClick={() => setImgIndex(i)} />
          ))}
        </div>
      </div>

      <div className="detail-grid">
        <div>
          <h1>{p.title}</h1>
          <p className="muted">📍 {p.address}, {p.neighborhood}, {p.city}</p>
          <div className="chips" style={{ marginTop: 16 }}>
            <span className="chip">🛏 {p.bedrooms} bedrooms</span>
            <span className="chip">🛁 {p.bathrooms} bathrooms</span>
            <span className="chip">👥 up to {p.max_guests} guests</span>
            <span className="chip">📐 {p.area_sqft} sqft</span>
          </div>

          <h3 style={{ marginTop: 24 }}>Description</h3>
          <p>{p.description}</p>

          <h3 style={{ marginTop: 24 }}>Amenities</h3>
          <div className="chips">
            {p.amenities.map(a => <span key={a} className="chip">{a}</span>)}
          </div>

          <h3 style={{ marginTop: 24 }}>House Rules</h3>
          <div className="chips">
            {p.rules && p.rules.length > 0 ? p.rules.map(r => <span key={r} className="chip">{r}</span>) : <span className="muted">No specific rules provided.</span>}
          </div>
        </div>

        <aside className="booking-box">
          <div className="price">ETB {p.price_per_night?.toLocaleString()} <span className="muted">/ month</span></div>

          {bookedDates.length > 0 && (
            <div style={{ background: '#fee2e2', padding: '10px', borderRadius: '8px', marginBottom: '15px', fontSize: '13px' }}>
              <b>Booked Dates (Unavailable):</b>
              <ul style={{ paddingLeft: '20px', marginTop: '5px' }}>
                {bookedDates.map((b, i) => <li key={i}>{b.check_in} to {b.check_out}</li>)}
              </ul>
            </div>
          )}

          {err && <div className="error">{err}</div>}
          {isOverlapping && <div className="error" style={{ fontWeight: 600 }}>⚠️ The house is taken up to your selected dates. Please select other dates or find another house.</div>}

          {extendFrom && (
            <div className="muted" style={{ background: '#eef6ff', padding: 10, borderRadius: 8, fontSize: 13, marginBottom: 10 }}>
              Extending your stay: your new booking starts when the current one ends ({extendFrom}).
            </div>
          )}

          <label>Check-in</label>
          <input type="date" min={today} value={range.check_in} onChange={e => setRange({ ...range, check_in: e.target.value })} />

          <label>Check-out</label>
          <input type="date" min={range.check_in ? addDays(range.check_in, 1) : today}
            max={range.check_in ? addDays(range.check_in, MAX_DAYS) : undefined}
            value={range.check_out} onChange={e => setRange({ ...range, check_out: e.target.value })} />
          <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>
            Maximum 3 months (90 days) per booking. To continue after that, extend during the last 7 days of your stay.
          </p>
          {tooLong && <div className="error" style={{ fontWeight: 600 }}>⚠️ Maximum stay per booking is 3 months (90 days).</div>}

          <label>Guests</label>
          <input type="number" min="1" max={p.max_guests} value={range.guests} onChange={e => setRange({ ...range, guests: e.target.value })} />

          {months > 0 && (
            <div className="breakdown" style={{ marginTop: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                <span>ETB {p.price_per_night?.toLocaleString()} × {months} months</span>
                <span>ETB {subtotal.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', color: '#8b93a5', fontSize: 13 }}>
                <span>Service fee (5%)</span>
                <span>ETB {serviceFee.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
              </div>
              <div className="total" style={{ display: 'flex', justifyContent: 'space-between', marginTop: 10, paddingTop: 10, borderTop: '1px solid #e5e8ee', fontWeight: 700 }}>
                <span>Total (rent + service fee)</span>
                <span>ETB {total.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
              </div>
            </div>
          )}

          {months > 0 && (
            <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
              Step 1: pay the 5% service fee. After the admin verifies it, step 2: pay the rent to the owner.
            </p>
          )}

          <button className="btn-primary full" style={{ marginTop: 16 }} onClick={book} disabled={user?.role !== 'customer' || isOverlapping || tooLong}>
            {user?.role === 'customer' ? 'Book now & Pay' : 'Owners cannot book'}
          </button>

          {p.contact_phone && (
            <p style={{ marginTop: 14, textAlign: 'center' }}>
              📞 Owner phone: <a href={`tel:${p.contact_phone}`}><b>{p.contact_phone}</b></a>
            </p>
          )}

          <button className="btn-ghost full" style={{ marginTop: 8 }} onClick={contact}>💬 Message owner</button>
        </aside>
      </div>
    </div>
  );
}