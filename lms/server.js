require('dotenv').config();
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const path = require('path');
const { pool, initDb } = require('./db');
const crypto = require('crypto');
let nodemailer = null;
try {
  nodemailer = require('nodemailer');
} catch (e) {
  nodemailer = null;
}

const app = express();
const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';

let transporter = null;
if (nodemailer && process.env.SMTP_HOST) {
  try {
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: process.env.SMTP_SECURE === 'true',
      connectionTimeout: 10000, // give up quickly if the mail server cannot be reached
      greetingTimeout: 10000,
      socketTimeout: 20000,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } : undefined
    });
  } catch (e) {
    transporter = null;
  }
}

// Sends an email. When BREVO_API_KEY is set it uses Brevo's web API (normal web port 443),
// which works on Render's free tier because that tier blocks the usual SMTP ports.
// Otherwise it falls back to the SMTP settings.
async function sendMail({ to, subject, text }) {
  const from = process.env.SMTP_FROM || process.env.SMTP_USER || 'no-reply@orbit.local';

  if (process.env.BREVO_API_KEY) {
    // SMTP_FROM can be "Orbit <me@example.com>" or just an address (it must be a sender verified in Brevo)
    const match = from.match(/^(.*)<(.+)>$/);
    const sender = match
      ? { name: match[1].trim() || 'Orbit', email: match[2].trim() }
      : { name: 'Orbit', email: from.trim() };
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': process.env.BREVO_API_KEY,
        'content-type': 'application/json',
        accept: 'application/json'
      },
      body: JSON.stringify({ sender, to: [{ email: to }], subject, textContent: text }),
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) throw new Error('Brevo error ' + res.status + ': ' + (await res.text()));
    return;
  }

  if (!transporter) throw new Error('No email service configured');
  await transporter.sendMail({ from, to, subject, text });
}
const emailEnabled = () => !!(process.env.BREVO_API_KEY || transporter);

const REACTIONS = {
  like: { label: 'Like', emoji: '👍' },
  love: { label: 'Love', emoji: '❤️' },
  haha: { label: 'Haha', emoji: '😂' },
  wow: { label: 'Wow', emoji: '😮' },
  sad: { label: 'Sad', emoji: '😢' },
  celebrate: { label: 'Celebrate', emoji: '👏' }
};
const REACTION_TYPES = Object.keys(REACTIONS);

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

// ---------- notifications helpers ----------
async function createNotification({ userId, spaceId = null, type = 'info', title, message, link = '' }) {
  if (!userId || !title || !message) return;
  await pool.query(
    'INSERT INTO notifications (user_id, space_id, type, title, message, link) VALUES (?,?,?,?,?,?)',
    [userId, spaceId, type, title, message, link]
  );
}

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

// An assignment is locked when the admin chose "lock after the deadline" and the deadline has passed
function isLocked(a) {
  return !!(a.lock_after_due && a.due_date && new Date() > new Date(a.due_date));
}
const wantsLock = (v) => (['1', 'true', 'on'].includes(String(v)) ? 1 : 0);

function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

// Keep-alive pings (UptimeRobot) hit this. It also queries the database so Aiven sees activity,
// and it returns an error if the database is down so the monitor can alert you.
app.get('/health', (req, res) => {
  pool.query('SELECT 1')
    .then(() => res.send('ok'))
    .catch(() => res.status(500).send('database unavailable'));
});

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

function emptyReactionSummary() {
  const counts = {};
  REACTION_TYPES.forEach((t) => (counts[t] = 0));
  return { counts, total: 0, myReaction: null, top: [] };
}

