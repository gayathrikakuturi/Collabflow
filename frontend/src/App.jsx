import { useEffect, useState } from 'react';
import api, { errText } from './api';

const COLS = [['TODO', 'To do'], ['IN_PROGRESS', 'In progress'], ['DONE', 'Done']];

function Auth({ onAuth }) {
  const [mode, setMode] = useState('login');
  const [f, setF] = useState({ name: '', email: '', password: '' });
  const [err, setErr] = useState('');
  const submit = async e => {
    e.preventDefault(); setErr('');
    try {
      const { data } = await api.post(`/auth/${mode}`, f);
      localStorage.setItem('token', data.token);
      localStorage.setItem('user', JSON.stringify(data.user));
      onAuth(data.user);
    } catch (e) { setErr(errText(e)); }
  };
  const set = k => e => setF({ ...f, [k]: e.target.value });
  return (
    <main className="auth">
      <h1>CollabFlow</h1>
      <p>One board, every teammate, updated the moment anything moves.</p>
      <form onSubmit={submit}>
        {mode === 'register' && <input placeholder="Your name" value={f.name} onChange={set('name')} required />}
        <input type="email" placeholder="Email" value={f.email} onChange={set('email')} required />
        <input type="password" placeholder="Password (6+ characters)" value={f.password} onChange={set('password')} required />
        {err && <p className="err" role="alert">{err}</p>}
        <button className="primary">{mode === 'login' ? 'Sign in' : 'Create account'}</button>
      </form>
      <button className="link" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
        {mode === 'login' ? 'New here? Create an account' : 'Have an account? Sign in'}
      </button>
    </main>
  );
}

