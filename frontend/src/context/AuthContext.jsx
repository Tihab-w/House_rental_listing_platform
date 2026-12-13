import { useEffect, useState } from 'react';
import api from '../api';
import { connectSocket, disconnectSocket } from '../socket';
import { AuthCtx } from './AuthCtx';

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [notifications, setNotifications] = useState([]);
  const [socketReady, setSocketReady] = useState(0);

  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!token) { setLoading(false); return; }
    let cancelled = false;
    api.get('/auth/me')
      .then(r => { if (!cancelled) setUser(r.data); })
      .catch(() => localStorage.removeItem('token'))
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!user) { disconnectSocket(); setNotifications([]); return; }
    const s = connectSocket();
    if (!s) return;
    const onNotif = (n) => setNotifications(prev => [n, ...prev]);
    // The thing a notification was about (e.g. a payment) has been handled by someone:
    // mark every notification about it as read.
    const onRead = ({ ref_type, ref_id }) =>
      setNotifications(prev => prev.map(n =>
        (n.ref_type === ref_type && n.ref_id === ref_id) ? { ...n, is_read: 1 } : n));
    s.on('notification', onNotif);
    s.on('notification:read', onRead);
    api.get('/notifications').then(r => setNotifications(r.data)).catch(() => {});
    const t = setTimeout(() => setSocketReady(v => v + 1), 0);
    return () => { clearTimeout(t); s.off('notification', onNotif); s.off('notification:read', onRead); };
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const login = async (identifier, password) => {
    const r = await api.post('/auth/login', { identifier, password });
    localStorage.setItem('token', r.data.token);
    setUser(r.data.user);
    return r.data.user;
  };

  const register = async (payload) => {
    const r = await api.post('/auth/register', payload);
    localStorage.setItem('token', r.data.token);
    setUser(r.data.user);
    return r.data.user;
  };

  const logout = () => {
    localStorage.removeItem('token');
    disconnectSocket();
    setUser(null);
    setNotifications([]);
  };

  // After the profile changed: show the new name/photo everywhere (and keep the new token).
  const updateSession = (nextUser, token) => {
    if (token) localStorage.setItem('token', token);
    setUser(prev => ({ ...prev, ...nextUser }));
  };

  // A notification that was seen/clicked is read for good.
  const markRead = async (id) => {
    setNotifications(prev => prev.map(n => (n.id === id ? { ...n, is_read: 1 } : n)));
    try { await api.patch(`/notifications/${id}/read`); } catch { /* ignore */ }
  };

  const markAllRead = async () => {
    setNotifications(prev => prev.map(n => ({ ...n, is_read: 1 })));
    try { await api.patch('/notifications/read-all'); } catch { /* ignore */ }
  };

  const unreadCount = notifications.filter(n => !n.is_read).length;

  return (
    <AuthCtx.Provider
      value={{
        user, loading, login, register, logout, updateSession,
        notifications, markRead, markAllRead, unreadCount, socketReady
      }}
    >
      {children}
    </AuthCtx.Provider>
  );
}