async function getReactionSummaries(table, idCol, ids, userId) {
  const byId = {};
  ids.forEach((id) => (byId[id] = emptyReactionSummary()));
  if (!ids.length) return byId;
  const [rows] = await pool.query(
    `SELECT ${idCol} AS parent_id, reaction_type, COUNT(*) AS c FROM ${table} WHERE ${idCol} IN (?) GROUP BY ${idCol}, reaction_type`,
    [ids]);
  rows.forEach((r) => {
    const s = byId[r.parent_id];
    if (!s || !REACTIONS[r.reaction_type]) return;
    s.counts[r.reaction_type] = Number(r.c);
    s.total += Number(r.c);
  });
  const [mine] = await pool.query(
    `SELECT ${idCol} AS parent_id, reaction_type FROM ${table} WHERE ${idCol} IN (?) AND user_id = ?`,
    [ids, userId]);
  mine.forEach((r) => {
    if (byId[r.parent_id] && REACTIONS[r.reaction_type]) byId[r.parent_id].myReaction = r.reaction_type;
  });
  Object.values(byId).forEach((s) => {
    s.top = REACTION_TYPES.filter((t) => s.counts[t] > 0)
      .sort((a, b) => s.counts[b] - s.counts[a] || REACTION_TYPES.indexOf(a) - REACTION_TYPES.indexOf(b))
      .slice(0, 3);
  });
  return byId;
}

async function getReactionDetail(table, idCol, id, spaceId) {
  const [rows] = await pool.query(
    `SELECT r.user_id, u.name, r.reaction_type, r.created_at
     FROM ${table} r JOIN users u ON u.id = r.user_id
     JOIN ${table === 'announcement_reactions' ? 'announcements a ON a.id = r.announcement_id' : 'announcement_comments c ON c.id = r.comment_id'}
     WHERE r.${idCol} = ? AND ${table === 'announcement_reactions' ? 'a.space_id' : 'c.space_id'} = ?
     ORDER BY r.created_at DESC`, [id, spaceId]);
  const counts = {};
  REACTION_TYPES.forEach((t) => (counts[t] = 0));
  rows.forEach((r) => { if (counts[r.reaction_type] != null) counts[r.reaction_type]++; });
  return { total: rows.length, counts, users: rows.filter((r) => REACTIONS[r.reaction_type]).map((r) => ({ id: r.user_id, name: r.name, type: r.reaction_type })) };
}

async function setReaction(table, idCol, id, userId, type) {
  if (!REACTIONS[type]) return null;
  await pool.query(
    `INSERT INTO ${table} (${idCol}, user_id, reaction_type) VALUES (?,?,?)
     ON DUPLICATE KEY UPDATE reaction_type = VALUES(reaction_type), created_at = CURRENT_TIMESTAMP`,
    [id, userId, type]);
  return getReactionSummaries(table, idCol, [id], userId).then((m) => m[id]);
}

