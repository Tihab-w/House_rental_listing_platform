import axios from 'axios';

// Same address as the website (works online). In development, Vite forwards
// /api, /uploads and /socket.io to the backend (see vite.config.js proxy).
const api = axios.create({ baseURL: import.meta.env.VITE_API_URL || '/api' });

api.interceptors.request.use((cfg) => {
  const token = localStorage.getItem('token');
  if (token) cfg.headers.Authorization = `Bearer ${token}`;
  return cfg;
});

export default api;
