require('dotenv').config();
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const path = require('path');
const { pool, initDb } = require('./db');

const app = express();
const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';

// File uploads: kept in memory, then saved in the database (Render's free disk is not permanent)
const MAX_MB = 10;
const ALLOWED = ['.pptx', '.ppt', '.pdf', '.docx', '.doc', '.xlsx', '.xls', '.txt', '.png', '.jpg', '.jpeg', '.zip'];
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_MB * 1024 * 1024, files: 5 },
  fileFilter: (req, file, cb) => {
    const ok = ALLOWED.includes(path.extname(file.originalname).toLowerCase());
    cb(ok ? null : new Error('That file type is not allowed.'), ok);
  }
});

app.use(express.json());
app.use(cookieParser());
app.use(express.static('public'));
app.get('/health', (req, res) => res.send('ok')); // for keep-alive pings

// ---------- helpers ----------
const wrap = (fn) => (req, res, next) =>
  fn(req, res, next).catch((err) => {
    console.error(err);
    res.status(500).json({ error: 'Server error. Please try again.' });
  });

function auth(req, res, next) {
  try {
    req.user = jwt.verify(req.cookies.token, SECRET);
    next();
  } catch (e) {
    res.status(401).json({ error: 'Please log in.' });
  }
}

function setLogin(res, user) {
  const token = jwt.sign({ id: user.id, name: user.name }, SECRET, { expiresIn: '7d' });
  res.cookie('token', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 7 * 24 * 3600 * 1000
  });
}

// Returns 'admin' (space creator), 'member', or null
async function getRole(spaceId, userId) {
  const [rows] = await pool.query(
    `SELECT s.owner_id, m.user_id FROM spaces s
     LEFT JOIN members m ON m.space_id = s.id AND m.user_id = ?
     WHERE s.id = ?`, [userId, spaceId]);
  if (!rows.length) return null;
  if (rows[0].owner_id === userId) return 'admin';
  return rows[0].user_id ? 'member' : null;
}

const inSpace = wrap(async (req, res, next) => {
  req.role = await getRole(req.params.id, req.user.id);
  if (!req.role) return res.status(403).json({ error: 'You are not in this space.' });
  next();
});

function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

async function saveFiles(files, spaceId, userId, type, parentId) {
  for (const f of files || []) {
    const name = Buffer.from(f.originalname, 'latin1').toString('utf8');
    await pool.query(
      `INSERT INTO attachments (space_id, user_id, parent_type, parent_id, filename, mime, size, data)
       VALUES (?,?,?,?,?,?,?,?)`,
      [spaceId, userId, type, parentId, name, f.mimetype, f.size, f.buffer]);
  }
}

// Returns { parentId: [files] } (file contents are not loaded here)
async function getFiles(type, ids) {
  const byParent = {};
  if (!ids.length) return byParent;
  const [rows] = await pool.query(
    'SELECT id, parent_id, filename, size FROM attachments WHERE parent_type = ? AND parent_id IN (?)',
    [type, ids]);
  rows.forEach((r) => (byParent[r.parent_id] = byParent[r.parent_id] || []).push(r));
  return byParent;
}

// ---------- auth ----------
app.post('/api/signup', wrap(async (req, res) => {
  const { name, email, password } = req.body;
  if (!name || !email || !password || password.length < 6) {
    return res.status(400).json({ error: 'Enter your name, email, and a password of at least 6 characters.' });
  }
  const mail = email.trim().toLowerCase();
  const [exists] = await pool.query('SELECT id FROM users WHERE email = ?', [mail]);
  if (exists.length) return res.status(400).json({ error: 'That email is already registered.' });
  const hash = await bcrypt.hash(password, 10);
  const [r] = await pool.query(
    'INSERT INTO users (name, email, password_hash) VALUES (?,?,?)', [name.trim(), mail, hash]);
  setLogin(res, { id: r.insertId, name: name.trim() });
  res.json({ ok: true });
}));

app.post('/api/login', wrap(async (req, res) => {
  const { email, password } = req.body;
  const [rows] = await pool.query('SELECT * FROM users WHERE email = ?', [(email || '').trim().toLowerCase()]);
  if (!rows.length || !(await bcrypt.compare(password || '', rows[0].password_hash))) {
    return res.status(400).json({ error: 'Wrong email or password.' });
  }
  setLogin(res, rows[0]);
  res.json({ ok: true });
}));

app.post('/api/logout', (req, res) => {
  res.clearCookie('token');
  res.json({ ok: true });
});

app.get('/api/me', auth, (req, res) => res.json({ user: { id: req.user.id, name: req.user.name } }));

