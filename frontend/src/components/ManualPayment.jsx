import { useEffect, useState } from 'react';
import api from '../api';

// Shows WHERE to send the money and asks for the payer's details:
//   CBE      -> transaction ID, your name, the CBE account number you paid from
//   Telebirr -> transaction ID, your name, the phone number you paid from
// The payment is only confirmed later, when the admin verifies it.
//
// Props:
//   amount       how much to send (ETB)
//   onSubmit     async ({ method, reference, payer_name, payer_account, payer_phone })
//   methods      optional: where to pay. If omitted, the admin's accounts are loaded.
//   receiverLabel optional text like "the owner"
export default function ManualPayment({ amount, onSubmit, methods: given, receiverLabel = '', submitLabel = 'I have paid — submit details' }) {
  const [loaded, setLoaded] = useState(null);
  const [picked, setPicked] = useState('');
  const [f, setF] = useState({ reference: '', payer_name: '', payer_account: '', payer_phone: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  // Where to pay: given by the parent (the owner's account) or loaded (the admin's accounts).
  useEffect(() => {
    if (given) return undefined;
    let alive = true;
    api.get('/payments/instructions')
      .then(r => { if (alive) setLoaded(r.data); })
      .catch(() => { if (alive) setErr('Could not load payment details. Please refresh.'); });
    return () => { alive = false; };
  }, [given]);

  const info = given ? { methods: given, support_phone: '' } : loaded;

  if (!info) return <p className="muted">{err || 'Loading payment details…'}</p>;
  if (info.methods.length === 0) {
    return <div className="error">Payment details are not available yet. Please contact the admin{info.support_phone ? ` (${info.support_phone})` : ''}.</div>;
  }

  const chosen = info.methods.find(m => m.id === picked) || info.methods[0];
  const method = chosen.id;
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    if (f.reference.replace(/\s/g, '').length < 6) return setErr('Enter the transaction ID from your receipt.');
    if (f.payer_name.trim().length < 2) return setErr('Enter your full name.');
    if (method === 'cbe' && !/^\d{8,20}$/.test(f.payer_account.replace(/[\s-]/g, ''))) return setErr('Enter the CBE account number you paid from (digits only).');
    if (method === 'telebirr' && !/^\+?\d{9,15}$/.test(f.payer_phone.replace(/[\s()-]/g, ''))) return setErr('Enter the phone number you paid from.');
    setBusy(true);
    try {
      await onSubmit({
        method,
        reference: f.reference.trim(),
        payer_name: f.payer_name.trim(),
        payer_account: method === 'cbe' ? f.payer_account.trim() : '',
        payer_phone: method === 'telebirr' ? f.payer_phone.trim() : ''
      });
    } catch (e2) {
      setErr(e2.response?.data?.error || 'Could not submit. Please try again.');
    } finally { setBusy(false); }
  };

  return (
    <form onSubmit={submit}>
      <div className="pay-methods">
        {info.methods.map(m => (
          <label key={m.id} className={`pay-option ${method === m.id ? 'active' : ''}`}>
            <input type="radio" name="pm" checked={method === m.id} onChange={() => setPicked(m.id)} />
            {m.label}
          </label>
        ))}
      </div>

      <div className="bank-info">
        <p><b>Step 1.</b> Send exactly <b>ETB {Number(amount).toLocaleString()}</b> to {receiverLabel || 'this account'}:</p>
        <p><b>{chosen.label}</b></p>
        <p>{chosen.id === 'telebirr' ? 'Telebirr phone' : 'Account number'}: <b>{chosen.account_number}</b></p>
        {chosen.account_name && <p>Name: <b>{chosen.account_name}</b></p>}
        <p style={{ marginTop: 10 }}><b>Step 2.</b> Fill in the details of YOUR payment (from your receipt or SMS):</p>
      </div>

      <label>Transaction ID *</label>
      <input value={f.reference} onChange={set('reference')} placeholder={method === 'cbe' ? 'e.g. FT26123ABCDE' : 'e.g. CKH7Y0ABCD'} autoComplete="off" />

      <label>Your full name *</label>
      <input value={f.payer_name} onChange={set('payer_name')} placeholder="Name on your account" />

      {method === 'cbe' ? (
        <>
          <label>CBE account number you paid from *</label>
          <input value={f.payer_account} onChange={set('payer_account')} placeholder="1000…" inputMode="numeric" />
        </>
      ) : (
        <>
          <label>Phone number you paid from *</label>
          <input value={f.payer_phone} onChange={set('payer_phone')} placeholder="09xxxxxxxx" inputMode="tel" />
        </>
      )}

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