async function removeReaction(table, idCol, id, userId) {
  await pool.query(`DELETE FROM ${table} WHERE ${idCol} = ? AND user_id = ?`, [id, userId]);
  return getReactionSummaries(table, idCol, [id], userId).then((m) => m[id]);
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

// ---------- forgot password ----------

app.post('/api/forgot-password', wrap(async (req, res) => {
  const email = (req.body.email || '').trim().toLowerCase();

  const [users] = await pool.query(
    'SELECT id, email FROM users WHERE email = ?',
    [email]
  );

  // Return the same response whether the email exists or not.
  if (users.length) {
    const token = crypto.randomBytes(32).toString('hex');

    const tokenHash = crypto
      .createHash('sha256')
      .update(token)
      .digest('hex');

    await pool.query(
      `INSERT INTO password_resets
       (user_id, token_hash, expires_at)
       VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 1 HOUR))`,
      [users[0].id, tokenHash]
    );

    const resetLink =
      `${process.env.APP_URL || 'http://localhost:3000'}/reset-password.html?token=${token}`;

    // Send in the background so the page answers right away, even if the mail server is slow
    if (emailEnabled()) {
      sendMail({
        to: users[0].email,
        subject: 'Orbit Password Reset',
        text: `Reset your password using this link: ${resetLink}`
      }).catch((err) => {
        console.error('Failed to send reset email:', err.message);
        console.log('Password reset link:', resetLink);
      });
    } else {
      console.log('Password reset link (no SMTP configured):', resetLink);
    }
  }

  res.json({
    message: 'If that email is registered, a password reset link has been sent.'
  });
}));

// ---------- reset password ----------

app.post('/api/reset-password', wrap(async (req, res) => {
  const { token, password } = req.body;

  if (!token || !password || password.length < 6) {
    return res.status(400).json({
      error: 'Enter a valid token and a password of at least 6 characters.'
    });
  }

  const tokenHash = crypto
    .createHash('sha256')
    .update(token)
    .digest('hex');

  const [rows] = await pool.query(
    `SELECT * FROM password_resets
     WHERE token_hash = ?
     AND expires_at > UTC_TIMESTAMP()
     LIMIT 1`,
    [tokenHash]
  );

  if (!rows.length) {
    return res.status(400).json({
      error: 'Invalid or expired reset link.'
    });
  }

  const hash = await bcrypt.hash(password, 10);

  await pool.query(
    'UPDATE users SET password_hash = ? WHERE id = ?',
    [hash, rows[0].user_id]
  );

  // Delete all outstanding reset tokens for this account.
  await pool.query(
    'DELETE FROM password_resets WHERE user_id = ?',
    [rows[0].user_id]
  );

  res.json({ message: 'Password successfully changed.' });
}));

app.post('/api/logout', (req, res) => {
  res.clearCookie('token');
  res.json({ ok: true });
});

// ---------- change password ----------

app.post('/api/change-password', auth, wrap(async (req, res) => {
  const { currentPassword, newPassword } = req.body;

  if (!currentPassword || !newPassword || newPassword.length < 6) {
    return res.status(400).json({
      error: 'Enter your current password and a new password of at least 6 characters.'
    });
  }

  const [users] = await pool.query(
    'SELECT password_hash FROM users WHERE id = ?',
    [req.user.id]
  );

  if (!users.length ||
      !(await bcrypt.compare(currentPassword, users[0].password_hash))) {
    return res.status(400).json({
      error: 'Your current password is incorrect.'
    });
  }

  const hash = await bcrypt.hash(newPassword, 10);

  await pool.query(
    'UPDATE users SET password_hash = ? WHERE id = ?',
    [hash, req.user.id]
  );

  res.json({ message: 'Password successfully changed.' });
}));

app.get('/api/me', auth, (req, res) => res.json({ user: { id: req.user.id, name: req.user.name } }));

// ---------- profile ----------
app.get('/api/profile', auth, wrap(async (req, res) => {
  const [[u]] = await pool.query('SELECT name, email FROM users WHERE id = ?', [req.user.id]);
  if (!u) return res.status(404).json({ error: 'Account not found.' });
  res.json(u);
}));

app.put('/api/profile', auth, wrap(async (req, res) => {
  const name = (req.body.name || '').trim();
  const email = (req.body.email || '').trim().toLowerCase();
  if (!name || name.length > 100 || !email.includes('@')) {
    return res.status(400).json({ error: 'Enter your name and a valid email.' });
  }
  const [[u]] = await pool.query('SELECT email, password_hash FROM users WHERE id = ?', [req.user.id]);
  if (email !== u.email) {
    // Changing the email needs the current password
    if (!(await bcrypt.compare(req.body.currentPassword || '', u.password_hash))) {
      return res.status(400).json({ error: 'Enter your current password to change your email.' });
    }
    const [taken] = await pool.query('SELECT id FROM users WHERE email = ? AND id <> ?', [email, req.user.id]);
    if (taken.length) return res.status(400).json({ error: 'That email is already registered.' });
  }
  await pool.query('UPDATE users SET name = ?, email = ? WHERE id = ?', [name, email, req.user.id]);
  setLogin(res, { id: req.user.id, name }); // the login cookie holds the name, so refresh it
  res.json({ message: 'Profile updated.' });
}));

// ---------- notifications ----------
app.get('/api/notifications', auth, wrap(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT id, space_id, type, title, message, link, read_at, created_at
     FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50`,
    [req.user.id]
  );
  const [[unread]] = await pool.query('SELECT COUNT(*) AS cnt FROM notifications WHERE user_id = ? AND read_at IS NULL', [req.user.id]);
  res.json({ notifications: rows, unreadCount: unread.cnt || 0 });
}));

app.post('/api/notifications/:id/read', auth, wrap(async (req, res) => {
  await pool.query('UPDATE notifications SET read_at = NOW() WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  const [[unread]] = await pool.query('SELECT COUNT(*) AS cnt FROM notifications WHERE user_id = ? AND read_at IS NULL', [req.user.id]);
  res.json({ ok: true, unreadCount: unread.cnt || 0 });
}));

app.post('/api/notifications/read-all', auth, wrap(async (req, res) => {
  await pool.query('UPDATE notifications SET read_at = NOW() WHERE user_id = ? AND read_at IS NULL', [req.user.id]);
  res.json({ ok: true, unreadCount: 0 });
}));

app.delete('/api/notifications/:id', auth, wrap(async (req, res) => {
  await pool.query('DELETE FROM notifications WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  const [[unread]] = await pool.query('SELECT COUNT(*) AS cnt FROM notifications WHERE user_id = ? AND read_at IS NULL', [req.user.id]);
  res.json({ ok: true, unreadCount: unread.cnt || 0 });
}));

app.delete('/api/notifications', auth, wrap(async (req, res) => {
  await pool.query('DELETE FROM notifications WHERE user_id = ? AND read_at IS NOT NULL', [req.user.id]);
  const [[unread]] = await pool.query('SELECT COUNT(*) AS cnt FROM notifications WHERE user_id = ? AND read_at IS NULL', [req.user.id]);
  res.json({ ok: true, unreadCount: unread.cnt || 0 });
}));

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

// Admin removes a member (they can still rejoin with the code)
app.delete('/api/spaces/:id/members/:uid', auth, inSpace, wrap(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'Only the space admin can remove members.' });
  const uid = Number(req.params.uid);
  if (uid === req.user.id) return res.status(400).json({ error: 'The admin cannot be removed.' });
  const [r] = await pool.query('DELETE FROM members WHERE space_id = ? AND user_id = ?', [req.params.id, uid]);
  if (!r.affectedRows) return res.status(404).json({ error: 'Member not found.' });
  const [[space]] = await pool.query('SELECT name FROM spaces WHERE id = ?', [req.params.id]);
  await createNotification({
    userId: uid,
    type: 'removed',
    title: `Removed from ${space ? space.name : 'a space'}`,
    message: 'The space admin removed you from this space.',
    link: '/dashboard.html'
  });
  res.json({ ok: true });
}));

async function getAnnouncement(spaceId, announcementId) {
  const [[a]] = await pool.query('SELECT id, space_id, user_id FROM announcements WHERE id = ? AND space_id = ?',
    [announcementId, spaceId]);
  return a || null;
}

async function getComment(spaceId, announcementId, commentId) {
  const [[c]] = await pool.query(
    'SELECT id, announcement_id, space_id, user_id FROM announcement_comments WHERE id = ? AND announcement_id = ? AND space_id = ?',
    [commentId, announcementId, spaceId]);
  return c || null;
}

app.get('/api/reactions/config', auth, (req, res) => res.json(REACTIONS));

// ---------- announcements (any member can post) ----------
app.get('/api/spaces/:id/announcements', auth, inSpace, wrap(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT a.id, a.content, a.created_at, a.edited_at, a.user_id, u.name AS author
     FROM announcements a JOIN users u ON u.id = a.user_id
     WHERE a.space_id = ? ORDER BY a.created_at DESC`, [req.params.id]);
  const ids = rows.map((r) => r.id);
  const [files, reactions] = await Promise.all([
    getFiles('announcement', ids),
    getReactionSummaries('announcement_reactions', 'announcement_id', ids, req.user.id)
  ]);
  let commentsBy = {};
  let commentReactions = {};
  if (ids.length) {
    const [comments] = await pool.query(
      `SELECT c.id, c.announcement_id, c.content, c.created_at, c.user_id, u.name AS author
       FROM announcement_comments c JOIN users u ON u.id = c.user_id
       WHERE c.announcement_id IN (?) ORDER BY c.created_at ASC`, [ids]);
    const cids = comments.map((c) => c.id);
    commentReactions = await getReactionSummaries('comment_reactions', 'comment_id', cids, req.user.id);
    comments.forEach((c) => {
      c.reactions = commentReactions[c.id] || emptyReactionSummary();
      (commentsBy[c.announcement_id] = commentsBy[c.announcement_id] || []).push(c);
    });
  }
  res.json(rows.map((r) => ({
    ...r,
    reactions: reactions[r.id] || emptyReactionSummary(),
    files: files[r.id] || [],
    comments: commentsBy[r.id] || []
  })));
}));

