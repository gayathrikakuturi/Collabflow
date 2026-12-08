require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const http = require('http'), express = require('express'), jwt = require('jsonwebtoken');
const { WebSocketServer } = require('ws'), { Pool } = require('pg');
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const PORT = process.env.REALTIME_PORT || 4002;

const app = express();
app.use(express.json());
const rooms = new Map(); // workspaceId -> Set<WebSocket>

const isMember = async (ws, user) =>
  (await pool.query('SELECT 1 FROM workspace_members WHERE workspace_id=$1 AND user_id=$2', [ws, user])).rowCount > 0;

function broadcast(workspaceId, msg) {
  const data = JSON.stringify(msg);
  for (const s of rooms.get(String(workspaceId)) || []) if (s.readyState === 1) s.send(data);
}

// Internal webhook from the board service: persist audit log, then push to teammates
app.post('/internal/events', async (req, res) => {
  if (req.headers['x-internal-key'] !== process.env.INTERNAL_KEY) return res.status(403).end();
  const { workspaceId, actorId, action, entityId, message, type, task } = req.body;
  try {
    const { rows } = await pool.query(
      `INSERT INTO activity_logs(workspace_id,actor_id,action,entity_id,message) VALUES($1,$2,$3,$4,$5) RETURNING *`,
      [workspaceId, actorId, action, entityId, message]);
    const actor = (await pool.query('SELECT name FROM users WHERE id=$1', [actorId])).rows[0];
    broadcast(workspaceId, { type, task, taskId: entityId, activity: { ...rows[0], actor_name: actor?.name } });
    res.status(202).end();
  } catch (e) { console.error(e); res.status(500).end(); }
});

// Audit history (identity injected by the gateway)
app.get('/api/activity/:workspaceId', async (req, res) => {
  const uid = Number(req.headers['x-user-id']);
  if (!uid || !(await isMember(req.params.workspaceId, uid)))
    return res.status(403).json({ error: 'You are not a member of this workspace' });
  const { rows } = await pool.query(
    `SELECT a.*, u.name AS actor_name FROM activity_logs a LEFT JOIN users u ON u.id=a.actor_id
     WHERE a.workspace_id=$1 ORDER BY a.id DESC LIMIT 50`, [req.params.workspaceId]);
  res.json(rows);
});

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', async (req, socket, head) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/ws') throw new Error('bad path');
    const user = jwt.verify(url.searchParams.get('token'), process.env.JWT_SECRET).sub;
    const wsId = url.searchParams.get('workspaceId');
    if (!(await isMember(wsId, user))) throw new Error('not a member');
    wss.handleUpgrade(req, socket, head, client => {
      if (!rooms.has(wsId)) rooms.set(wsId, new Set());
      rooms.get(wsId).add(client);
      client.isAlive = true;
      client.on('pong', () => (client.isAlive = true));
      client.on('close', () => { rooms.get(wsId)?.delete(client); if (!rooms.get(wsId)?.size) rooms.delete(wsId); });
      client.send(JSON.stringify({ type: 'ready' }));
    });
  } catch { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); }
});

setInterval(() => wss.clients.forEach(c => { if (!c.isAlive) return c.terminate(); c.isAlive = false; c.ping(); }), 30000);
server.listen(PORT, () => console.log(`[realtime-service] :${PORT}`));
