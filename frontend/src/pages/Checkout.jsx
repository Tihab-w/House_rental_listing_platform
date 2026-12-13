import { useCallback, useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import api from '../api';
import ManualPayment from '../components/ManualPayment';

const SERVICE_FEE_RATE = 0.05;

function Steps({ stage }) {
  const items = [
    ['fee', '1. Service fee'],
    ['rent', '2. Rent to owner'],
    ['done', '3. Confirmed']
  ];
  const order = { fee: 0, rent: 1, done: 2 };
  return (
    <div className="chips" style={{ marginBottom: 18 }}>
      {items.map(([k, label]) => (
        <span key={k} className={`chip ${order[k] <= order[stage] ? 'chip-active' : ''}`}>{label}</span>
      ))}
    </div>
  );
}

export default function Checkout() {
  const { bookingId } = useParams();
  const nav = useNavigate();
  const [booking, setBooking] = useState(null);
  const [rentInfo, setRentInfo] = useState(null);
  const [rentErr, setRentErr] = useState('');

  const load = useCallback(() => api.get('/bookings/mine').then(r => {
    const b = r.data.find(x => x.id === Number(bookingId));
    if (!b) { nav('/'); return; }
    setBooking(b);
  }).catch(() => {}), [bookingId, nav]);

  useEffect(() => { load(); }, [load]);

  const feeOk = booking?.fee_status === 'paid';
  const needRentForm = !!booking && booking.status === 'pending' && feeOk &&
    booking.payment_status !== 'pending' && booking.payment_status !== 'paid';

  // The owner's payment details are only returned after the admin verified the fee.
  useEffect(() => {
    if (!needRentForm) return undefined;
    let alive = true;
    api.get(`/payments/rent-instructions/${bookingId}`)
      .then(r => { if (alive) { setRentInfo(r.data); setRentErr(''); } })
      .catch(e => { if (alive) setRentErr(e.response?.data?.error || 'Could not load the owner’s payment details.'); });
    return () => { alive = false; };
  }, [needRentForm, bookingId]);

  if (!booking) return <p style={{ padding: 40 }}>Loading…</p>;

  const total = Number(booking.total_price);
  const rent = Math.round((total / (1 + SERVICE_FEE_RATE)) * 100) / 100;
  const fee = Math.round((total - rent) * 100) / 100;

  const submitFee = async (data) => {
    await api.post('/payments', { booking_id: booking.id, ...data });
    await load();
  };
  const submitRent = async (data) => {
    await api.post('/payments/rent', { booking_id: booking.id, ...data });
    await load();
  };

  const refreshBtn = <button className="btn-ghost" onClick={load}>🔄 Check status</button>;

  // ---- finished / closed ----
  if (booking.status === 'confirmed' || booking.payment_status === 'paid') {
    return (
      <div className="container section">
        <Steps stage="done" />
        <div className="pay-success">
          <h1>✅ Booking confirmed</h1>
          <p>The admin verified your service fee and the owner confirmed your rent payment. Enjoy your stay!</p>
          {booking.owner_phone && <p>Owner phone: <b>{booking.owner_phone}</b></p>}
          <button className="btn-primary" onClick={() => nav('/bookings')}>My Bookings</button>
        </div>
      </div>
    );
  }
  if (['cancelled', 'declined', 'completed'].includes(booking.status)) {
    return (
      <div className="container section">
        <div className="pay-success">
          <h1>This booking is {booking.status}</h1>
          <button className="btn-primary" onClick={() => nav('/bookings')}>My Bookings</button>
        </div>
      </div>
    );
  }

  // ---- waiting: admin is checking the service fee ----
  if (booking.fee_status === 'pending') {
    return (
      <div className="container section">
        <Steps stage="fee" />
        <div className="pay-success">
          <h1>⏳ Waiting for the admin to verify your service fee</h1>
          <p>Service fee: <b>ETB {fee.toLocaleString()}</b></p>
          <p>Transaction ID: <code>{booking.fee_ref}</code></p>
          <p className="muted">When it is verified you will get a notification, and the owner’s payment details will appear here so you can pay the rent.</p>
          <div className="row" style={{ justifyContent: 'center' }}>
            {refreshBtn}
            <button className="btn-primary" onClick={() => nav('/bookings')}>My Bookings</button>
          </div>
        </div>
      </div>
    );
  }

  // ---- waiting: admin is confirming the rent payment ----
  if (feeOk && booking.payment_status === 'pending') {
    return (
      <div className="container section">
        <Steps stage="rent" />
        <div className="pay-success">
          <h1>⏳ Waiting for the owner to confirm your rent payment</h1>
          <p>Rent paid to the owner: <b>ETB {rent.toLocaleString()}</b></p>
          <p>Transaction ID: <code>{booking.transaction_ref}</code></p>
          {booking.owner_phone && <p>Owner phone: <b>{booking.owner_phone}</b></p>}
          <p className="muted">The owner checks his account and confirms. Your booking is confirmed as soon as he does. If it takes long, call the owner.</p>
          <div className="row" style={{ justifyContent: 'center' }}>
            {refreshBtn}
            <button className="btn-primary" onClick={() => nav('/bookings')}>My Bookings</button>
          </div>
        </div>
      </div>
    );
  }

  // ---- STAGE 2: pay the rent to the owner ----
  if (feeOk) {
    return (
      <div className="container section">
        <Steps stage="rent" />
        <h1>Pay the rent to the owner</h1>
        <div className="checkout-grid">
          <div className="panel">
            <h3>{booking.title}</h3>
            <p className="muted">{booking.check_in} → {booking.check_out}</p>
            <p>✅ Service fee verified</p>
            <hr />
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 18, fontWeight: 700 }}>
              <span>Rent to pay the owner</span><span>ETB {rent.toLocaleString()}</span>
            </div>
            {rentInfo?.owner_phone && <p style={{ marginTop: 12 }}>Owner phone: <b>{rentInfo.owner_phone}</b></p>}
            {booking.payment_status === 'failed' && (
              <div className="error" style={{ marginTop: 12 }}>
                The owner did not confirm your last rent payment{booking.rent_reject_reason ? `: ${booking.rent_reject_reason}` : ''}. Please check and submit again, or call the owner.
              </div>
            )}
          </div>
          <div className="panel">
            <h3>Pay the owner</h3>
            {rentErr && <div className="error">{rentErr}</div>}
            {!rentInfo && !rentErr && <p className="muted">Loading the owner’s payment details…</p>}
            {rentInfo && (
              <ManualPayment
                amount={rentInfo.amount}
                methods={rentInfo.methods}
                receiverLabel={`the owner (${rentInfo.owner_name})`}
                onSubmit={submitRent}
                submitLabel="I paid the owner — submit details"
              />
            )}
          </div>
        </div>
      </div>
    );
  }

  // ---- STAGE 1: pay the service fee to the platform ----
  return (
    <div className="container section">
      <Steps stage="fee" />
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
              <span>Rent (step 2, paid to the owner)</span><span>ETB {rent.toLocaleString()}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 18, fontWeight: 700, marginTop: 8 }}>
              <span>Service fee to pay now (5%)</span><span>ETB {fee.toLocaleString()}</span>
            </div>
          </div>
          <p className="muted" style={{ marginTop: 12 }}>
            Step 1: pay the service fee to the platform. After the admin verifies it, you will see the owner’s account and pay the rent to the owner (step 2). The owner then confirms it.
          </p>
          {booking.fee_status === 'failed' && (
            <div className="error" style={{ marginTop: 12 }}>
              Your last payment was not verified{booking.fee_reject_reason ? `: ${booking.fee_reject_reason}` : ''}. Please check and submit again.
            </div>
          )}
        </div>

        <div className="panel">
          <h3>Pay the service fee</h3>
          <ManualPayment amount={fee} onSubmit={submitFee} receiverLabel="the platform" />
        </div>
      </div>
    </div>
  );
}
