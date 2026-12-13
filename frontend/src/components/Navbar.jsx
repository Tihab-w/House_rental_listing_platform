import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import NotificationBell from './NotificationBell';

export default function Navbar() {
  const { user, logout } = useAuth();
  const nav = useNavigate();

  return (
    <>
      {/* Top utility bar */}
      <div className="top-bar">
        <div className="container">
          <div className="info">
            <span>🏠 House rentals in Ethiopia</span>
            <span>💳 Pay with CBE or Telebirr</span>
          </div>
          <div className="info">
            {!user && <Link to="/login">Sign In / Register</Link>}
            {user && (
              <Link to="/profile" title="My profile">
                {user.avatar
                  ? <img src={user.avatar} alt="" style={{ width: 20, height: 20, borderRadius: '50%', objectFit: 'cover', verticalAlign: 'middle', marginRight: 6 }} />
                  : '👤 '}
                {user.username}
              </Link>
            )}
          </div>
        </div>
      </div>

      {/* Main navbar */}
      <nav className="navbar">
        <div className="container">
          <Link to="/" className="brand">
            🏠 Rent<span>Ease</span>
          </Link>

          <div className="nav-links">
            <Link to="/">Home</Link>
            {user?.role === 'customer' && <Link to="/bookings">My Bookings</Link>}
            {user?.role === 'owner' && <Link to="/owner">Dashboard</Link>}
            {user?.role === 'owner' && <Link to="/owner/properties">My Listings</Link>}
            {user?.role === 'owner' && <Link to="/owner/bookings">Bookings</Link>}
            {user?.role === 'owner' && <Link to="/owner/analytics">Analytics</Link>}
            {user?.role === 'admin' && <Link to="/admin">Admin</Link>}
            {user && <Link to="/chat">Chat</Link>}
            {user && <Link to="/profile">Profile</Link>}
          </div>

          <div className="nav-links">
            {user ? (
              <>
                <NotificationBell />
                <button className="btn-ghost" onClick={() => { logout(); nav('/'); }}>
                  Logout
                </button>
              </>
            ) : (
              <>
                <Link to="/login" className="btn-ghost">Sign In</Link>
                <Link to="/register" className="btn-primary">Sign Up</Link>
              </>
            )}
          </div>
        </div>
      </nav>
    </>
  );
}