app.post('/api/spaces/:id/announcements', auth, inSpace, upload.array('files', 5), wrap(async (req, res) => {
  const content = (req.body.content || '').trim();
  if (!content && !req.files.length) return res.status(400).json({ error: 'Write something or attach a file.' });
  const [r] = await pool.query('INSERT INTO announcements (space_id, user_id, content) VALUES (?,?,?)',
    [req.params.id, req.user.id, content]);
  await saveFiles(req.files, req.params.id, req.user.id, 'announcement', r.insertId);
  const [[space]] = await pool.query('SELECT name, owner_id FROM spaces WHERE id = ?', [req.params.id]);
  const [members] = await pool.query('SELECT user_id FROM members WHERE space_id = ? AND user_id != ?', [req.params.id, req.user.id]);
  const recipients = new Set(members.map((m) => m.user_id));
  if (space && space.owner_id && space.owner_id !== req.user.id) recipients.add(space.owner_id);
  const preview = content.length > 80 ? content.slice(0, 77) + '...' : content || (req.files && req.files.length ? '(attached files)' : '');
  for (const uid of recipients) {
    await createNotification({
      userId: uid,
      spaceId: req.params.id,
      type: 'announcement',
      title: `New announcement in ${space ? space.name : 'space'}`,
      message: preview,
      link: `/space.html?id=${req.params.id}`
    });
  }
  res.json({ ok: true });
}));