// ---------- spaces ----------
app.get('/api/spaces', auth, wrap(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT s.id, s.name, s.description, s.owner_id,
       (SELECT COUNT(*) FROM members WHERE space_id = s.id) AS member_count
     FROM spaces s JOIN members m ON m.space_id = s.id
     WHERE m.user_id = ? ORDER BY s.created_at DESC`, [req.user.id]);
  res.json(rows.map((s) => ({ ...s, role: s.owner_id === req.user.id ? 'admin' : 'member' })));
}));

app.post('/api/spaces', auth, wrap(async (req, res) => {
  const { name, description } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'Enter a space name.' });
  let code;
  let taken = true;
  while (taken) {
    code = makeCode();
    const [found] = await pool.query('SELECT id FROM spaces WHERE code = ?', [code]);
    taken = found.length > 0;
  }
  const [r] = await pool.query(
    'INSERT INTO spaces (name, description, code, owner_id) VALUES (?,?,?,?)',
    [name.trim(), (description || '').trim(), code, req.user.id]);
  await pool.query('INSERT INTO members (space_id, user_id) VALUES (?,?)', [r.insertId, req.user.id]);
  res.json({ id: r.insertId });
}));

app.post('/api/spaces/join', auth, wrap(async (req, res) => {
  const code = (req.body.code || '').trim().toUpperCase();
  const [rows] = await pool.query('SELECT id FROM spaces WHERE code = ?', [code]);
  if (!rows.length) return res.status(400).json({ error: 'No space found with that code.' });
  await pool.query('INSERT IGNORE INTO members (space_id, user_id) VALUES (?,?)', [rows[0].id, req.user.id]);
  res.json({ id: rows[0].id });
}));

app.get('/api/spaces/:id', auth, inSpace, wrap(async (req, res) => {
  const [[space]] = await pool.query(
    'SELECT id, name, description, code, owner_id FROM spaces WHERE id = ?', [req.params.id]);
  const [members] = await pool.query(
    `SELECT u.id, u.name FROM members m JOIN users u ON u.id = m.user_id
     WHERE m.space_id = ? ORDER BY m.joined_at`, [req.params.id]);
  res.json({ space, members, role: req.role, userId: req.user.id });
}));

// ---------- announcements (any member can post) ----------
app.get('/api/spaces/:id/announcements', auth, inSpace, wrap(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT a.id, a.content, a.created_at, a.user_id, u.name AS author
     FROM announcements a JOIN users u ON u.id = a.user_id
     WHERE a.space_id = ? ORDER BY a.created_at DESC`, [req.params.id]);
  const files = await getFiles('announcement', rows.map((r) => r.id));
  res.json(rows.map((r) => ({ ...r, files: files[r.id] || [] })));
}));

app.post('/api/spaces/:id/announcements', auth, inSpace, upload.array('files', 5), wrap(async (req, res) => {
  const content = (req.body.content || '').trim();
  if (!content && !req.files.length) return res.status(400).json({ error: 'Write something or attach a file.' });
  const [r] = await pool.query('INSERT INTO announcements (space_id, user_id, content) VALUES (?,?,?)',
    [req.params.id, req.user.id, content]);
  await saveFiles(req.files, req.params.id, req.user.id, 'announcement', r.insertId);
  res.json({ ok: true });
}));

app.delete('/api/spaces/:id/announcements/:aid', auth, inSpace, wrap(async (req, res) => {
  const [[a]] = await pool.query('SELECT user_id FROM announcements WHERE id = ? AND space_id = ?',
    [req.params.aid, req.params.id]);
  if (!a) return res.status(404).json({ error: 'Announcement not found.' });
  if (req.role !== 'admin' && a.user_id !== req.user.id) {
    return res.status(403).json({ error: 'You can only delete your own announcements.' });
  }
  await pool.query("DELETE FROM attachments WHERE parent_type = 'announcement' AND parent_id = ?", [req.params.aid]);
  await pool.query('DELETE FROM announcements WHERE id = ?', [req.params.aid]);
  res.json({ ok: true });
}));

