import axios from 'axios';
const api = axios.create({ baseURL: '/api' });
api.interceptors.request.use(c => {
  const t = localStorage.getItem('token');
  if (t) c.headers.Authorization = `Bearer ${t}`;
  return c;
});
export const errText = e => e.response?.data?.error || 'Something went wrong. Try again.';
export default api;
