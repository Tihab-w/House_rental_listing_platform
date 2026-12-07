import { useEffect, useState } from 'react';
import api from '../api';
import { useAuth } from '../context/useAuth';

export default function OwnerBookings() {
  const { socketReady } = useAuth();
  const [rows, setRows] = useState([]);
  const [msg, setMsg] = useState('');

  const load = () => api.get('/bookings/owner').then(r => setRows(r.data)).catch(() => {});
  useEffect(() => { load(); }, [socketReady]);

  const update = async (id, status) => {
    setMsg('');
    try {
      await api.patch(`/bookings/${id}/status`, { status });
      load();
    } catch (e) {
      setMsg(e.response?.data?.error || 'Could not update the booking.');
    }
  };

  const payLabel = (b) => {
    if (!b.payment_status) return 'Customer has not paid the service fee yet';
    if (b.payment_status === 'pending') return 'Fee submitted — waiting for admin verification';
    if (b.payment_status === 'paid') return 'Fee verified ✔';
    return 'Last payment was rejected — customer must resubmit';
  };

  return (
    <div className="container section">
      <h1>Bookings</h1>
      {msg && <div className="error">{msg}</div>}
      {rows.map(b => (
        <div key={b.id} className="booking-row">
          <img src={b.images?.[0]} alt="" />
          <div className="booking-info">
            <h3>{b.title}</h3>
            <p className="muted">Customer: {b.customer_name} ({b.customer_email})</p>
            <p className="muted">{b.check_in} → {b.check_out} • {b.guests} guests</p>
            <p>Total: <b>ETB {b.total_price?.toLocaleString()}</b> · <span className={`status ${b.status}`}>{b.status}</span></p>
            <p className="muted">{payLabel(b)}</p>
          </div>
          <div className="booking-actions">
            {b.status === 'pending' && (
              <>
                <button className="btn-primary" disabled={b.payment_status !== 'paid'} onClick={() => update(b.id, 'confirmed')}>Accept</button>
                <button className="btn-ghost" onClick={() => update(b.id, 'declined')}>Decline</button>
              </>
            )}
            {b.status === 'confirmed' && <button className="btn-ghost" onClick={() => update(b.id, 'completed')}>Mark completed</button>}
          </div>
        </div>
      ))}
      {rows.length === 0 && <p className="muted">No bookings yet.</p>}
    </div>
  );
}
