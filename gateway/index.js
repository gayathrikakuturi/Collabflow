require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const express = require('express'), cors = require('cors'), bcrypt = require('bcrypt'), jwt = require('jsonwebtoken');
const { createProxyMiddleware } = require('http-proxy-middleware');
const { Pool } = require('pg');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const SECRET = process.env.JWT_SECRET;
const PORT = process.env.GATEWAY_PORT || 4000;
const BOARD = process.env.BOARD_URL || 'http://localhost:4001';
const REALTIME = process.env.REALTIME_URL || 'http://localhost:4002';

const app = express();
app.use(cors());

const token = u => jwt.sign({ sub: u.id, name: u.name }, SECRET, { expiresIn: '8h' });
const pub = u => ({ id: u.id, name: u.name, email: u.email });

// ---- Auth (handled here; body is parsed only on these routes so proxied bodies stay intact)
app.post('/api/auth/register', express.json(), async (req, res) => {
  const { name, email, password } = req.body || {};
  if (!name || !email || !password || password.length < 6)
    return res.status(400).json({ error: 'Name, email and a password of 6+ characters are required' });
  try {
    const hash = await bcrypt.hash(password, 10);
    const { rows } = await pool.query(
      'INSERT INTO users(name,email,password_hash) VALUES($1,$2,$3) RETURNING id,name,email',
      [name.trim(), email.trim().toLowerCase(), hash]);
    res.status(201).json({ token: token(rows[0]), user: pub(rows[0]) });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'That email is already registered' });
    console.error(e); res.status(500).json({ error: 'Could not register' });
  }
});

app.post('/api/auth/login', express.json(), async (req, res) => {
  const { email, password } = req.body || {};
  const { rows } = await pool.query('SELECT * FROM users WHERE email=$1', [String(email || '').toLowerCase()]);
  const u = rows[0];
  if (!u || !(await bcrypt.compare(String(password || ''), u.password_hash)))
    return res.status(401).json({ error: 'Email or password is incorrect' });
  res.json({ token: token(u), user: pub(u) });
});

// ---- JWT verification + x-user-id header injection
function requireAuth(req, res, next) {
  delete req.headers['x-user-id']; // never trust a client-supplied value
  const raw = (req.headers.authorization || '').replace(/^Bearer /, '');
  try {
    req.headers['x-user-id'] = String(jwt.verify(raw, SECRET).sub);
    next();
  } catch { res.status(401).json({ error: 'Sign in again to continue' }); }
}
app.use(['/api/workspaces', '/api/activity'], requireAuth);

// ---- Routing
app.use(createProxyMiddleware({ target: BOARD, changeOrigin: true, pathFilter: '/api/workspaces' }));
app.use(createProxyMiddleware({ target: REALTIME, changeOrigin: true, pathFilter: '/api/activity' }));
const wsProxy = createProxyMiddleware({ target: REALTIME, changeOrigin: true, ws: true, pathFilter: '/ws' });
app.use(wsProxy);

app.use((req, res) => res.status(404).json({ error: 'Not found' }));
const server = app.listen(PORT, () => console.log(`[gateway] :${PORT}`));
server.on('upgrade', wsProxy.upgrade); // the realtime service verifies the JWT on connect