// ---------- assignments (admin posts, members submit) ----------
app.get('/api/spaces/:id/assignments', auth, inSpace, wrap(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT a.id, a.title, a.due_date, a.created_at,
       (SELECT COUNT(*) FROM submissions WHERE assignment_id = a.id) AS submission_count,
       (SELECT COUNT(*) FROM submissions WHERE assignment_id = a.id AND user_id = ?) AS submitted
     FROM assignments a WHERE a.space_id = ? ORDER BY a.created_at DESC`, [req.user.id, req.params.id]);
  res.json(rows);
}));

app.post('/api/spaces/:id/assignments', auth, inSpace, upload.array('files', 5), wrap(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'Only the space admin can post assignments.' });
  const { title, instructions, due } = req.body;
  if (!title || !title.trim()) return res.status(400).json({ error: 'Enter an assignment title.' });
  const [r] = await pool.query('INSERT INTO assignments (space_id, title, instructions, due_date) VALUES (?,?,?,?)',
    [req.params.id, title.trim(), (instructions || '').trim(), due ? new Date(due) : null]);
  await saveFiles(req.files, req.params.id, req.user.id, 'assignment', r.insertId);
  res.json({ ok: true });
}));

app.get('/api/assignments/:aid', auth, wrap(async (req, res) => {
  const [[a]] = await pool.query('SELECT * FROM assignments WHERE id = ?', [req.params.aid]);
  if (!a) return res.status(404).json({ error: 'Assignment not found.' });
  const role = await getRole(a.space_id, req.user.id);
  if (!role) return res.status(403).json({ error: 'You are not in this space.' });
  const out = { assignment: a, role, files: (await getFiles('assignment', [a.id]))[a.id] || [] };
  if (role === 'admin') {
    const [subs] = await pool.query(
      `SELECT s.id, s.content, s.submitted_at, u.name FROM submissions s
       JOIN users u ON u.id = s.user_id WHERE s.assignment_id = ? ORDER BY s.submitted_at`, [a.id]);
    const subFiles = await getFiles('submission', subs.map((x) => x.id));
    out.submissions = subs.map((x) => ({ ...x, files: subFiles[x.id] || [] }));
    const [missing] = await pool.query(
      `SELECT u.name FROM members m JOIN users u ON u.id = m.user_id
       WHERE m.space_id = ? AND m.user_id <> ?
       AND m.user_id NOT IN (SELECT user_id FROM submissions WHERE assignment_id = ?)`,
      [a.space_id, req.user.id, a.id]);
    out.missing = missing;
  } else {
    const [mine] = await pool.query(
      'SELECT id, content, submitted_at FROM submissions WHERE assignment_id = ? AND user_id = ?',
      [a.id, req.user.id]);
    out.mine = mine[0] ? { ...mine[0], files: (await getFiles('submission', [mine[0].id]))[mine[0].id] || [] } : null;
  }
  res.json(out);
}));

app.post('/api/assignments/:aid/submit', auth, upload.array('files', 5), wrap(async (req, res) => {
  const [[a]] = await pool.query('SELECT space_id FROM assignments WHERE id = ?', [req.params.aid]);
  if (!a) return res.status(404).json({ error: 'Assignment not found.' });
  const role = await getRole(a.space_id, req.user.id);
  if (role !== 'member') return res.status(403).json({ error: 'Only members can submit work.' });
  const content = (req.body.content || '').trim();
  if (!content && !req.files.length) return res.status(400).json({ error: 'Add your answer, a link, or a file before submitting.' });
  await pool.query(
    `INSERT INTO submissions (assignment_id, user_id, content) VALUES (?,?,?)
     ON DUPLICATE KEY UPDATE content = VALUES(content), submitted_at = CURRENT_TIMESTAMP`,
    [req.params.aid, req.user.id, content]);
  if (req.files.length) {
    const [[sub]] = await pool.query('SELECT id FROM submissions WHERE assignment_id = ? AND user_id = ?',
      [req.params.aid, req.user.id]);
    // New files replace the ones submitted before
    await pool.query("DELETE FROM attachments WHERE parent_type = 'submission' AND parent_id = ?", [sub.id]);
    await saveFiles(req.files, a.space_id, req.user.id, 'submission', sub.id);
  }
  res.json({ ok: true });
}));

// ---------- file download + preview ----------
// Only these types can be shown inline. The type is decided by the file extension, not by what the browser claimed on upload.
const PREVIEW_TYPES = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.txt': 'text/plain; charset=utf-8'
};

// Loads a file and checks the user may see it. Returns null after sending an error.
async function loadFile(req, res) {
  const [[f]] = await pool.query('SELECT * FROM attachments WHERE id = ?', [req.params.fid]);
  if (!f) { res.status(404).json({ error: 'File not found.' }); return null; }
  const role = await getRole(f.space_id, req.user.id);
  if (!role) { res.status(403).json({ error: 'You are not in this space.' }); return null; }
  // Submitted work is only visible to the admin and the person who submitted it
  if (f.parent_type === 'submission' && role !== 'admin' && f.user_id !== req.user.id) {
    res.status(403).json({ error: 'You cannot open this file.' });
    return null;
  }
  return f;
}

app.get('/api/files/:fid', auth, wrap(async (req, res) => {
  const f = await loadFile(req, res);
  if (!f) return;
  res.set('X-Content-Type-Options', 'nosniff');
  res.attachment(f.filename);
  res.send(f.data);
}));

app.get('/api/files/:fid/preview', auth, wrap(async (req, res) => {
  const f = await loadFile(req, res);
  if (!f) return;
  const type = PREVIEW_TYPES[path.extname(f.filename).toLowerCase()];
  if (!type) return res.status(415).json({ error: 'This file type cannot be previewed.' });
  res.set({
    'Content-Type': type,
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(f.filename)}`,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': 'private, max-age=3600'
  });
  res.send(f.data);
}));

// Upload errors (too big, wrong type) come back as a readable message
app.use((err, req, res, next) => {
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: `Each file must be under ${MAX_MB} MB.` });
  if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') return res.status(400).json({ error: 'You can attach up to 5 files.' });
  console.error(err);
  res.status(400).json({ error: err.message || 'Upload failed.' });
});

// ---------- start ----------
const PORT = process.env.PORT || 3000;
initDb()
  .then(() => app.listen(PORT, () => console.log('Running on port ' + PORT)))
  .catch((err) => {
    console.error('Database connection failed:', err.message);
    process.exit(1);
  });