app.put('/api/spaces/:id/announcements/:aid', auth, inSpace, upload.array('files', 5), wrap(async (req, res) => {
  const a = await getAnnouncement(req.params.id, req.params.aid);
  if (!a) return res.status(404).json({ error: 'Announcement not found.' });
  if (a.user_id !== req.user.id) return res.status(403).json({ error: 'You can only edit your own announcements.' });
  const content = (req.body.content || '').trim();
  // removeFiles is a comma-separated list of attachment ids to delete
  const remove = (req.body.removeFiles || '').split(',').map(Number).filter(Boolean);
  const [existing] = await pool.query(
    "SELECT id FROM attachments WHERE parent_type = 'announcement' AND parent_id = ?", [a.id]);
  const keep = existing.filter((f) => !remove.includes(f.id)).length;
  if (!content && !keep && !req.files.length) return res.status(400).json({ error: 'An announcement cannot be empty.' });
  if (keep + req.files.length > 5) return res.status(400).json({ error: 'An announcement can have up to 5 files.' });
  if (remove.length) {
    await pool.query("DELETE FROM attachments WHERE parent_type = 'announcement' AND parent_id = ? AND id IN (?)", [a.id, remove]);
  }
  await saveFiles(req.files, req.params.id, req.user.id, 'announcement', a.id);
  await pool.query('UPDATE announcements SET content = ?, edited_at = UTC_TIMESTAMP() WHERE id = ?', [content, a.id]);
  res.json({ ok: true });
}));