export default function App() {
  const [user, setUser] = useState(() => JSON.parse(localStorage.getItem('user') || 'null'));
  const [spaces, setSpaces] = useState([]);
  const [wsId, setWsId] = useState(null);
  const [tasks, setTasks] = useState([]);
  const [members, setMembers] = useState([]);
  const [log, setLog] = useState([]);
  const [live, setLive] = useState(false);
  const [msg, setMsg] = useState('');
  const [title, setTitle] = useState('');
  const [invite, setInvite] = useState('');
  const [over, setOver] = useState(null);

  const logout = () => { localStorage.clear(); setUser(null); setSpaces([]); setWsId(null); };
  const upsert = t => setTasks(p => (p.some(x => x.id === t.id) ? p.map(x => (x.id === t.id ? t : x)) : [...p, t]));
  const fail = e => { setMsg(errText(e)); if (e.response?.status === 401) logout(); };

  useEffect(() => {
    if (!user) return;
    api.get('/workspaces').then(r => { setSpaces(r.data); setWsId(w => w ?? r.data[0]?.id ?? null); }).catch(fail);
  }, [user]);

  useEffect(() => {
    if (!wsId) return;
    const base = `/workspaces/${wsId}`;
    const loadMembers = () => api.get(`${base}/members`).then(r => setMembers(r.data));
    setTasks([]); setLog([]);
    Promise.all([api.get(`${base}/tasks`), api.get(`/activity/${wsId}`), loadMembers()])
      .then(([t, a]) => { setTasks(t.data); setLog(a.data); }).catch(fail);

    let sock, timer, closed = false;
    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      sock = new WebSocket(`${proto}://${location.host}/ws?token=${localStorage.getItem('token')}&workspaceId=${wsId}`);
      sock.onopen = () => setLive(true);
      sock.onclose = () => { setLive(false); if (!closed) timer = setTimeout(connect, 2000); };
      sock.onmessage = e => {
        const m = JSON.parse(e.data);
        if (m.type === 'ready') return;
        if (m.type === 'task.deleted') setTasks(p => p.filter(x => x.id !== m.taskId));
        else if (m.task) upsert(m.task);
        if (m.type === 'member.added') loadMembers();
        if (m.activity) setLog(p => [m.activity, ...p.filter(x => x.id !== m.activity.id)].slice(0, 50));
      };
    };
    connect();
    return () => { closed = true; clearTimeout(timer); sock && sock.close(); };
  }, [wsId]);

  if (!user) return <Auth onAuth={setUser} />;
  const owner = spaces.find(s => s.id === wsId)?.role === 'OWNER';
  const base = `/workspaces/${wsId}`;

  const act = fn => async (...a) => { setMsg(''); try { await fn(...a); } catch (e) { fail(e); } };
  const newSpace = act(async () => {
    const name = prompt('Name your workspace'); if (!name) return;
    const { data } = await api.post('/workspaces', { name });
    setSpaces(s => [...s, data]); setWsId(data.id);
  });
  const addTask = act(async e => {
    e.preventDefault(); if (!title.trim()) return;
    const { data } = await api.post(`${base}/tasks`, { title }); upsert(data); setTitle('');
  });
  const move = act(async (id, status) => { const { data } = await api.patch(`${base}/tasks/${id}`, { status }); upsert(data); });
  const remove = act(async id => { await api.delete(`${base}/tasks/${id}`); setTasks(p => p.filter(x => x.id !== id)); });
  const send = act(async e => {
    e.preventDefault();
    await api.post(`${base}/members`, { email: invite }); setInvite(''); setMsg('Invitation accepted. They can see this board now.');
  });

  return (
    <div className="shell">
      <header>
        <strong className="brand">CollabFlow</strong>
        <select value={wsId ?? ''} onChange={e => setWsId(Number(e.target.value))} aria-label="Workspace">
          {spaces.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <button onClick={newSpace}>New workspace</button>
        <span className={`dot ${live ? 'on' : ''}`} title={live ? 'Live' : 'Reconnecting'}>{live ? 'Live' : 'Offline'}</span>
        <span className="spacer" />
        <span>{user.name}</span>
        <button className="link" onClick={logout}>Sign out</button>
      </header>
      {msg && <p className="notice" role="status">{msg}</p>}
      {!wsId ? (
        <p className="empty">Create your first workspace to start a board.</p>
      ) : (
        <div className="layout">
          <section>
            <form className="add" onSubmit={addTask}>
              <input value={title} onChange={e => setTitle(e.target.value)} placeholder="What needs doing?" />
              <button className="primary">Add task</button>
            </form>
            <div className="cols">
              {COLS.map(([key, label]) => (
                <div key={key} className={`col ${key} ${over === key ? 'over' : ''}`}
                  onDragOver={e => { e.preventDefault(); setOver(key); }} onDragLeave={() => setOver(null)}
                  onDrop={e => { setOver(null); const id = e.dataTransfer.getData('id'); if (id) move(id, key); }}>
                  <h2>{label} <span>{tasks.filter(t => t.status === key).length}</span></h2>
                  {tasks.filter(t => t.status === key).map(t => (
                    <article key={t.id} className="card" draggable onDragStart={e => e.dataTransfer.setData('id', t.id)}>
                      <p>{t.title}</p>
                      <div className="actions">
                        {COLS.filter(([k]) => k !== key).map(([k, l]) => <button key={k} onClick={() => move(t.id, k)}>{l}</button>)}
                        <button className="link" onClick={() => remove(t.id)}>Delete</button>
                      </div>
                    </article>
                  ))}
                </div>
              ))}
            </div>
          </section>
          <aside>
            <h3>Team</h3>
            <ul className="team">{members.map(m => <li key={m.id}>{m.name}{m.role === 'OWNER' && ' (owner)'}</li>)}</ul>
            {owner && (
              <form onSubmit={send} className="invite">
                <input type="email" value={invite} onChange={e => setInvite(e.target.value)} placeholder="Teammate's email" required />
                <button>Invite</button>
              </form>
            )}
            <h3>Activity</h3>
            <ul className="log">
              {log.length === 0 && <li>Nothing yet. Add a task to get started.</li>}
              {log.map(a => (
                <li key={a.id}><b>{a.actor_name || 'Someone'}</b> {a.message}
                  <time>{new Date(a.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time></li>
              ))}
            </ul>
          </aside>
        </div>
      )}
    </div>
  );
}
