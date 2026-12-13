import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../api';
import ManualPayment from '../components/ManualPayment';
import OwnerPayoutForm, { emptyPayout, checkPayout } from '../components/OwnerPayoutForm';

const LISTING_FEE = 100;

export default function OwnerProperties() {
  const [rows, setRows] = useState([]);
  const [paying, setPaying] = useState(null); // property id whose payment form is open
  const [payout, setPayout] = useState(emptyPayout);
  const [payoutMsg, setPayoutMsg] = useState({ type: '', text: '' });
  const [savingPayout, setSavingPayout] = useState(false);

  const load = () => api.get('/properties/mine').then(r => setRows(r.data)).catch(() => {});
  useEffect(() => {
    load();
    api.get('/owner/payout').then(r => setPayout({ ...emptyPayout, ...r.data })).catch(() => {});
  }, []);

  const savePayout = async () => {
    const problem = checkPayout(payout);
    if (problem) return setPayoutMsg({ type: 'error', text: problem });
    setSavingPayout(true);
    try {
      const r = await api.put('/owner/payout', payout);
      setPayout({ ...emptyPayout, ...r.data });
      setPayoutMsg({ type: 'ok', text: '✅ Payment details saved.' });
    } catch (e) {
      setPayoutMsg({ type: 'error', text: e.response?.data?.error || 'Could not save.' });
    } finally { setSavingPayout(false); }
  };

  const del = async (id) => {
    if (!confirm('Delete listing? (If it already has bookings it will be hidden instead.)')) return;
    await api.delete(`/properties/${id}`);
    load();
  };

  const submitFee = (propertyId) => async (data) => {
    await api.post('/payments/listing', { property_id: propertyId, ...data });
    setPaying(null);
    load();
  };

  const badge = (p) => {
    if (p.status === 'available') return <span className="status confirmed">Live</span>;
    if (p.status === 'rejected') return <span className="status declined">Hidden by admin</span>;
    if (p.fee_status === 'pending') return <span className="status pending">Fee submitted — waiting for admin</span>;
    return <span className="status pending">Not live — listing fee needed</span>;
  };

  return (
    <div>
      <div className="panel" style={{ marginBottom: 24 }}>
        <h3>💳 Where customers pay you the rent</h3>
        <OwnerPayoutForm value={payout} onChange={setPayout} />
        {payoutMsg.text && <div className={payoutMsg.type === 'error' ? 'error' : 'muted'} style={{ marginTop: 10 }}>{payoutMsg.text}</div>}
        <button className="btn-primary" style={{ marginTop: 12 }} onClick={savePayout} disabled={savingPayout}>
          {savingPayout ? 'Saving…' : 'Save payment details'}
        </button>
      </div>

      <div className="row-between">
        <h1>My Listings</h1>
        <Link to="/owner/properties/new" className="btn-primary">+ Add property</Link>
      </div>
      <div className="grid">
        {rows.map(p => (
          <div key={p.id} className="card">
            <img src={p.images?.[0]} alt="" />
            <div className="card-body">
              <h3>{p.title}</h3>
              <p className="muted">{p.city}</p>
              <p><b>ETB {Number(p.price_per_night).toLocaleString()}</b> / month</p>
              <p>{badge(p)}</p>

              {p.status === 'pending_payment' && p.fee_status === 'failed' && (
                <div className="error">Payment not verified: {p.fee_reject_reason}. Please submit the correct details.</div>
              )}
              {p.status === 'pending_payment' && p.fee_status !== 'pending' && (
                paying === p.id
                  ? <div className="panel" style={{ marginTop: 10 }}>
                      <h4>Pay the listing fee: ETB {LISTING_FEE}</h4>
                      <ManualPayment amount={LISTING_FEE} onSubmit={submitFee(p.id)} receiverLabel="the platform" />
                    </div>
                  : <button className="btn-primary" style={{ marginTop: 8 }} onClick={() => setPaying(p.id)}>Pay listing fee (ETB {LISTING_FEE})</button>
              )}

              <div className="row" style={{ marginTop: 10 }}>
                <Link to={`/owner/properties/${p.id}/edit`} className="btn-ghost">Edit</Link>
                <button className="btn-ghost" onClick={() => del(p.id)}>Delete</button>
              </div>
            </div>
          </div>
        ))}
      </div>
      {rows.length === 0 && <p className="muted">You have no listings yet.</p>}
    </div>
  );
}
