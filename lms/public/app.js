// Change the app name here (used in page titles and headers)
const APP_NAME = 'Orbit';

const $ = (id) => document.getElementById(id);
const REACTIONS = {
  like: { label: 'Like', emoji: '👍' },
  love: { label: 'Love', emoji: '❤️' },
  haha: { label: 'Haha', emoji: '😂' },
  wow: { label: 'Wow', emoji: '😮' },
  sad: { label: 'Sad', emoji: '😢' },
  celebrate: { label: 'Celebrate', emoji: '👏' }
};
const REACTION_TYPES = Object.keys(REACTIONS);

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
      <div class="brand-wrap">
        <a class="brand" href="/dashboard.html">${APP_NAME}</a>
        <a class="home-btn" href="/dashboard.html" title="Home" aria-label="Home">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"></path>
            <path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path>
          </svg>
        </a>
      </div>
      <div class="right">
        <div class="notif-wrap" id="notifWrap">
          <button class="notif-btn" id="notifBtn" aria-haspopup="true" aria-expanded="false" title="Notifications">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"></path>
              <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"></path>
            </svg>
            <span class="notif-badge" id="notifBadge" style="display:none">0</span>
          </button>
          <div class="notif-dropdown" id="notifDropdown" role="menu" aria-label="Notifications">
            <div class="notif-head">
              <strong>Notifications</strong>
              <button class="ghost small" id="notifMarkAll">Mark all as read</button>
            </div>
            <div class="notif-list" id="notifList"><p class="muted">Loading...</p></div>
          </div>
        </div>
        <div class="settings-wrap" id="settingsWrap">
          <button class="notif-btn" id="settingsBtn" aria-haspopup="true" aria-expanded="false" title="Settings">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"></path>
              <circle cx="12" cy="12" r="3"></circle>
            </svg>
          </button>
          <div class="settings-dropdown" id="settingsDropdown" role="menu" aria-label="Settings">
            <div class="settings-user">${show(user.name)}</div>
            <a href="/profile.html">Edit profile</a>
            <a href="/change-password.html">Change password</a>
            <button type="button" id="logout">Log out</button>
          </div>
        </div>
        <span class="user-name">${show(user.name)}</span>
      </div>
    </div>`;
  $('logout').onclick = async () => { await api('/api/logout', 'POST'); location.href = '/'; };

  const notifWrap = $('notifWrap');
  const notifBtn = $('notifBtn');
  const notifDropdown = $('notifDropdown');
  const notifBadge = $('notifBadge');
  const notifList = $('notifList');
  const notifMarkAll = $('notifMarkAll');

  function closeNotif() {
    notifDropdown.classList.remove('open');
    notifBtn.setAttribute('aria-expanded', 'false');
  }
  function openNotif() {
    notifDropdown.classList.add('open');
    notifBtn.setAttribute('aria-expanded', 'true');
  }

  notifBtn.onclick = (e) => {
    e.stopPropagation();
    if (notifDropdown.classList.contains('open')) closeNotif();
    else { loadNotifications(); openNotif(); }
  };
  document.addEventListener('click', (e) => {
    if (!notifWrap.contains(e.target)) closeNotif();
  });

  notifMarkAll.onclick = async (e) => {
    e.stopPropagation();
    try {
      await api('/api/notifications/read-all', 'POST');
      await loadNotifications();
    } catch (err) {}
  };

  async function loadNotifications() {
    try {
      const res = await api('/api/notifications');
      const count = Number(res.unreadCount || 0);
      if (count > 0) {
        notifBadge.textContent = count > 99 ? '99+' : String(count);
        notifBadge.style.display = 'flex';
      } else {
        notifBadge.style.display = 'none';
      }
      const items = res.notifications || [];
      let footer = '';
      if (items.length) {
        const hasRead = items.some((n) => !!n.read_at);
        if (hasRead) {
          footer = `<div class="notif-footer"><button class="ghost small" id="notifDeleteRead">Delete read notifications</button></div>`;
        }
      }
      if (!items.length) {
        notifList.innerHTML = '<p class="muted" style="padding:10px 12px">No notifications yet.</p>' + footer;
        const delRead = document.getElementById('notifDeleteRead');
        if (delRead) {
          delRead.onclick = async (ev) => {
            ev.stopPropagation();
            try { await api('/api/notifications', 'DELETE'); await loadNotifications(); } catch (err) {}
          };
        }
        return;
      }
      notifList.innerHTML = items.map((n) => {
        const unread = !n.read_at;
        const time = n.created_at ? fmt(n.created_at) : '';
        const link = n.link ? esc(n.link) : '#';
        return `
          <div class="notif-item ${unread ? 'unread' : ''}" data-id="${n.id}" data-link="${link}">
            <div class="notif-item-main">
              <div class="notif-title-row">
                <div class="notif-title">${show(n.title)}</div>
                <span class="notif-status">${unread ? 'Unread' : 'Read'}</span>
              </div>
              <div class="notif-msg">${show(n.message)}</div>
              <div class="notif-time muted">${time}</div>
            </div>
            ${unread ? '<span class="notif-dot" title="Unread"></span>' : ''}
            <button class="notif-del" data-action="delete" title="Delete notification" aria-label="Delete notification">&times;</button>
          </div>
        `;
      }).join('') + footer;
      notifList.querySelectorAll('.notif-item').forEach((el) => {
        el.onclick = async (e) => {
          if (e.target && e.target.dataset && e.target.dataset.action === 'delete') return;
          const id = el.dataset.id;
          const link = el.dataset.link && el.dataset.link !== '#' ? el.dataset.link : null;
          try {
            if (el.classList.contains('unread')) {
              await api('/api/notifications/' + id + '/read', 'POST');
            }
          } catch (err) {}
          closeNotif();
          if (link) location.href = link;
          else await loadNotifications();
        };
        const delBtn = el.querySelector('.notif-del');
        if (delBtn) {
          delBtn.onclick = async (e) => {
            e.stopPropagation();
            const id = el.dataset.id;
            try {
              await api('/api/notifications/' + id, 'DELETE');
              await loadNotifications();
            } catch (err) {}
          };
        }
      });
      const delRead = document.getElementById('notifDeleteRead');
      if (delRead) {
        delRead.onclick = async (e) => {
          e.stopPropagation();
          try { await api('/api/notifications', 'DELETE'); await loadNotifications(); } catch (err) {}
        };
      }
    } catch (err) {
      notifList.innerHTML = '<p class="muted" style="padding:10px 12px">Failed to load.</p>';
    }
  }

  // Settings menu (next to the notification bell)
  const settingsWrap = $('settingsWrap');
  const settingsBtn = $('settingsBtn');
  const settingsDropdown = $('settingsDropdown');
  function closeSettings() {
    settingsDropdown.classList.remove('open');
    settingsBtn.setAttribute('aria-expanded', 'false');
  }
  settingsBtn.onclick = (e) => {
    e.stopPropagation();
    const open = settingsDropdown.classList.toggle('open');
    settingsBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) closeNotif();
  };
  notifBtn.addEventListener('click', closeSettings);
  document.addEventListener('click', (e) => {
    if (!settingsWrap.contains(e.target)) closeSettings();
  });

  loadNotifications();
  setInterval(loadNotifications, 60000);

  return user;
}

document.querySelectorAll('.app-name').forEach((el) => (el.textContent = APP_NAME));

// Send a form that can include files (use this instead of api() when there are file inputs)
async function upload(url, fields, fileInput, method = 'POST') {
  const form = new FormData();
  for (const key in fields) form.append(key, fields[key]);
  for (const file of fileInput.files) form.append('files', file);
  const res = await fetch(url, { method, body: form });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  // Sent successfully: clear the chosen files
  fileInput.value = '';
  renderFilePicks(fileInput);
  return data;
}

// ---- Chosen files: shown under every file picker, each with a Remove button ----
const MAX_FILE_MB = 10; // keep in sync with MAX_MB in server.js

function renderFilePicks(input) {
  let box = input.nextElementSibling;
  if (!box || !box.classList.contains('file-picks')) {
    box = document.createElement('div');
    box.className = 'file-picks';
    input.insertAdjacentElement('afterend', box);
  }
  box.innerHTML = [...input.files].map((f, i) => {
    const tooBig = f.size > MAX_FILE_MB * 1024 * 1024;
    return `<div class="file-pick">
      <span class="file-pick-name">${esc(f.name)}</span>
      <span class="${tooBig ? 'file-pick-error' : 'muted'}">${fileSize(f.size)}${tooBig ? ' - too big (max ' + MAX_FILE_MB + ' MB)' : ''}</span>
      <button type="button" class="ghost small" data-remove-file="${i}">Remove</button>
    </div>`;
  }).join('');
}

document.addEventListener('change', (e) => {
  if (e.target.matches('input[type=file]')) renderFilePicks(e.target);
});

document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-remove-file]');
  if (!btn) return;
  const input = btn.closest('.file-picks').previousElementSibling;
  const remove = Number(btn.dataset.removeFile);
  const kept = new DataTransfer();
  [...input.files].forEach((f, i) => { if (i !== remove) kept.items.add(f); });
  input.files = kept.files;
  renderFilePicks(input);
});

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

// ---------- reactions ----------
function reactionState(wrap) {
  return wrap ? JSON.parse(wrap.dataset.reactions || '{"counts":{},"total":0,"myReaction":null,"top":[]}') : { counts: {}, total: 0, myReaction: null, top: [] };
}

function renderReactionControls(wrap, state) {
  if (!wrap) return;
  state.counts = state.counts || {};
  state.total = Number(state.total) || 0;
  state.myReaction = state.myReaction && REACTIONS[state.myReaction] ? state.myReaction : null;
  state.top = state.top || REACTION_TYPES.filter((t) => state.counts[t]).sort((a, b) => state.counts[b] - state.counts[a]).slice(0, 3);
  wrap.dataset.reactions = JSON.stringify(state);
  wrap.dataset.myReaction = state.myReaction || '';
  const main = wrap.querySelector('.react-main');
  if (main) {
    main.className = `ghost small react-main${state.myReaction ? ' reacted react-' + state.myReaction : ''}`;
    main.innerHTML = state.myReaction ? `<span class="react-emoji">${REACTIONS[state.myReaction].emoji}</span>${REACTIONS[state.myReaction].label}` : 'React';
  }
  const summary = wrap.querySelector('.reaction-summary');
  if (summary) {
    summary.disabled = state.total === 0;
    summary.innerHTML = state.total ? `<span class="reaction-icons">${state.top.map((t) => `<span>${REACTIONS[t].emoji}</span>`).join('')}</span><span>${state.total}</span>` : '';
  }
  wrap.querySelectorAll('.reaction-choice').forEach((btn) => btn.classList.toggle('selected', btn.dataset.type === state.myReaction));
}

function reactionWrap(data, endpoint) {
  const state = data && data.reactions ? data.reactions : { counts: {}, total: 0, myReaction: null, top: [] };
  const id = 'rx-' + Math.random().toString(36).slice(2, 9);
  requestAnimationFrame(() => renderReactionControls($(id), state));
  return `
    <div class="reaction-wrap" id="${id}" data-endpoint="${esc(endpoint)}">
      <div class="reaction-trigger">
        <button type="button" class="ghost small react-main">React</button>
        <div class="reaction-picker" role="group" aria-label="Reactions">
          ${REACTION_TYPES.map((t) => `<button type="button" class="reaction-choice" data-type="${t}" title="${REACTIONS[t].label}" aria-label="${REACTIONS[t].label}">${REACTIONS[t].emoji}</button>`).join('')}
        </div>
      </div>
      <button type="button" class="reaction-summary" aria-label="View reactions"></button>
    </div>`;
}

let reactionHoldTimer, reactionHoldFired;
let reactionHoverCloseTimer;
function openReactionPicker(wrap) {
  clearTimeout(reactionHoverCloseTimer);
  wrap.classList.remove('picker-suppress');
  document.querySelectorAll('.reaction-wrap.open').forEach((w) => w !== wrap && w.classList.remove('open'));
  wrap.classList.add('open');
}
function closeReactionPickers() { document.querySelectorAll('.reaction-wrap.open').forEach((w) => w.classList.remove('open')); }

async function applyReaction(wrap, type) {
  const endpoint = wrap.dataset.endpoint;
  const current = reactionState(wrap);
  try {
    const next = current.myReaction === type ? await api(endpoint, 'DELETE') : await api(endpoint, 'POST', { type });
    renderReactionControls(wrap, next);
  } catch (err) { alert(err.message); }
  if (document.activeElement && wrap.contains(document.activeElement)) document.activeElement.blur();
  closeReactionPickers();
  wrap.classList.add('picker-suppress');
  const trigger = wrap.querySelector('.reaction-trigger');
  if (trigger) trigger.addEventListener('pointerleave', () => wrap.classList.remove('picker-suppress'), { once: true });
}

function closeReactionModal() {
  const m = document.getElementById('reactionModal');
  if (m) m.remove();
}

async function openReactionModal(wrap) {
  closeReactionModal();
  const box = document.createElement('div');
  box.id = 'reactionModal';
  box.className = 'reaction-modal';
  box.innerHTML = `<div class="reaction-modal-card"><div class="row"><strong>Reactions</strong><button class="ghost small" id="reactionModalClose">Close</button></div><p class="muted">Loading...</p></div>`;
  document.body.appendChild(box);
  $('reactionModalClose').onclick = closeReactionModal;
  box.addEventListener('click', (e) => { if (e.target === box) closeReactionModal(); });
  try {
    const data = await api(wrap.dataset.endpoint.replace(/\/react$/, '/reactions'));
    if (!document.getElementById('reactionModal')) return;
    const tabs = ['all', ...REACTION_TYPES.filter((t) => data.counts && data.counts[t])];
    box.querySelector('.reaction-modal-card').innerHTML = `
      <div class="row"><strong>Reactions</strong><button class="ghost small" id="reactionModalClose">Close</button></div>
      <div class="reaction-tabs">${tabs.map((t, i) => `<button class="ghost small ${i ? '' : 'active'}" data-tab="${t}">${t === 'all' ? 'All ' + data.total : REACTIONS[t].emoji + ' ' + data.counts[t]}</button>`).join('')}</div>
      <div class="reaction-users">${data.users.length ? data.users.map((u) => `<div class="reaction-user" data-type="${u.type}"><span>${show(u.name)}</span><span>${REACTIONS[u.type].emoji}</span></div>`).join('') : '<p class="muted">No reactions yet.</p>'}</div>`;
    $('reactionModalClose').onclick = closeReactionModal;
    box.querySelectorAll('.reaction-tabs button').forEach((btn) => btn.onclick = () => {
      box.querySelectorAll('.reaction-tabs button').forEach((b) => b.classList.toggle('active', b === btn));
      box.querySelectorAll('.reaction-user').forEach((row) => row.style.display = btn.dataset.tab === 'all' || row.dataset.type === btn.dataset.tab ? '' : 'none');
    });
  } catch (err) { if (document.getElementById('reactionModal')) box.querySelector('.reaction-modal-card').innerHTML = `<p class="error">${esc(err.message)}</p>`; }
}

document.addEventListener('click', (e) => {
  const preview = e.target.closest('[data-preview]');
  if (preview) { e.preventDefault(); openPreview(preview.dataset.preview, preview.dataset.name); return; }
  const choice = e.target.closest('.reaction-choice');
  if (choice) { applyReaction(choice.closest('.reaction-wrap'), choice.dataset.type); return; }
  const summary = e.target.closest('.reaction-summary');
  if (summary && !summary.disabled) { openReactionModal(summary.closest('.reaction-wrap')); return; }
  const main = e.target.closest('.react-main');
  if (main) {
    const wrap = main.closest('.reaction-wrap');
    if (reactionHoldFired) { reactionHoldFired = false; return; }
    const my = wrap.dataset.myReaction;
    if (my) applyReaction(wrap, my); else openReactionPicker(wrap);
    return;
  }
  if (!e.target.closest('.reaction-wrap')) closeReactionPickers();
});

document.addEventListener('pointerdown', (e) => {
  const main = e.target.closest('.react-main');
  if (!main || e.pointerType === 'mouse') return;
  reactionHoldFired = false;
  clearTimeout(reactionHoldTimer);
  reactionHoldTimer = setTimeout(() => { reactionHoldFired = true; openReactionPicker(main.closest('.reaction-wrap')); }, 450);
});
['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => document.addEventListener(ev, () => clearTimeout(reactionHoldTimer)));

document.addEventListener('pointerover', (e) => {
  if (e.pointerType && e.pointerType !== 'mouse') return;
  if (e.target.closest('.reaction-trigger')) clearTimeout(reactionHoverCloseTimer);
});

document.addEventListener('pointerout', (e) => {
  if (e.pointerType && e.pointerType !== 'mouse') return;
  const trigger = e.target.closest('.reaction-trigger');
  if (!trigger || trigger.contains(e.relatedTarget)) return;
  const wrap = trigger.closest('.reaction-wrap');
  if (!wrap || !wrap.classList.contains('open')) return;
  clearTimeout(reactionHoverCloseTimer);
  reactionHoverCloseTimer = setTimeout(() => wrap.classList.remove('open'), 80);
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { closePreview(); closeReactionModal(); closeReactionPickers(); }
});

// Add show/hide buttons to all password fields
document.querySelectorAll('input[type="password"]').forEach(input => {
  const wrapper = document.createElement('div');
  wrapper.className = 'password-field';

  input.parentNode.insertBefore(wrapper, input);
  wrapper.appendChild(input);

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'password-toggle';
  toggle.innerHTML = '<i data-lucide="eye-off"></i>';
  toggle.setAttribute('aria-label', 'Show password');

  wrapper.appendChild(toggle);

  lucide.createIcons();

  toggle.addEventListener('click', () => {
    const isHidden = input.type === 'password';
    input.type = isHidden ? 'text' : 'password';

    toggle.innerHTML = isHidden
      ? '<i data-lucide="eye"></i>'
      : '<i data-lucide="eye-off"></i>';

    lucide.createIcons();
  });
});