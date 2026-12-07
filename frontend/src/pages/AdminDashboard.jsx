import { useEffect, useState } from 'react';
import api from '../api';

export default function AdminDashboard() {
  const [tab, setTab] = useState('overview');
  const [stats, setStats] = useState(null);
  const [users, setUsers] = useState([]);
  const [props, setProps] = useState([]);
  const [bookings, setBookings] = useState([]);
  const [fees, setFees] = useState([]);

  const load = async () => {
    try {
      const [s, u, p, b, f] = await Promise.all([
        api.get('/admin/stats'),
        api.get('/admin/users'),
        api.get('/admin/properties'),
        api.get('/admin/bookings'),
        api.get('/admin/fees')
      ]);
      setStats(s.data); setUsers(u.data); setProps(p.data);
      setBookings(b.data); setFees(f.data);
    } catch (e) { console.error(e); }
  };

  useEffect(() => { load(); }, []);

  const verifyFee = async (f) => {
    if (!confirm(`Only verify if you SEE ETB ${f.amount} with reference ${f.transaction_ref} in your bank/Telebirr statement.\n\nVerify now?`)) return;
    try { await api.patch(`/admin/fees/${f.id}/verify`); } catch (e) { alert(e.response?.data?.error || 'Failed'); }
    load();
  };

  const rejectFee = async (f) => {
    const reason = prompt('Why is this payment rejected? (the user will see this)', 'Payment not found in our statement.');
    if (!reason) return;
    try { await api.patch(`/admin/fees/${f.id}/reject`, { reason }); } catch (e) { alert(e.response?.data?.error || 'Failed'); }
    load();
  };

  const setListing = async (p, status) => {
    await api.patch(`/admin/properties/${p.id}/status`, { status });
    load();
  };

  const downloadBackup = async () => {
    const r = await api.get('/admin/backup', { responseType: 'blob' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(r.data);
    a.download = `rental-backup-${new Date().toISOString().slice(0, 10)}.db`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  if (!stats) return <div className="container section">Loading…</div>;

  return (
    <div className="container section">
      <div className="row-between">
        <h1>Admin Dashboard</h1>
        <button className="btn-ghost" onClick={downloadBackup}>⬇ Download database backup</button>
      </div>

      <div className="kpi-grid">
        <div className="kpi"><div className="kpi-label">Total Users</div><div className="kpi-value">{stats.totalUsers}</div></div>
        <div className="kpi"><div className="kpi-label">Owners</div><div className="kpi-value">{stats.totalOwners}</div></div>
        <div className="kpi"><div className="kpi-label">Customers</div><div className="kpi-value">{stats.totalCustomers}</div></div>
        <div className="kpi"><div className="kpi-label">Properties</div><div className="kpi-value">{stats.totalProps}</div></div>
      </div>

      <div className="kpi-grid">
        <div className="kpi"><div className="kpi-label">Total Revenue (ETB)</div><div className="kpi-value">ETB {stats.totalRevenue.toLocaleString(undefined, { maximumFractionDigits: 0 })}</div></div>
        <div className="kpi"><div className="kpi-label">Owner Fees</div><div className="kpi-value">ETB {stats.ownerFees.toLocaleString(undefined, { maximumFractionDigits: 0 })}</div></div>
        <div className="kpi"><div className="kpi-label">Customer Fees</div><div className="kpi-value">ETB {stats.customerFees.toLocaleString(undefined, { maximumFractionDigits: 0 })}</div></div>
        <div className="kpi"><div className="kpi-label">Pending</div><div className="kpi-value">{stats.pendingFees}</div></div>
      </div>

      <div style={{ display: 'flex', gap: 8, margin: '24px 0', flexWrap: 'wrap' }}>
        <button className={`btn-${tab === 'overview' ? 'primary' : 'ghost'}`} onClick={() => setTab('overview')}>Overview</button>
        <button className={`btn-${tab === 'users' ? 'primary' : 'ghost'}`} onClick={() => setTab('users')}>Users ({users.length})</button>
        <button className={`btn-${tab === 'props' ? 'primary' : 'ghost'}`} onClick={() => setTab('props')}>Properties ({props.length})</button>
        <button className={`btn-${tab === 'bookings' ? 'primary' : 'ghost'}`} onClick={() => setTab('bookings')}>Bookings ({bookings.length})</button>
        <button className={`btn-${tab === 'fees' ? 'primary' : 'ghost'}`} onClick={() => setTab('fees')}>Service Fees ({fees.length})</button>
      </div>

      {tab === 'overview' && (
        <div className="dash-grid">
          <div className="panel">
            <h3>Booking status</h3>
            {stats.bookingStatus.map(s => (
              <div key={s.status} className="mini-row">
                <span className={`status ${s.status}`}>{s.status}</span>
                <b style={{ float: 'right' }}>{s.c}</b>
              </div>
            ))}
          </div>
          <div className="panel">
            <h3>Monthly revenue (ETB)</h3>
            {stats.monthlyRevenue.length === 0 && <p className="muted">No revenue yet.</p>}
            {stats.monthlyRevenue.map(m => (
              <div key={m.month} className="mini-row">
                <span>{m.month}</span>
                <b style={{ float: 'right' }}>ETB {m.amount.toLocaleString()}</b>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'users' && (
        <div className="panel">
          <h3>All Users</h3>
          {users.map(u => (
            <div key={u.id} className="mini-row">
              <b>{u.username}</b> — {u.email} • <span className="status completed">{u.role}</span>
            </div>
          ))}
        </div>
      )}

      {tab === 'props' && (
        <div className="panel">
          <h3>All Properties</h3>
          {props.map(p => (
            <div key={p.id} className="mini-row">
              <b>{p.title}</b> — {p.city} • ETB {p.price_per_night?.toLocaleString()}/month • by {p.owner_name} ({p.owner_email}) • <span className={`status ${p.status === 'available' ? 'confirmed' : 'pending'}`}>{p.status}</span>
              <div style={{ marginTop: 6 }}>
                <a className="btn-ghost" href={`/property/${p.id}`} target="_blank" rel="noreferrer">View</a>{' '}
                {p.status === 'rejected'
                  ? <button className="btn-ghost" onClick={() => setListing(p, 'available')}>Show again</button>
                  : <button className="btn-ghost" onClick={() => setListing(p, 'rejected')}>Hide</button>}
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'bookings' && (
        <div className="panel">
          <h3>All Bookings</h3>
          {bookings.map(b => (
            <div key={b.id} className="mini-row">
              <b>#{b.id} {b.property_title}</b> — {b.customer_name} → {b.owner_name}
              <div className="muted">{b.check_in} → {b.check_out} • ETB {b.total_price?.toLocaleString()} • <span className={`status ${b.status}`}>{b.status}</span></div>
            </div>
          ))}
        </div>
      )}

      {tab === 'fees' && (
        <div className="panel">
          <h3>Service Fees — pending first</h3>
          <p className="muted">Check your CBE / Telebirr statement. Verify only when the amount AND reference match.</p>
          {fees.map(f => (
            <div key={f.id} className="mini-row">
              <b>{f.username}</b> ({f.role}) — <b>ETB {f.amount.toLocaleString()}</b> • {f.method} • <span className={`status ${f.status}`}>{f.status}</span>
              <div>Reference: <code>{f.transaction_ref}</code>{f.payer_phone ? ` • paid from ${f.payer_phone}` : ''}</div>
              <div className="muted">
                {f.role === 'owner' ? `Listing: ${f.property_title || '-'}` : `Booking #${f.booking_id}: ${f.booking_title || ''} ${f.check_in || ''} → ${f.check_out || ''}`}
                {' • '}{new Date(f.created_at).toLocaleString()}
              </div>
              {f.reject_reason && <div className="muted">Rejected: {f.reject_reason}</div>}
              {f.status === 'pending' && (
                <div style={{ marginTop: 6, display: 'flex', gap: 8 }}>
                  <button className="btn-primary" onClick={() => verifyFee(f)}>Verify</button>
                  <button className="btn-ghost" onClick={() => rejectFee(f)}>Reject</button>
                </div>
              )}
            </div>
          ))}
          {fees.length === 0 && <p className="muted">No payments yet.</p>}
        </div>
      )}
    </div>
  );
}