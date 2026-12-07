import { useEffect, useState } from 'react';
import api from '../api';

// Shows YOUR CBE / Telebirr details and asks the payer for the transaction reference.
// The payment is only confirmed later, when the admin verifies it.
export default function ManualPayment({ amount, onSubmit, submitLabel = 'I have paid — submit reference' }) {
  const [info, setInfo] = useState(null);
  const [method, setMethod] = useState('');
  const [reference, setReference] = useState('');
  const [phone, setPhone] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    api.get('/payments/instructions')
      .then(r => {
        if (!alive) return;
        setInfo(r.data);
        if (r.data.methods.length) setMethod(r.data.methods[0].id);
      })
      .catch(() => alive && setErr('Could not load payment details. Please refresh.'));
    return () => { alive = false; };
  }, []);

  if (!info) return <p className="muted">{err || 'Loading payment details…'}</p>;
  if (info.methods.length === 0) {
    return <div className="error">Payments are not set up yet. Please contact the admin{info.support_phone ? ` (${info.support_phone})` : ''}.</div>;
  }

  const chosen = info.methods.find(m => m.id === method);

  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    if (reference.replace(/\s/g, '').length < 6) return setErr('Enter the transaction reference from your payment receipt.');
    setBusy(true);
    try {
      await onSubmit({ method, reference: reference.trim(), payer_phone: phone.trim() });
    } catch (e2) {
      setErr(e2.response?.data?.error || 'Could not submit. Please try again.');
    } finally { setBusy(false); }
  };

  return (
    <form onSubmit={submit}>
      <div className="pay-methods">
        {info.methods.map(m => (
          <label key={m.id} className={`pay-option ${method === m.id ? 'active' : ''}`}>
            <input type="radio" name="pm" checked={method === m.id} onChange={() => setMethod(m.id)} />
            {m.label}
          </label>
        ))}
      </div>

      <div className="bank-info">
        <p><b>Step 1.</b> Send exactly <b>ETB {Number(amount).toLocaleString()}</b> to:</p>
        <p><b>{chosen.label}</b></p>
        <p>Account / number: <b>{chosen.account_number}</b></p>
        {chosen.account_name && <p>Name: <b>{chosen.account_name}</b></p>}
        <p style={{ marginTop: 10 }}><b>Step 2.</b> Enter the transaction reference from your receipt or SMS (for CBE it usually starts with “FT”).</p>
      </div>

      <label>Transaction reference</label>
      <input value={reference} onChange={e => setReference(e.target.value)} placeholder="e.g. FT26123ABCDE" autoComplete="off" />
      <label>Phone number you paid from (optional)</label>
      <input value={phone} onChange={e => setPhone(e.target.value)} placeholder="09xxxxxxxx" inputMode="tel" />

      {err && <div className="error" style={{ marginTop: 10 }}>{err}</div>}
      <button className="btn-primary full" style={{ marginTop: 14 }} disabled={busy}>
        {busy ? 'Submitting…' : submitLabel}
      </button>
      <p className="muted" style={{ marginTop: 8, fontSize: 13 }}>
        The admin checks the payment and confirms it. You will get a notification.
        {info.support_phone ? ` Questions: ${info.support_phone}.` : ''}
      </p>
    </form>
  );
}
