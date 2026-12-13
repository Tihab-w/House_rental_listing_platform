import { useEffect, useState } from 'react';
import api from '../api';
import { useAuth } from '../context/useAuth';
import OwnerPayoutForm, { emptyPayout, checkPayout } from '../components/OwnerPayoutForm';
import { shrinkImage } from '../utils/image';

const ROLE_LABEL = { customer: 'Customer', owner: 'House owner', admin: 'Admin' };

// A readable reason for any failed request.
const why = (err, fallback) =>
  err.response?.data?.error
  || (err.response ? `${fallback} (error ${err.response.status})` : 'No connection to the server. Check your internet and try again.');

// Show the new details in the top bar. Works even if the session helper is missing.
function applySession(updateSession, user, token) {
  if (typeof updateSession === 'function') updateSession(user, token);
  else if (token) { localStorage.setItem('token', token); window.location.reload(); }
}

function Msg({ m }) {
  if (!m.text) return null;
  return <div className={m.type === 'error' ? 'error' : 'muted'} style={{ marginTop: 10 }}>{m.text}</div>;
}

export default function Profile() {
  const { user, updateSession } = useAuth();
  const [form, setForm] = useState({ username: '', email: '', phone: '', avatar: '' });
  const [loaded, setLoaded] = useState(false);
  const [info, setInfo] = useState({ type: '', text: '' });
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);

  const [pw, setPw] = useState({ current_password: '', new_password: '', confirm: '' });
  const [pwMsg, setPwMsg] = useState({ type: '', text: '' });
  const [pwBusy, setPwBusy] = useState(false);

  const [payout, setPayout] = useState(emptyPayout);
  const [payoutMsg, setPayoutMsg] = useState({ type: '', text: '' });
  const [payoutBusy, setPayoutBusy] = useState(false);

  useEffect(() => {
    api.get('/profile').then(r => {
      setForm({ username: r.data.username || '', email: r.data.email || '', phone: r.data.phone || '', avatar: r.data.avatar || '' });
      setLoaded(true);
    }).catch(() => setInfo({ type: 'error', text: 'Could not load your profile.' }));
  }, []);

  useEffect(() => {
    if (user?.role !== 'owner') return;
    api.get('/owner/payout').then(r => setPayout({ ...emptyPayout, ...r.data })).catch(() => {});
  }, [user?.role]);

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const save = async (e) => {
    e.preventDefault();
    setInfo({ type: '', text: '' });
    setSaving(true);
    try {
      const r = await api.put('/profile', form);
      setForm(f => ({ ...f, username: r.data.user.username, email: r.data.user.email, phone: r.data.user.phone || '' }));
      setInfo({ type: 'ok', text: '✅ Profile saved.' });
      applySession(updateSession, r.data.user, r.data.token);
    } catch (err) {
      setInfo({ type: 'error', text: why(err, 'Could not save your profile.') });
    } finally { setSaving(false); }
  };

  const onPhoto = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) return setInfo({ type: 'error', text: 'Please choose a photo (JPG, PNG or WEBP).' });
    setUploading(true);
    setInfo({ type: '', text: '' });
    try {
      const small = await shrinkImage(file, { maxSide: 700, quality: 0.85 }); // phone photos are big; make it small first
      const fd = new FormData();
      fd.append('avatar', small);
      const r = await api.post('/profile/avatar', fd);
      setForm(f => ({ ...f, avatar: r.data.avatar }));
      if (typeof updateSession === 'function') updateSession({ avatar: r.data.avatar });
      setInfo({ type: 'ok', text: '✅ Photo updated.' });
    } catch (err) {
      setInfo({ type: 'error', text: why(err, 'Could not upload the photo.') });
    } finally { setUploading(false); }
  };

  const removePhoto = async () => {
    setSaving(true);
    try {
      const r = await api.put('/profile', { ...form, avatar: '' });
      setForm(f => ({ ...f, avatar: '' }));
      applySession(updateSession, r.data.user, r.data.token);
    } catch (err) {
      setInfo({ type: 'error', text: why(err, 'Could not remove the photo.') });
    } finally { setSaving(false); }
  };

  const changePassword = async (e) => {
    e.preventDefault();
    setPwMsg({ type: '', text: '' });
    if (pw.new_password.length < 8) return setPwMsg({ type: 'error', text: 'New password must be at least 8 characters.' });
    if (pw.new_password !== pw.confirm) return setPwMsg({ type: 'error', text: 'The two new passwords are not the same.' });
    setPwBusy(true);
    try {
      await api.put('/profile/password', { current_password: pw.current_password, new_password: pw.new_password });
      setPw({ current_password: '', new_password: '', confirm: '' });
      setPwMsg({ type: 'ok', text: '✅ Password changed.' });
    } catch (err) {
      setPwMsg({ type: 'error', text: why(err, 'Could not change the password.') });
    } finally { setPwBusy(false); }
  };

  const savePayout = async () => {
    const problem = checkPayout(payout);
    if (problem) return setPayoutMsg({ type: 'error', text: problem });
    setPayoutBusy(true);
    try {
      const r = await api.put('/owner/payout', payout);
      setPayout({ ...emptyPayout, ...r.data });
      setPayoutMsg({ type: 'ok', text: '✅ Payment details saved.' });
    } catch (err) {
      setPayoutMsg({ type: 'error', text: why(err, 'Could not save.') });
    } finally { setPayoutBusy(false); }
  };

  if (!loaded) return <p style={{ padding: 40 }}>{info.text || 'Loading…'}</p>;

  return (
    <div className="container section" style={{ maxWidth: 720 }}>
      <h1>My profile</h1>
      <p className="muted">{ROLE_LABEL[user?.role] || ''}</p>

      <form className="panel" onSubmit={save} style={{ marginTop: 16 }}>
        <h3>Personal details</h3>

        <div style={{ display: 'flex', alignItems: 'center', gap: 16, margin: '8px 0 16px' }}>
          {form.avatar
            ? <img src={form.avatar} alt="" style={{ width: 84, height: 84, borderRadius: '50%', objectFit: 'cover' }} />
            : <div style={{ width: 84, height: 84, borderRadius: '50%', background: '#e5e8ee', display: 'grid', placeItems: 'center', fontSize: 34 }}>👤</div>}
          <div>
            <label className="btn-ghost" style={{ cursor: 'pointer', display: 'inline-block' }}>
              {uploading ? 'Uploading…' : 'Upload photo'}
              <input type="file" accept="image/jpeg,image/png,image/webp" onChange={onPhoto} disabled={uploading} style={{ display: 'none' }} />
            </label>
            {form.avatar && <button type="button" className="btn-ghost" style={{ marginLeft: 8 }} onClick={removePhoto}>Remove</button>}
            <p className="muted small" style={{ marginTop: 6 }}>JPG, PNG or WEBP. Large photos are made smaller automatically.</p>
          </div>
        </div>

        <label>Name</label>
        <input value={form.username} onChange={set('username')} maxLength={30} />
        <label>Email</label>
        <input type="email" value={form.email} onChange={set('email')} />
        <label>Phone number</label>
        <input value={form.phone} onChange={set('phone')} placeholder="+251 9…" inputMode="tel" />

        <Msg m={info} />
        <button className="btn-primary" style={{ marginTop: 14 }} disabled={saving}>{saving ? 'Saving…' : 'Save changes'}</button>
      </form>

      {user?.role === 'owner' && (
        <div className="panel" style={{ marginTop: 20 }}>
          <h3>💳 Where customers pay you the rent</h3>
          <OwnerPayoutForm value={payout} onChange={setPayout} />
          <Msg m={payoutMsg} />
          <button className="btn-primary" style={{ marginTop: 14 }} onClick={savePayout} disabled={payoutBusy}>
            {payoutBusy ? 'Saving…' : 'Save payment details'}
          </button>
        </div>
      )}

      <form className="panel" onSubmit={changePassword} style={{ marginTop: 20 }}>
        <h3>Change password</h3>
        <label>Current password</label>
        <input type="password" value={pw.current_password} onChange={e => setPw({ ...pw, current_password: e.target.value })} autoComplete="current-password" />
        <label>New password (at least 8 characters)</label>
        <input type="password" value={pw.new_password} onChange={e => setPw({ ...pw, new_password: e.target.value })} autoComplete="new-password" />
        <label>Repeat the new password</label>
        <input type="password" value={pw.confirm} onChange={e => setPw({ ...pw, confirm: e.target.value })} autoComplete="new-password" />
        <Msg m={pwMsg} />
        <button className="btn-primary" style={{ marginTop: 14 }} disabled={pwBusy}>{pwBusy ? 'Saving…' : 'Change password'}</button>
      </form>
    </div>
  );
}
