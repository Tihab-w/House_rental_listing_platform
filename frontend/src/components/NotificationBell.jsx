import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/useAuth';

export default function NotificationBell() {
  const { notifications, unreadCount, markRead, markAllRead } = useAuth();
  const [open, setOpen] = useState(false);
  const [fresh, setFresh] = useState([]); // ids that were new when the list was opened (kept highlighted until it closes)
  const nav = useNavigate();

  const toggle = () => {
    if (open) { setOpen(false); setFresh([]); return; }
    // Opening the list = the notifications were SEEN: remember which were new, mark them read.
    const newOnes = notifications.filter(n => !n.is_read).map(n => n.id);
    setFresh(newOnes);
    setOpen(true);
    if (newOnes.length) markAllRead();
  };

  const close = () => { setOpen(false); setFresh([]); };

  const openItem = (n) => {
    if (!n.is_read) markRead(n.id);
    close();
    if (n.link) nav(n.link);
  };

  return (
    <div className="bell-wrap">
      <button className="bell" onClick={toggle} aria-label="Notifications">
        🔔{unreadCount > 0 && <span className="badge">{unreadCount}</span>}
      </button>
      {open && (
        <div className="notif-dropdown" onMouseLeave={close}>
          <div className="notif-head">
            <b>Notifications</b>
            <button onClick={close} className="link">Close</button>
          </div>
          {notifications.length === 0 && <p className="muted">No notifications</p>}
          {notifications.slice(0, 15).map(n => (
            <div
              key={n.id}
              className={`notif-item ${fresh.includes(n.id) ? 'unread' : ''}`}
              onClick={() => openItem(n)}
            >
              <div className="notif-title">{n.title}</div>
              <div className="notif-body">{n.body}</div>
              <div className="notif-time">{new Date(n.created_at).toLocaleString()}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
