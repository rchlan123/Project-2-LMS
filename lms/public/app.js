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

// Escape text for use inside HTML attributes (no link conversion)
function esc(text) {
  return String(text ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const IMAGE_EXT = ['png', 'jpg', 'jpeg'];
const PREVIEW_EXT = ['pdf', 'txt', ...IMAGE_EXT];
const extOf = (name) => (String(name).split('.').pop() || '').toLowerCase();

// Images show as thumbnails, other previewable files open the viewer, the rest download
function fileLinks(files) {
  files = files || [];
  const images = files.filter((f) => IMAGE_EXT.includes(extOf(f.filename)));
  const others = files.filter((f) => !IMAGE_EXT.includes(extOf(f.filename)));
  const thumbs = images.length ? `<div class="thumbs">${images.map((f) =>
    `<button type="button" class="thumb" data-preview="${f.id}" data-name="${esc(f.filename)}" title="${esc(f.filename)}">
       <img loading="lazy" src="/api/files/${f.id}/preview" alt="${esc(f.filename)}"></button>`).join('')}</div>` : '';
  const chips = others.map((f) => PREVIEW_EXT.includes(extOf(f.filename))
    ? `<button type="button" class="file" data-preview="${f.id}" data-name="${esc(f.filename)}">${esc(f.filename)} <span class="muted">${fileSize(f.size)}</span></button>`
    : `<a class="file" href="/api/files/${f.id}">${esc(f.filename)} <span class="muted">${fileSize(f.size)}</span></a>`).join('');
  return thumbs + chips;
}

// ---------- file viewer ----------
let pdfjsLoading;
function loadPdfJs() {
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  if (!pdfjsLoading) {
    pdfjsLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
      s.onload = () => {
        pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
        resolve(pdfjsLib);
      };
      s.onerror = () => { pdfjsLoading = null; reject(new Error('Could not load the PDF viewer.')); };
      document.head.appendChild(s);
    });
  }
  return pdfjsLoading;
}

function closePreview() {
  const v = document.getElementById('viewer');
  if (v) v.remove();
  document.body.style.overflow = '';
}

async function openPreview(id, name) {
  closePreview();
  const url = `/api/files/${id}/preview`;
  const box = document.createElement('div');
  box.id = 'viewer';
  box.className = 'viewer';
  box.innerHTML = `
    <div class="viewer-bar">
      <strong class="viewer-name">${esc(name)}</strong>
      <span class="viewer-actions">
        <a class="dl" href="/api/files/${id}">Download</a>
        <button class="ghost small" id="viewerClose">Close</button>
      </span>
    </div>
    <div class="viewer-body" id="viewerBody"><p class="muted">Loading...</p></div>`;
  document.body.appendChild(box);
  document.body.style.overflow = 'hidden';
  $('viewerClose').onclick = closePreview;
  box.addEventListener('click', (e) => { if (e.target === $('viewerBody')) closePreview(); });

  const body = $('viewerBody');
  const alive = () => document.getElementById('viewer') === box;
  const ext = extOf(name);
  try {
    if (IMAGE_EXT.includes(ext)) {
      body.innerHTML = `<img class="viewer-img" src="${url}" alt="${esc(name)}">`;
    } else if (ext === 'txt') {
      const res = await fetch(url);
      if (!res.ok) throw new Error('Could not load the file.');
      const text = await res.text();
      if (!alive()) return;
      const pre = document.createElement('pre');
      pre.className = 'viewer-text';
      pre.textContent = text.length > 200000 ? text.slice(0, 200000) + '\n\n... (download the file to see the rest)' : text;
      body.innerHTML = '';
      body.appendChild(pre);
    } else if (ext === 'pdf') {
      const lib = await loadPdfJs();
      const pdf = await lib.getDocument(url).promise;
      if (!alive()) return;
      body.innerHTML = '';
      const width = Math.min(body.clientWidth - 24, 900);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const pages = Math.min(pdf.numPages, 100);
      for (let n = 1; n <= pages; n++) {
        const page = await pdf.getPage(n);
        if (!alive()) return;
        const scale = width / page.getViewport({ scale: 1 }).width;
        const vp = page.getViewport({ scale: scale * dpr });
        const canvas = document.createElement('canvas');
        canvas.width = vp.width;
        canvas.height = vp.height;
        canvas.style.width = width + 'px';
        canvas.style.height = vp.height / dpr + 'px';
        body.appendChild(canvas);
        await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
      }
      if (pdf.numPages > pages && alive()) {
        body.insertAdjacentHTML('beforeend', `<p class="muted">Showing the first ${pages} pages. Download the file to see the rest.</p>`);
      }
    }
  } catch (err) {
    if (alive()) body.innerHTML = `<p class="muted">${esc(err.message || 'Preview failed.')} Use Download instead.</p>`;
  }
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-preview]');
  if (el) { e.preventDefault(); openPreview(el.dataset.preview, el.dataset.name); }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePreview(); });
