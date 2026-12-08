require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const express = require('express'), { Pool } = require('pg');
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const PORT = process.env.BOARD_PORT || 4001;
const REALTIME = process.env.REALTIME_URL || 'http://localhost:4002';
const STATUSES = ['TODO', 'IN_PROGRESS', 'DONE'];

const app = express();
app.use(express.json());
const h = fn => (req, res, next) => fn(req, res, next).catch(next);

// Inter-service webhook: tell the realtime service what happened (fire-and-forget)
const emit = (workspaceId, event) =>
  fetch(`${REALTIME}/internal/events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-internal-key': process.env.INTERNAL_KEY },
    body: JSON.stringify({ workspaceId: Number(workspaceId), ...event })
  }).catch(e => console.error('[board] event delivery failed:', e.message));

// Identity comes from the gateway's injected header
app.use('/api/workspaces', (req, res, next) => {
  req.userId = Number(req.headers['x-user-id']);
  req.userId ? next() : res.status(401).json({ error: 'Missing identity' });
});

const member = h(async (req, res, next) => {
  const { rows } = await pool.query(
    'SELECT role FROM workspace_members WHERE workspace_id=$1 AND user_id=$2', [req.params.id, req.userId]);
  if (!rows[0]) return res.status(403).json({ error: 'You are not a member of this workspace' });
  req.role = rows[0].role; next();
});

const R = '/api/workspaces';

app.get(R, h(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT w.id, w.name, m.role FROM workspaces w
     JOIN workspace_members m ON m.workspace_id = w.id WHERE m.user_id=$1 ORDER BY w.id`, [req.userId]);
  res.json(rows);
}));

app.post(R, h(async (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Workspace name is required' });
  const c = await pool.connect();
  try { // ACID: workspace + owner membership succeed or fail together
    await c.query('BEGIN');
    const { rows } = await c.query('INSERT INTO workspaces(name, owner_id) VALUES($1,$2) RETURNING id,name', [name, req.userId]);
    await c.query("INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'OWNER')", [rows[0].id, req.userId]);
    await c.query('COMMIT');
    res.status(201).json({ ...rows[0], role: 'OWNER' });
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}));

app.get(`${R}/:id/members`, member, h(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT u.id, u.name, u.email, m.role FROM workspace_members m JOIN users u ON u.id=m.user_id
     WHERE m.workspace_id=$1 ORDER BY u.name`, [req.params.id]);
  res.json(rows);
}));

app.post(`${R}/:id/members`, member, h(async (req, res) => {
  if (req.role !== 'OWNER') return res.status(403).json({ error: 'Only the owner can invite people' });
  const { rows } = await pool.query('SELECT id,name FROM users WHERE email=$1', [String(req.body.email || '').toLowerCase()]);
  if (!rows[0]) return res.status(404).json({ error: 'No account uses that email yet' });
  const r = await pool.query(
    'INSERT INTO workspace_members(workspace_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [req.params.id, rows[0].id]);
  if (!r.rowCount) return res.status(409).json({ error: `${rows[0].name} is already a member` });
  emit(req.params.id, { type: 'member.added', action: 'MEMBER_ADDED', actorId: req.userId,
    entityId: rows[0].id, message: `added ${rows[0].name} to the workspace` });
  res.status(201).json({ id: rows[0].id, name: rows[0].name });
}));

app.get(`${R}/:id/tasks`, member, h(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM tasks WHERE workspace_id=$1 ORDER BY id', [req.params.id]);
  res.json(rows);
}));

app.post(`${R}/:id/tasks`, member, h(async (req, res) => {
  const title = String(req.body.title || '').trim();
  if (!title) return res.status(400).json({ error: 'Task title is required' });
  const { rows } = await pool.query(
    'INSERT INTO tasks(workspace_id,title,description,created_by) VALUES($1,$2,$3,$4) RETURNING *',
    [req.params.id, title, req.body.description || '', req.userId]);
  emit(req.params.id, { type: 'task.created', action: 'TASK_CREATED', actorId: req.userId,
    entityId: rows[0].id, message: `created “${title}”`, task: rows[0] });
  res.status(201).json(rows[0]);
}));

app.patch(`${R}/:id/tasks/:taskId`, member, h(async (req, res) => {
  const { title, description, status } = req.body;
  if (status && !STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status' });
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const old = (await c.query('SELECT * FROM tasks WHERE id=$1 AND workspace_id=$2 FOR UPDATE',
      [req.params.taskId, req.params.id])).rows[0];
    if (!old) { await c.query('ROLLBACK'); return res.status(404).json({ error: 'Task not found' }); }
    const { rows } = await c.query(
      `UPDATE tasks SET title=COALESCE($1,title), description=COALESCE($2,description),
       status=COALESCE($3,status), updated_at=now() WHERE id=$4 RETURNING *`,
      [title || null, description ?? null, status || null, old.id]);
    await c.query('COMMIT');
    const t = rows[0];
    const moved = status && status !== old.status;
    emit(req.params.id, { type: 'task.updated', action: moved ? 'TASK_MOVED' : 'TASK_EDITED',
      actorId: req.userId, entityId: t.id, task: t,
      message: moved ? `moved “${t.title}” from ${old.status} to ${t.status}` : `edited “${t.title}”` });
    res.json(t);
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
}));

app.delete(`${R}/:id/tasks/:taskId`, member, h(async (req, res) => {
  const { rows } = await pool.query('DELETE FROM tasks WHERE id=$1 AND workspace_id=$2 RETURNING id,title',
    [req.params.taskId, req.params.id]);
  if (!rows[0]) return res.status(404).json({ error: 'Task not found' });
  emit(req.params.id, { type: 'task.deleted', action: 'TASK_DELETED', actorId: req.userId,
    entityId: rows[0].id, message: `deleted “${rows[0].title}”` });
  res.status(204).end();
}));

app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'Something went wrong' }); });
app.listen(PORT, () => console.log(`[board-service] :${PORT}`));
