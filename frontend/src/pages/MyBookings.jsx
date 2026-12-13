import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api from '../api';
import { useAuth } from '../context/useAuth';

const DAY = 86400000;
const EXTEND_WINDOW = 7; // a stay can be extended during its last 7 days, whatever its length

const isoToday = () => new Date().toISOString().slice(0, 10);
const daysBetween = (fromIso, toIso) => Math.round((Date.parse(toIso) - Date.parse(fromIso)) / DAY);
const addDays = (iso, n) => new Date(Date.parse(iso) + n * DAY).toISOString().slice(0, 10);

// Where is this booking in the 2-step payment?
function stageText(b) {
  if (b.status === 'confirmed') return '✅ Confirmed';
  if (['cancelled', 'declined', 'completed'].includes(b.status)) return '';
  if (b.fee_status === 'pending') return '⏳ Service fee: waiting for admin';
  if (b.fee_status === 'failed') return '❌ Service fee rejected — submit again';
  if (b.fee_status !== 'paid') return '💵 Step 1: pay the service fee';
  if (b.payment_status === 'pending') return '⏳ Rent payment: waiting for the owner to confirm';
  if (b.payment_status === 'failed') return '❌ Owner did not confirm the rent — submit again';
  return '🏠 Step 2: pay the rent to the owner';
}

// Choose the new end date, see the price, then go to payment (service fee again).
function ExtendPanel({ booking, onClose }) {
  const nav = useNavigate();
  const [info, setInfo] = useState(null);
  const [checkOut, setCheckOut] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    api.get(`/bookings/${booking.id}/extend-info`)
      .then(r => { if (alive) setInfo(r.data); })
      .catch(e => { if (alive) setErr(e.response?.data?.error || 'Could not load the extension details.'); });
    return () => { alive = false; };
  }, [booking.id]);

  if (!info) return <p className="muted">{err || 'Loading…'}</p>;

  if (!info.can_extend) {
    return (
      <div>
        <p>{info.reason}</p>
        <button className="btn-ghost" onClick={onClose}>Close</button>
      </div>
    );
  }

  const days = checkOut ? daysBetween(info.check_in, checkOut) : 0;
  const valid = days >= 1 && checkOut <= info.max_check_out;
  const months = days > 0 ? Math.max(1, Math.round((days / 30) * 10) / 10) : 0;
  const rent = months * info.price_per_month;
  const fee = Math.round(rent * info.fee_rate * 100) / 100;

  const quick = [30, 60, 90]
    .map(d => ({ d, date: addDays(info.check_in, d) }))
    .filter(q => q.date <= info.max_check_out);

  const submit = async () => {
    setErr('');
    if (!valid) return setErr('Choose a valid new end date.');
    setBusy(true);
    try {
      const r = await api.post(`/bookings/${booking.id}/extend`, { check_out: checkOut });
      nav(`/checkout/${r.data.booking.id}`);
    } catch (e) {
      setErr(e.response?.data?.error || 'Could not extend. Please try again.');
      setBusy(false);
    }
  };

  return (
    <div>
      <h3>🔁 Extend your stay at {info.title}</h3>
      <p className="muted">
        Your new period starts on <b>{info.check_in}</b> (when your current stay ends).
        {info.available_until ? ` Someone else booked from ${info.available_until}, so that is the latest end date.` : ' The longest is 3 months.'}
      </p>

      <label>Extend for</label>
      <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
        {quick.map(q => (
          <button key={q.d} type="button"
            className={checkOut === q.date ? 'btn-primary' : 'btn-ghost'}
            onClick={() => setCheckOut(q.date)}>
            {q.d / 30} month{q.d > 30 ? 's' : ''}
          </button>
        ))}
      </div>

      <label>…or choose the new end date</label>
      <input type="date" min={addDays(info.check_in, 1)} max={info.max_check_out} value={checkOut} onChange={e => setCheckOut(e.target.value)} />

      {valid && (
        <div className="bank-info" style={{ marginTop: 12 }}>
          <div>{info.check_in} → {checkOut} ({days} days)</div>
          <div>Rent (you pay the owner in step 2): <b>ETB {rent.toLocaleString()}</b></div>
          <div>Service fee (5%) — <b>pay now, again</b>: <b>ETB {fee.toLocaleString()}</b></div>
        </div>
      )}

      {err && <div className="error" style={{ marginTop: 10 }}>{err}</div>}
      <div className="row" style={{ marginTop: 14, gap: 8 }}>
        <button className="btn-primary" onClick={submit} disabled={!valid || busy}>
          {busy ? 'Please wait…' : 'Extend & pay service fee'}
        </button>
        <button className="btn-ghost" onClick={onClose}>Cancel</button>
      </div>
      <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
        You pay the service fee again (step 1). After the admin verifies it, you pay the rent for the extra period to the owner (step 2).
      </p>
    </div>
  );
}

