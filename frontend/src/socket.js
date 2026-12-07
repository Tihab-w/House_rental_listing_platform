import { io } from 'socket.io-client';

let socket = null;

export function connectSocket() {
  const token = localStorage.getItem('token');
  if (!token) return null;
  if (socket) socket.disconnect();
  const url = import.meta.env.VITE_SOCKET_URL; // empty = same address as the website
  socket = url ? io(url, { auth: { token } }) : io({ auth: { token } });
  return socket;
}

export function getSocket() { return socket; }
export function disconnectSocket() { if (socket) { socket.disconnect(); socket = null; } }
