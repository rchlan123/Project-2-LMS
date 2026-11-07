// Change the app name here (used in page titles and headers)
const APP_NAME = 'LMS';

const $ = (id) => document.getElementById(id);

async function api(url, method = 'GET', body) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && location.pathname !== '/' && !location.pathname.endsWith('index.html')) {
    location.href = '/';
  }
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}

// Escape user text, then turn links into clickable links
function show(text) {
  const safe = String(text ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return safe.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
}

function fmt(date) {
  return new Date(date).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

// Fills the header bar and returns the logged-in user
async function loadHeader() {
  const { user } = await api('/api/me');
  $('header').innerHTML = `
    <div class="bar">
      <a class="brand" href="/dashboard.html">${APP_NAME}</a>
      <div class="right"><span>${show(user.name)}</span><button class="ghost small" id="logout">Log out</button></div>
    </div>`;
  $('logout').onclick = async () => { await api('/api/logout', 'POST'); location.href = '/'; };
  return user;
}

document.querySelectorAll('.app-name').forEach((el) => (el.textContent = APP_NAME));

// Send a form that can include files (use this instead of api() when there are file inputs)
async function upload(url, fields, fileInput) {
  const form = new FormData();
  for (const key in fields) form.append(key, fields[key]);
  for (const file of fileInput.files) form.append('files', file);
  const res = await fetch(url, { method: 'POST', body: form });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}

function fileSize(bytes) {
  return bytes > 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.ceil(bytes / 1024) + ' KB';
}

// Download links for a list of attached files
function fileLinks(files) {
  return (files || []).map((f) =>
    `<a class="file" href="/api/files/${f.id}">${show(f.filename)} <span class="muted">${fileSize(f.size)}</span></a>`).join('');
}