app.delete('/api/spaces/:id/announcements/:aid', auth, inSpace, wrap(async (req, res) => {
  const a = await getAnnouncement(req.params.id, req.params.aid);
  if (!a) return res.status(404).json({ error: 'Announcement not found.' });
  if (req.role !== 'admin' && a.user_id !== req.user.id) {
    return res.status(403).json({ error: 'You can only delete your own announcements.' });
  }
  await pool.query("DELETE FROM attachments WHERE parent_type = 'announcement' AND parent_id = ?", [req.params.aid]);
  await pool.query('DELETE FROM announcements WHERE id = ?', [req.params.aid]);
  res.json({ ok: true });
}));

app.post('/api/spaces/:id/announcements/:aid/react', auth, inSpace, wrap(async (req, res) => {
  const a = await getAnnouncement(req.params.id, req.params.aid);
  if (!a) return res.status(404).json({ error: 'Announcement not found.' });
  const reactions = await setReaction('announcement_reactions', 'announcement_id', a.id, req.user.id, req.body.type);
  if (!reactions) return res.status(400).json({ error: 'Invalid reaction type.' });
  res.json(reactions);
}));

app.delete('/api/spaces/:id/announcements/:aid/react', auth, inSpace, wrap(async (req, res) => {
  const a = await getAnnouncement(req.params.id, req.params.aid);
  if (!a) return res.status(404).json({ error: 'Announcement not found.' });
  res.json(await removeReaction('announcement_reactions', 'announcement_id', a.id, req.user.id));
}));

app.get('/api/spaces/:id/announcements/:aid/reactions', auth, inSpace, wrap(async (req, res) => {
  const a = await getAnnouncement(req.params.id, req.params.aid);
  if (!a) return res.status(404).json({ error: 'Announcement not found.' });
  res.json(await getReactionDetail('announcement_reactions', 'announcement_id', a.id, req.params.id));
}));

app.post('/api/spaces/:id/announcements/:aid/comments', auth, inSpace, wrap(async (req, res) => {
  const a = await getAnnouncement(req.params.id, req.params.aid);
  if (!a) return res.status(404).json({ error: 'Announcement not found.' });
  const content = (req.body.content || '').trim();
  if (!content) return res.status(400).json({ error: 'Write a comment before posting.' });
  const [r] = await pool.query(
    'INSERT INTO announcement_comments (announcement_id, space_id, user_id, content) VALUES (?,?,?,?)',
    [a.id, req.params.id, req.user.id, content]);
  const [[comment]] = await pool.query(
    `SELECT c.id, c.announcement_id, c.content, c.created_at, c.user_id, u.name AS author
     FROM announcement_comments c JOIN users u ON u.id = c.user_id WHERE c.id = ?`, [r.insertId]);
  comment.reactions = emptyReactionSummary();
  res.json(comment);
}));

app.delete('/api/spaces/:id/announcements/:aid/comments/:cid', auth, inSpace, wrap(async (req, res) => {
  const c = await getComment(req.params.id, req.params.aid, req.params.cid);
  if (!c) return res.status(404).json({ error: 'Comment not found.' });
  if (req.role !== 'admin' && c.user_id !== req.user.id) {
    return res.status(403).json({ error: 'You can only delete your own comments.' });
  }
  await pool.query('DELETE FROM announcement_comments WHERE id = ?', [c.id]);
  res.json({ ok: true });
}));

