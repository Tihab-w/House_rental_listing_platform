import { useEffect, useState } from 'react';
import api from '../api';
import { useAuth } from '../context/useAuth';

export default function OwnerBookings() {
  const { socketReady } = useAuth();
  const [rows, setRows] = useState([]);
  const [msg, setMsg] = useState('');

  const load = () => api.get('/bookings/owner').then(r => setRows(r.data)).catch(() => {});
  useEffect(() => { load(); }, [socketReady]);

  const run = async (fn) => {
    setMsg('');
    try { await fn(); load(); }
    catch (e) { setMsg(e.response?.data?.error || 'Something went wrong. Please try again.'); }
  };

  const update = (id, status) => run(() => api.patch(`/bookings/${id}/status`, { status }));

  // The OWNER checks his own account and confirms (or rejects) the rent payment.
  const confirmRent = (b) => {
    if (!confirm(`Confirm only if you SEE ETB ${(b.total_price / 1.05).toFixed(2)} in your account/Telebirr.\n\nTransaction ID: ${b.transaction_ref}\nFrom: ${b.rent_payer_name}\n\nThe booking will be confirmed. Continue?`)) return;
    run(() => api.patch(`/payments/rent/${b.payment_id}/confirm`));
  };
  const rejectRent = (b) => {
    const reason = prompt('Why not? (the customer will see this)', 'I did not receive the money.');
    if (!reason) return;
    run(() => api.patch(`/payments/rent/${b.payment_id}/reject`, { reason }));
  };

  const payLabel = (b) => {
    if (b.status === 'confirmed') return '✅ Confirmed';
    if (b.fee_status === 'paid') {
      if (b.payment_status === 'pending') return '⏳ The customer says the rent was paid to you — please check your account and confirm';
      if (b.payment_status === 'failed') return 'You rejected the last rent payment — the customer can submit again';
      return 'Service fee verified — waiting for the customer to pay you the rent';
    }
    if (b.fee_status === 'pending') return 'Customer paid the service fee — waiting for the admin to verify it';
    return 'Customer has not paid the service fee yet';
  };

  return (
    <div className="container section">
      <h1>Bookings</h1>
      <p className="muted">After the admin verifies the service fee, the customer pays the rent to your account. You confirm it here, and the booking is confirmed.</p>
      {msg && <div className="error">{msg}</div>}
      {rows.map(b => (
        <div key={b.id} className="booking-row">
          <img src={b.images?.[0]} alt="" />
          <div className="booking-info">
            <h3>{b.title}{b.extends_booking_id ? ' 🔁' : ''}</h3>
            {b.extends_booking_id && <p className="muted">Extension of an earlier booking by this customer</p>}
            <p className="muted">Customer: {b.customer_name} ({b.customer_email})</p>
            <p className="muted">{b.check_in} → {b.check_out} • {b.guests} guests</p>
            <p>Total: <b>ETB {b.total_price?.toLocaleString()}</b> · <span className={`status ${b.status}`}>{b.status}</span></p>
            <p className="muted">{payLabel(b)}</p>
            {b.payment_status && b.payment_status !== 'failed' && (
              <div className="bank-info" style={{ marginTop: 8 }}>
                <b>Rent payment sent to you</b> ({b.payment_method?.toUpperCase()}):<br />
                Amount: <b>ETB {(b.total_price / 1.05).toLocaleString(undefined, { maximumFractionDigits: 2 })}</b><br />
                Transaction ID: <code>{b.transaction_ref}</code><br />
                From: {b.rent_payer_name}
                {b.rent_payer_account ? ` • account ${b.rent_payer_account}` : ''}
                {b.rent_payer_phone ? ` • phone ${b.rent_payer_phone}` : ''}
              </div>
            )}
          </div>
          <div className="booking-actions">
            {b.status === 'pending' && b.fee_status === 'paid' && b.payment_status === 'pending' && (
              <>
                <button className="btn-primary" onClick={() => confirmRent(b)}>✔ I received the rent</button>
                <button className="btn-ghost" onClick={() => rejectRent(b)}>✖ Not received</button>
              </>
            )}
            {b.status === 'pending' && <button className="btn-ghost" onClick={() => update(b.id, 'declined')}>Decline booking</button>}
            {b.status === 'confirmed' && <button className="btn-ghost" onClick={() => update(b.id, 'completed')}>Mark completed</button>}
          </div>
        </div>
      ))}
      {rows.length === 0 && <p className="muted">No bookings yet.</p>}
    </div>
  );
}
