import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import api from '../api';
import ManualPayment from '../components/ManualPayment';

const SERVICE_FEE_RATE = 0.05;

export default function Checkout() {
  const { bookingId } = useParams();
  const nav = useNavigate();
  const [booking, setBooking] = useState(null);
  const [done, setDone] = useState(null);

  const load = () => api.get('/bookings/mine').then(r => {
    const b = r.data.find(x => x.id === Number(bookingId));
    if (!b) { nav('/'); return; }
    setBooking(b);
  }).catch(() => {});

  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [bookingId]);

  if (!booking) return <p style={{ padding: 40 }}>Loading…</p>;

  const total = Number(booking.total_price);
  const rent = Math.round((total / (1 + SERVICE_FEE_RATE)) * 100) / 100;
  const fee = Math.round((total - rent) * 100) / 100;

  const submit = async (data) => {
    const r = await api.post('/payments', { booking_id: booking.id, ...data });
    setDone(r.data);
  };

  const pending = done || booking.payment_status === 'pending';
  const paid = booking.payment_status === 'paid';

  if (paid) {
    return (
      <div className="container section">
        <div className="pay-success">
          <h1>✅ Booking confirmed</h1>
          <p>Your service fee was verified. Pay the rent <b>ETB {rent.toLocaleString()}</b> directly to the owner as agreed.</p>
          <button className="btn-primary" onClick={() => nav('/bookings')}>My Bookings</button>
        </div>
      </div>
    );
  }

  if (pending) {
    return (
      <div className="container section">
        <div className="pay-success">
          <h1>⏳ Waiting for admin verification</h1>
          <p>Service fee: <b>ETB {fee.toLocaleString()}</b></p>
          <p>Reference: <code>{done?.payment?.transaction_ref || booking.transaction_ref}</code></p>
          <p className="muted">We will notify you as soon as the admin has checked your payment and confirmed the booking.</p>
          <div className="row" style={{ justifyContent: 'center' }}>
            <button className="btn-primary" onClick={() => nav('/bookings')}>My Bookings</button>
            <button className="btn-ghost" onClick={() => nav('/')}>Browse more</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="container section">
      <h1>Checkout</h1>
      <div className="checkout-grid">
        <div className="panel">
          <h3>Booking Summary</h3>
          <p><b>{booking.title}</b></p>
          <p className="muted">{booking.check_in} → {booking.check_out}</p>
          <p>Guests: {booking.guests}</p>
          <hr />
          <div style={{ fontSize: 14, lineHeight: 1.9 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>Rent (paid directly to the owner)</span><span>ETB {rent.toLocaleString()}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 18, fontWeight: 700, marginTop: 8 }}>
              <span>Service fee to pay now (5%)</span><span>ETB {fee.toLocaleString()}</span>
            </div>
          </div>
          <p className="muted" style={{ marginTop: 12 }}>
            The service fee confirms your booking. It is paid to the platform; the rent is arranged with the owner.
          </p>
        </div>

        <div className="panel">
          <h3>Pay the service fee</h3>
          <ManualPayment amount={fee} onSubmit={submit} />
        </div>
      </div>
    </div>
  );
}