export default function MyBookings() {
  const { socketReady } = useAuth();
  const [rows, setRows] = useState([]);
  const [extendingId, setExtendingId] = useState(null);

  const load = () => api.get('/bookings/mine').then(r => setRows(r.data)).catch(() => {});
  useEffect(() => { load(); }, [socketReady]);

  const cancel = async (id) => {
    if (!confirm('Cancel this booking?')) return;
    await api.patch(`/bookings/${id}/cancel`);
    load();
  };

  // Any confirmed booking can be extended during its last 7 days. Once the next
  // period is booked there is nothing more to extend.
  const extension = (b) => {
    if (!['confirmed', 'completed'].includes(b.status)) return null;
    const left = daysBetween(isoToday(), b.check_out); // days until the stay ends
    if (left < 0) return null;
    const alreadyExtended = rows.some(o =>
      o.id !== b.id && o.property_id === b.property_id &&
      ['pending', 'confirmed'].includes(o.status) &&
      o.check_in >= b.check_out && daysBetween(b.check_out, o.check_in) <= 7);
    if (alreadyExtended) return { state: 'done' };
    if (left <= EXTEND_WINDOW) return { state: 'open', left };
    return { state: 'later', from: addDays(b.check_out, -EXTEND_WINDOW), left };
  };

  return (
    <div className="container section">
      <h1>My Bookings</h1>
      {rows.length === 0 && <p className="muted">No bookings yet.</p>}
      {rows.map(b => {
        const text = stageText(b);
        const ext = extension(b);
        const waiting = b.fee_status === 'pending' || (b.fee_status === 'paid' && b.payment_status === 'pending');
        return (
          <div key={b.id}>
            <div className="booking-row">
              <img src={b.images?.[0]} alt="" />
              <div className="booking-info">
                <h3>{b.title}{b.extends_booking_id ? ' 🔁' : ''}</h3>
                {b.extends_booking_id && <p className="muted">Extension of an earlier booking</p>}
                <p className="muted">{b.check_in} → {b.check_out} • Guests {b.guests}</p>
                <p>Total: <b>ETB {b.total_price?.toLocaleString()}</b> • Owner: {b.owner_name}{b.owner_phone ? ` • 📞 ${b.owner_phone}` : ''}</p>
                <p>Status: <span className={`status ${b.status}`}>{b.status}</span></p>
                {text && <p>{text}</p>}
                {ext?.state === 'open' && (
                  <p style={{ color: '#16a34a', fontWeight: 600 }}>
                    🔁 Your stay ends {ext.left === 0 ? 'today' : `in ${ext.left} day${ext.left > 1 ? 's' : ''}`} — you can extend it now.
                  </p>
                )}
                {ext?.state === 'later' && (
                  <p className="muted">🔁 You can extend this stay from {ext.from} (the last {EXTEND_WINDOW} days).</p>
                )}
                {ext?.state === 'done' && <p className="muted">🔁 You already booked the next period.</p>}
              </div>
              <div className="booking-actions">
                {b.status === 'pending' && (
                  <Link className="btn-primary" to={`/checkout/${b.id}`}>{waiting ? 'View status' : 'Continue payment'}</Link>
                )}
                {ext?.state === 'open' && (
                  <button className="btn-primary" onClick={() => setExtendingId(extendingId === b.id ? null : b.id)}>
                    {extendingId === b.id ? 'Close' : '🔁 Extend stay'}
                  </button>
                )}
                {ext?.state === 'later' && (
                  <button className="btn-ghost" disabled title={`Opens ${ext.from}`}>🔁 Extend (from {ext.from})</button>
                )}
                {!['cancelled', 'completed', 'declined'].includes(b.status) && (
                  <button className="btn-ghost" onClick={() => cancel(b.id)}>Cancel</button>
                )}
                <Link className="btn-ghost" to={`/chat/${b.owner_id}`}>Chat</Link>
              </div>
            </div>
            {extendingId === b.id && (
              <div className="panel" style={{ marginBottom: 18 }}>
                <ExtendPanel booking={b} onClose={() => setExtendingId(null)} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
