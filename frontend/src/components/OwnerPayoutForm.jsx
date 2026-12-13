// Where customers pay the RENT to this owner. Controlled form: the parent keeps the values.
export const emptyPayout = { pay_account_name: '', pay_account_number: '', pay_phone: '' };

// Returns an error text, or '' when everything is fine.
export function checkPayout(v) {
  if (!/^[\p{L}\p{M}\s.'-]{2,80}$/u.test((v.pay_account_name || '').trim())) return 'Payment details: enter the account holder name.';
  if (!/^\d{8,20}$/.test((v.pay_account_number || '').replace(/[\s-]/g, ''))) return 'Payment details: CBE account number must be 8–20 digits.';
  if (!/^\+?\d{9,15}$/.test((v.pay_phone || '').replace(/[\s()-]/g, ''))) return 'Payment details: enter a valid Telebirr phone number.';
  return '';
}

export default function OwnerPayoutForm({ value, onChange }) {
  const set = (k) => (e) => onChange({ ...value, [k]: e.target.value });
  return (
    <div>
      <p className="muted small" style={{ marginBottom: 10 }}>
        Customers pay you the rent here, after they have paid the service fee. Use an account that belongs to you.
      </p>
      <div className="two">
        <div>
          <label>Account holder name *</label>
          <input value={value.pay_account_name} onChange={set('pay_account_name')} placeholder="Name on the account" />
        </div>
        <div>
          <label>CBE account number *</label>
          <input value={value.pay_account_number} onChange={set('pay_account_number')} placeholder="1000…" inputMode="numeric" />
        </div>
      </div>
      <label>Phone number (Telebirr) *</label>
      <input value={value.pay_phone} onChange={set('pay_phone')} placeholder="+251 9…" inputMode="tel" />
    </div>
  );
}
