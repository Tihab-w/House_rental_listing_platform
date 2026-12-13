// Shared notification helpers.
//
// A notification can point at the thing it is about (ref_type + ref_id), for example
// the payment that needs checking. When that payment is handled, EVERY notification
// about it is marked as read, so nobody keeps seeing "needs verification" for
// something that was already verified.
const db = require('./db');

function notify(io, userId, { type, title, body, link, ref_type, ref_id }) {
  const info = db.prepare(
    'INSERT INTO notifications (user_id,type,title,body,link,ref_type,ref_id) VALUES (?,?,?,?,?,?,?)'
  ).run(userId, type, title, body || '', link || '', ref_type || null, ref_id || null);
  const n = db.prepare('SELECT * FROM notifications WHERE id=?').get(info.lastInsertRowid);
  io.to(`user_${userId}`).emit('notification', n);
}

function notifyAdmins(io, payload) {
  db.prepare("SELECT id FROM users WHERE role='admin'").all()
    .forEach(a => notify(io, a.id, { ...payload, link: payload.link || '/admin?tab=fees' }));
}

// The thing was handled -> mark all notifications about it as read and tell open browsers.
function markHandled(io, refType, refId) {
  const users = db.prepare(
    'SELECT DISTINCT user_id FROM notifications WHERE ref_type=? AND ref_id=? AND is_read=0'
  ).all(refType, refId);
  db.prepare('UPDATE notifications SET is_read=1 WHERE ref_type=? AND ref_id=?').run(refType, refId);
  users.forEach(u => io.to(`user_${u.user_id}`).emit('notification:read', { ref_type: refType, ref_id: refId }));
}

module.exports = { notify, notifyAdmins, markHandled };