app.post('/api/spaces/:id/announcements/:aid/comments/:cid/react', auth, inSpace, wrap(async (req, res) => {
  const c = await getComment(req.params.id, req.params.aid, req.params.cid);
  if (!c) return res.status(404).json({ error: 'Comment not found.' });
  const reactions = await setReaction('comment_reactions', 'comment_id', c.id, req.user.id, req.body.type);
  if (!reactions) return res.status(400).json({ error: 'Invalid reaction type.' });
  res.json(reactions);
}));

app.delete('/api/spaces/:id/announcements/:aid/comments/:cid/react', auth, inSpace, wrap(async (req, res) => {
  const c = await getComment(req.params.id, req.params.aid, req.params.cid);
  if (!c) return res.status(404).json({ error: 'Comment not found.' });
  res.json(await removeReaction('comment_reactions', 'comment_id', c.id, req.user.id));
}));

app.get('/api/spaces/:id/announcements/:aid/comments/:cid/reactions', auth, inSpace, wrap(async (req, res) => {
  const c = await getComment(req.params.id, req.params.aid, req.params.cid);
  if (!c) return res.status(404).json({ error: 'Comment not found.' });
  res.json(await getReactionDetail('comment_reactions', 'comment_id', c.id, req.params.id));
}));

// ---------- assignments (admin posts, members submit) ----------
app.get('/api/spaces/:id/assignments', auth, inSpace, wrap(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT a.id, a.title, a.due_date, a.lock_after_due, a.created_at,
       (SELECT COUNT(*) FROM submissions WHERE assignment_id = a.id) AS submission_count,
       (SELECT COUNT(*) FROM submissions WHERE assignment_id = a.id AND user_id = ?) AS submitted
     FROM assignments a WHERE a.space_id = ? ORDER BY a.created_at DESC`, [req.user.id, req.params.id]);
  res.json(rows.map((r) => ({ ...r, locked: isLocked(r) })));
}));

app.post('/api/spaces/:id/assignments', auth, inSpace, upload.array('files', 5), wrap(async (req, res) => {
  if (req.role !== 'admin') return res.status(403).json({ error: 'Only the space admin can post assignments.' });
  const { title, instructions, due } = req.body;
  if (!title || !title.trim()) return res.status(400).json({ error: 'Enter an assignment title.' });
  const [r] = await pool.query('INSERT INTO assignments (space_id, title, instructions, due_date, lock_after_due) VALUES (?,?,?,?,?)',
    [req.params.id, title.trim(), (instructions || '').trim(), due ? new Date(due) : null, wantsLock(req.body.lockAfterDue)]);
  await saveFiles(req.files, req.params.id, req.user.id, 'assignment', r.insertId);
  const [[space]] = await pool.query('SELECT name FROM spaces WHERE id = ?', [req.params.id]);
  const [members] = await pool.query('SELECT user_id FROM members WHERE space_id = ?', [req.params.id]);
  const preview = (instructions || '').trim().length > 80 ? (instructions || '').trim().slice(0, 77) + '...' : ((instructions || '').trim() || 'New assignment posted.');
  for (const m of members) {
    if (m.user_id === req.user.id) continue;
    await createNotification({
      userId: m.user_id,
      spaceId: req.params.id,
      type: 'assignment',
      title: `New assignment in ${space ? space.name : 'space'}: ${title.trim()}`,
      message: preview,
      link: `/assignment.html?id=${r.insertId}`
    });
  }
  res.json({ ok: true });
}));

app.get('/api/assignments/:aid', auth, wrap(async (req, res) => {
  const [[a]] = await pool.query('SELECT * FROM assignments WHERE id = ?', [req.params.aid]);
  if (!a) return res.status(404).json({ error: 'Assignment not found.' });
  const role = await getRole(a.space_id, req.user.id);
  if (!role) return res.status(403).json({ error: 'You are not in this space.' });
  const out = { assignment: a, role, locked: isLocked(a), files: (await getFiles('assignment', [a.id]))[a.id] || [] };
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

// Loads an assignment and checks the user is the admin of its space. Returns null after sending an error.
async function getAdminAssignment(req, res) {
  const [[a]] = await pool.query('SELECT * FROM assignments WHERE id = ?', [req.params.aid]);
  if (!a) { res.status(404).json({ error: 'Assignment not found.' }); return null; }
  const role = await getRole(a.space_id, req.user.id);
  if (role !== 'admin') { res.status(403).json({ error: 'Only the space admin can change assignments.' }); return null; }
  return a;
}

app.put('/api/assignments/:aid', auth, upload.array('files', 5), wrap(async (req, res) => {
  const a = await getAdminAssignment(req, res);
  if (!a) return;
  const { title, instructions, due } = req.body;
  if (!title || !title.trim()) return res.status(400).json({ error: 'Enter an assignment title.' });
  await pool.query('UPDATE assignments SET title = ?, instructions = ?, due_date = ?, lock_after_due = ? WHERE id = ?',
    [title.trim(), (instructions || '').trim(), due ? new Date(due) : null, wantsLock(req.body.lockAfterDue), a.id]);
  // removeFiles is a comma-separated list of attachment ids to delete
  const remove = (req.body.removeFiles || '').split(',').map(Number).filter(Boolean);
  if (remove.length) {
    await pool.query("DELETE FROM attachments WHERE parent_type = 'assignment' AND parent_id = ? AND id IN (?)", [a.id, remove]);
  }
  await saveFiles(req.files, a.space_id, req.user.id, 'assignment', a.id);
  res.json({ ok: true });
}));

// Admin switches between accepting late submissions and locking after the due date
app.put('/api/assignments/:aid/late-policy', auth, wrap(async (req, res) => {
  const a = await getAdminAssignment(req, res);
  if (!a) return;
  const lock = wantsLock(req.body.lockAfterDue);
  await pool.query('UPDATE assignments SET lock_after_due = ? WHERE id = ?', [lock, a.id]);
  res.json({ ok: true, lockAfterDue: lock });
}));

app.delete('/api/assignments/:aid', auth, wrap(async (req, res) => {
  const a = await getAdminAssignment(req, res);
  if (!a) return;
  // Files are not linked by the database, so remove them here (submissions are removed with the assignment)
  await pool.query(
    "DELETE FROM attachments WHERE parent_type = 'submission' AND parent_id IN (SELECT id FROM submissions WHERE assignment_id = ?)", [a.id]);
  await pool.query("DELETE FROM attachments WHERE parent_type = 'assignment' AND parent_id = ?", [a.id]);
  await pool.query('DELETE FROM notifications WHERE link = ?', [`/assignment.html?id=${a.id}`]);
  await pool.query('DELETE FROM assignments WHERE id = ?', [a.id]);
  res.json({ ok: true });
}));

app.post('/api/assignments/:aid/submit', auth, upload.array('files', 5), wrap(async (req, res) => {
  const [[a]] = await pool.query('SELECT space_id, title, due_date, lock_after_due FROM assignments WHERE id = ?', [req.params.aid]);
  if (!a) return res.status(404).json({ error: 'Assignment not found.' });
  const role = await getRole(a.space_id, req.user.id);
  if (role !== 'member') return res.status(403).json({ error: 'Only members can submit work.' });
  if (isLocked(a)) return res.status(403).json({ error: 'Submissions are closed. The deadline has passed.' });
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
  const [[space]] = await pool.query('SELECT owner_id, name FROM spaces WHERE id = ?', [a.space_id]);
  const [[submitter]] = await pool.query('SELECT name FROM users WHERE id = ?', [req.user.id]);
  if (space && space.owner_id && space.owner_id !== req.user.id) {
    await createNotification({
      userId: space.owner_id,
      spaceId: a.space_id,
      type: 'submission',
      title: `New submission in ${space.name || 'space'}`,
      message: `${submitter ? submitter.name : 'A member'} submitted to "${a.title}".`,
      link: `/assignment.html?id=${req.params.aid}`
    });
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
