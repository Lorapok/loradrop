const AVATARS = ['🐛', '🌱', '🐱', '🐰', '🐸', '☁️'];

const els = {
  connectionSubtitle: document.getElementById('connectionSubtitle'),
  btnQr: document.getElementById('btnQr'),
  btnInstallPwa: document.getElementById('btnInstallPwa'),
  btnSound: document.getElementById('btnSound'),
  btnTheme: document.getElementById('btnTheme'),
  inputRoomCode: document.getElementById('inputRoomCode'),
  btnJoinRoom: document.getElementById('btnJoinRoom'),
  btnNewRoom: document.getElementById('btnNewRoom'),
  btnCycleAvatar: document.getElementById('btnCycleAvatar'),
  inputMyName: document.getElementById('inputMyName'),
  myOsBadge: document.getElementById('myOsBadge'),
  chkAutoReceive: document.getElementById('chkAutoReceive'),
  deviceCountPill: document.getElementById('deviceCountPill'),
  devicesList: document.getElementById('devicesList'),
  targetLabel: document.getElementById('targetLabel'),
  btnToggleSnippet: document.getElementById('btnToggleSnippet'),
  dropNest: document.getElementById('dropNest'),
  pokaStage: document.getElementById('pokaStage'),
  dropTitle: document.getElementById('dropTitle'),
  btnPickFiles: document.getElementById('btnPickFiles'),
  fileInput: document.getElementById('fileInput'),
  snippetBox: document.getElementById('snippetBox'),
  snippetInput: document.getElementById('snippetInput'),
  btnSendSnippet: document.getElementById('btnSendSnippet'),
  uploadQueue: document.getElementById('uploadQueue'),
  transfersList: document.getElementById('transfersList'),
  qrModal: document.getElementById('qrModal'),
  btnCloseQr: document.getElementById('btnCloseQr'),
  qrImageWrap: document.getElementById('qrImageWrap'),
  qrUrlText: document.getElementById('qrUrlText'),
  qrRoomBadge: document.getElementById('qrRoomBadge'),
  btnCopyUrl: document.getElementById('btnCopyUrl'),
  previewModal: document.getElementById('previewModal'),
  previewTitle: document.getElementById('previewTitle'),
  previewBody: document.getElementById('previewBody'),
  btnClosePreview: document.getElementById('btnClosePreview'),
  toastStack: document.getElementById('toastStack'),
};

function randomRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

function resolveRoomCode() {
  const q = new URLSearchParams(location.search).get('room');
  if (q) {
    const clean = q.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 20);
    if (clean) {
      localStorage.setItem('loradrop_room', clean);
      return clean;
    }
  }
  let stored = localStorage.getItem('loradrop_room');
  if (!stored) {
    stored = randomRoomCode();
    localStorage.setItem('loradrop_room', stored);
  }
  const url = new URL(location.href);
  url.searchParams.set('room', stored);
  history.replaceState(null, '', url.toString());
  return stored;
}

function detectOs() {
  const ua = navigator.userAgent || '';
  if (/Android/i.test(ua)) return 'Android';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS';
  if (/Linux/i.test(ua)) return 'Linux';
  if (/Mac/i.test(ua)) return 'macOS';
  if (/Win/i.test(ua)) return 'Windows';
  return 'Browser';
}

function getOrCreateDeviceId() {
  let id = localStorage.getItem('loradrop_device_id');
  if (!id) {
    id = crypto.randomUUID ? crypto.randomUUID() : `dev-${Math.random().toString(36).slice(2)}-${Date.now()}`;
    localStorage.setItem('loradrop_device_id', id);
  }
  return id;
}

const detectedOs = detectOs();
const state = {
  room: resolveRoomCode(),
  myId: getOrCreateDeviceId(),
  myName: localStorage.getItem('loradrop_name') || `${detectedOs} Device`,
  myOs: detectedOs,
  myAvatar: localStorage.getItem('loradrop_avatar') || (detectedOs === 'Android' ? '🐰' : '🐛'),
  soundEnabled: localStorage.getItem('loradrop_sound') !== '0',
  autoReceive: localStorage.getItem('loradrop_autorecv') !== '0',
  theme: localStorage.getItem('loradrop_theme') || 'blossom',
  selectedTargetId: 'all',
  filter: 'all',
  devices: [],
  transfers: [],
  ws: null,
  reconnectDelay: 1000,
  deferredPrompt: null,
  newTransferIds: new Set(),
};

let audioCtx = null;
function playChime(kind = 'drop') {
  if (!state.soundEnabled) return;
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    if (!audioCtx) audioCtx = new AudioContext();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const now = audioCtx.currentTime;
    const notes = kind === 'receive' ? [523.25, 659.25, 783.99] : [440, 587.33];
    notes.forEach((freq, idx) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.07);
      gain.gain.setValueAtTime(0.001, now + idx * 0.07);
      gain.gain.exponentialRampToValueAtTime(0.08, now + idx * 0.07 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.07 + 0.22);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now + idx * 0.07);
      osc.stop(now + idx * 0.07 + 0.24);
    });
  } catch {}
}

function setPokaMood(mood, revertMs = 0) {
  els.pokaStage.dataset.mood = mood;
  if (revertMs > 0) {
    setTimeout(() => {
      if (els.pokaStage.dataset.mood === mood) els.pokaStage.dataset.mood = 'idle';
    }, revertMs);
  }
}

function showToast(msg) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  els.toastStack.appendChild(el);
  setTimeout(() => el.remove(), 3600);
}

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let val = bytes;
  let u = 0;
  while (val >= 1024 && u < units.length - 1) { val /= 1024; u++; }
  return `${val < 10 && u > 0 ? val.toFixed(1) : Math.round(val)} ${units[u]}`;
}

function formatTime(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function fileIcon(mime = '', name = '', kind = 'file') {
  if (kind === 'snippet') return '📝';
  if (mime.startsWith('image/')) return '🖼️';
  if (mime.startsWith('video/')) return '🎬';
  if (mime.startsWith('audio/')) return '🎵';
  const ext = name.split('.').pop()?.toLowerCase() || '';
  if (ext === 'apk') return '🤖';
  if (['zip', 'tar', 'gz', '7z', 'rar'].includes(ext)) return '🗜️';
  if (ext === 'pdf') return '📕';
  if (['js', 'ts', 'py', 'php', 'json', 'md', 'html', 'css', 'sh'].includes(ext)) return '💻';
  return '📦';
}

function osIcon(osName = '') {
  const s = osName.toLowerCase();
  if (s === 'android') return '📱';
  if (s === 'linux') return '🐧';
  if (s === 'macos' || s === 'ios') return '🍎';
  if (s === 'windows') return '🪟';
  return '🌐';
}

function applyTheme(theme) {
  state.theme = theme;
  document.documentElement.setAttribute('data-theme', theme);
  els.btnTheme.textContent = theme === 'night' ? '☀️' : '🌙';
  localStorage.setItem('loradrop_theme', theme);
}

function switchRoom(newCode) {
  const clean = String(newCode || '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 20);
  if (!clean) return;
  state.room = clean;
  localStorage.setItem('loradrop_room', clean);
  els.inputRoomCode.value = clean;
  const url = new URL(location.href);
  url.searchParams.set('room', clean);
  history.replaceState(null, '', url.toString());
  document.cookie = `loradrop_room=${clean}; path=/; max-age=86400; SameSite=Lax`;
  state.devices = [];
  state.transfers = [];
  renderDevices();
  renderTransfers();
  connectWebSocket();
  showToast(`Joined room ${clean} ✨`);
}

function initControls() {
  applyTheme(state.theme);
  els.inputRoomCode.value = state.room;
  document.cookie = `loradrop_room=${state.room}; path=/; max-age=86400; SameSite=Lax`;
  els.inputMyName.value = state.myName;
  els.myOsBadge.textContent = state.myOs;
  els.btnCycleAvatar.textContent = state.myAvatar;
  els.chkAutoReceive.checked = state.autoReceive;
  els.btnSound.textContent = state.soundEnabled ? '🔔' : '🔕';

  els.btnJoinRoom.addEventListener('click', () => switchRoom(els.inputRoomCode.value));
  els.inputRoomCode.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') switchRoom(els.inputRoomCode.value);
  });
  els.btnNewRoom.addEventListener('click', () => switchRoom(randomRoomCode()));

  els.btnTheme.addEventListener('click', () => applyTheme(state.theme === 'night' ? 'blossom' : 'night'));
  els.btnSound.addEventListener('click', () => {
    state.soundEnabled = !state.soundEnabled;
    localStorage.setItem('loradrop_sound', state.soundEnabled ? '1' : '0');
    els.btnSound.textContent = state.soundEnabled ? '🔔' : '🔕';
    if (state.soundEnabled) playChime('drop');
  });

  els.chkAutoReceive.addEventListener('change', () => {
    state.autoReceive = els.chkAutoReceive.checked;
    localStorage.setItem('loradrop_autorecv', state.autoReceive ? '1' : '0');
  });

  els.btnCycleAvatar.addEventListener('click', () => {
    const idx = AVATARS.indexOf(state.myAvatar);
    state.myAvatar = AVATARS[(idx + 1) % AVATARS.length];
    els.btnCycleAvatar.textContent = state.myAvatar;
    localStorage.setItem('loradrop_avatar', state.myAvatar);
    sendWs({ type: 'rename', name: state.myName, avatar: state.myAvatar });
  });

  let renameTimer = null;
  els.inputMyName.addEventListener('input', () => {
    clearTimeout(renameTimer);
    renameTimer = setTimeout(() => {
      const val = els.inputMyName.value.trim();
      if (!val) return;
      state.myName = val;
      localStorage.setItem('loradrop_name', val);
      sendWs({ type: 'rename', name: val, avatar: state.myAvatar });
    }, 250);
  });

  els.btnToggleSnippet.addEventListener('click', () => {
    els.snippetBox.classList.toggle('hidden');
    if (!els.snippetBox.classList.contains('hidden')) els.snippetInput.focus();
  });

  els.btnSendSnippet.addEventListener('click', sendSnippet);

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.filter = btn.dataset.filter;
      renderTransfers();
    });
  });

  els.btnQr.addEventListener('click', openQrModal);
  els.btnCloseQr.addEventListener('click', () => els.qrModal.classList.add('hidden'));
  els.qrModal.addEventListener('click', (e) => { if (e.target === els.qrModal) els.qrModal.classList.add('hidden'); });
  els.btnCopyUrl.addEventListener('click', async () => {
    await navigator.clipboard.writeText(els.qrUrlText.textContent).catch(() => {});
    showToast('Room link copied! 📋');
  });

  els.btnClosePreview.addEventListener('click', closePreview);
  els.previewModal.addEventListener('click', (e) => { if (e.target === els.previewModal) closePreview(); });

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredPrompt = e;
    els.btnInstallPwa.classList.remove('hidden');
  });

  els.btnInstallPwa.addEventListener('click', async () => {
    if (!state.deferredPrompt) return;
    state.deferredPrompt.prompt();
    await state.deferredPrompt.userChoice;
    state.deferredPrompt = null;
    els.btnInstallPwa.classList.add('hidden');
  });
}

function sendWs(payload) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(payload));
  }
}

function connectWebSocket() {
  if (state.ws) { try { state.ws.close(); } catch {} }
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/api/ws?room=${encodeURIComponent(state.room)}`);
  state.ws = ws;

  ws.addEventListener('open', () => {
    state.reconnectDelay = 1000;
    ws.send(JSON.stringify({
      type: 'hello',
      room: state.room,
      id: state.myId,
      name: state.myName,
      os: state.myOs,
      avatar: state.myAvatar,
    }));
  });

  ws.addEventListener('message', (event) => {
    let msg;
    try { msg = JSON.parse(event.data); } catch { return; }

    if (msg.type === 'welcome') {
      state.devices = msg.devices || [];
      state.transfers = msg.transfers || [];
      ensureValidSelection();
      renderDevices();
      renderTransfers();
      updateSubtitle();
      return;
    }

    if (msg.type === 'devices:update') {
      state.devices = msg.devices || [];
      ensureValidSelection();
      renderDevices();
      updateSubtitle();
      return;
    }

    if (msg.type === 'transfer:new' && msg.transfer) {
      const t = msg.transfer;
      if (!state.transfers.some((x) => x.id === t.id)) {
        state.transfers.unshift(t);
        state.newTransferIds.add(t.id);
      }
      renderTransfers();

      const isForMe = t.senderId !== state.myId && (t.targetDeviceId === state.myId || t.targetDeviceId === 'all');
      if (isForMe) {
        playChime('receive');
        setPokaMood('happy', 1500);
        showToast(`🎁 ${t.senderName} sent ${t.filename}`);
        if (state.autoReceive && t.kind === 'file' && t.downloadUrl) triggerDownload(t);
      }
      return;
    }

    if (msg.type === 'transfer:deleted') {
      state.transfers = state.transfers.filter((t) => t.id !== msg.id);
      renderTransfers();
    }
  });

  ws.addEventListener('close', () => {
    if (state.ws !== ws) return;
    els.connectionSubtitle.textContent = 'Reconnecting to room…';
    setTimeout(() => {
      if (state.ws !== ws) return;
      state.reconnectDelay = Math.min(state.reconnectDelay * 1.5, 6000);
      connectWebSocket();
    }, state.reconnectDelay);
  });
}

function updateSubtitle() {
  const count = state.devices.length;
  els.connectionSubtitle.textContent =
    count <= 1
      ? `Room ${state.room} · Tap Pair Phone to join from Android`
      : `Room ${state.room} · ${count} devices connected`;
}

function ensureValidSelection() {
  if (state.selectedTargetId === 'all') return;
  if (!state.devices.some((d) => d.id === state.selectedTargetId)) {
    const other = state.devices.find((d) => d.id !== state.myId);
    state.selectedTargetId = other ? other.id : 'all';
  }
}

function renderDevices() {
  els.deviceCountPill.textContent = `${state.devices.length} online`;
  els.devicesList.innerHTML = '';

  const targetOptions = [
    { id: 'all', name: 'All Devices in Room', sub: `Broadcast in room ${state.room}`, avatar: '✨', isAll: true },
    ...state.devices.map((d) => ({
      id: d.id,
      name: d.name,
      sub: `${osIcon(d.os)} ${d.os}${d.id === state.myId ? ' · You' : ''}`,
      avatar: d.avatar || '🐛',
    })),
  ];

  for (const item of targetOptions) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = `device-card${state.selectedTargetId === item.id ? ' selected' : ''}`;
    card.setAttribute('role', 'option');
    card.setAttribute('aria-selected', String(state.selectedTargetId === item.id));

    const left = document.createElement('div');
    left.className = 'device-left';
    const avatar = document.createElement('div');
    avatar.className = 'device-avatar';
    avatar.textContent = item.avatar;
    const info = document.createElement('div');
    const title = document.createElement('div');
    title.className = 'device-title';
    title.textContent = item.name;
    const sub = document.createElement('div');
    sub.className = 'device-sub';
    if (!item.isAll) {
      const dot = document.createElement('span');
      dot.className = 'pulse-dot';
      sub.appendChild(dot);
    }
    const subTxt = document.createElement('span');
    subTxt.textContent = item.sub;
    sub.appendChild(subTxt);
    info.append(title, sub);
    left.append(avatar, info);
    card.appendChild(left);

    if (state.selectedTargetId === item.id) {
      const tag = document.createElement('span');
      tag.className = 'target-tag';
      tag.textContent = 'Receiver';
      card.appendChild(tag);
    }

    card.addEventListener('click', () => {
      state.selectedTargetId = item.id;
      renderDevices();
      updateTargetHeadline();
    });
    els.devicesList.appendChild(card);
  }
  updateTargetHeadline();
}

function updateTargetHeadline() {
  if (state.selectedTargetId === 'all') {
    els.targetLabel.textContent = 'All Devices';
    return;
  }
  const found = state.devices.find((d) => d.id === state.selectedTargetId);
  els.targetLabel.textContent = found ? found.name : 'All Devices';
}

function setupDropHandlers() {
  let dragDepth = 0;
  const activate = () => {
    els.dropNest.classList.add('drag-over');
    setPokaMood('excited');
    els.dropTitle.textContent = 'Poka is ready — release to drop!';
  };
  const reset = () => {
    els.dropNest.classList.remove('drag-over');
    setPokaMood('idle');
    els.dropTitle.textContent = 'Drop any file right here!';
  };

  window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; activate(); });
  window.addEventListener('dragover', (e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; });
  window.addEventListener('dragleave', (e) => { e.preventDefault(); dragDepth = Math.max(0, dragDepth - 1); if (dragDepth === 0) reset(); });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    reset();
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) enqueueFiles(files);
    else {
      const text = e.dataTransfer?.getData('text/plain');
      if (text && text.trim()) sendSnippetText(text.trim());
    }
  });

  els.dropNest.addEventListener('click', (e) => {
    if (e.target === els.btnPickFiles || els.btnPickFiles.contains(e.target)) return;
    els.fileInput.click();
  });
  els.btnPickFiles.addEventListener('click', () => els.fileInput.click());
  els.fileInput.addEventListener('change', () => {
    if (els.fileInput.files?.length) {
      enqueueFiles(els.fileInput.files);
      els.fileInput.value = '';
    }
  });

  window.addEventListener('paste', (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const files = e.clipboardData?.files;
    if (files && files.length > 0) { e.preventDefault(); enqueueFiles(files); return; }
    const text = e.clipboardData?.getData('text/plain');
    if (text && text.trim()) { e.preventDefault(); sendSnippetText(text.trim()); }
  });
}

async function enqueueFiles(fileList) {
  for (const file of Array.from(fileList)) await uploadSingleFile(file);
}

function uploadSingleFile(file) {
  return new Promise((resolve) => {
    const item = document.createElement('div');
    item.className = 'upload-item';
    const row = document.createElement('div');
    row.className = 'upload-row';
    const nameSpan = document.createElement('span');
    nameSpan.textContent = `${fileIcon(file.type, file.name)} ${file.name}`;
    const statusSpan = document.createElement('span');
    statusSpan.textContent = '0%';
    row.append(nameSpan, statusSpan);
    const track = document.createElement('div');
    track.className = 'progress-track';
    const fill = document.createElement('div');
    fill.className = 'progress-fill';
    track.appendChild(fill);
    item.append(row, track);
    els.uploadQueue.prepend(item);

    const params = new URLSearchParams({
      room: state.room,
      filename: file.name || 'drop.bin',
      targetDeviceId: state.selectedTargetId,
      senderId: state.myId,
      senderName: state.myName,
      mimeType: file.type || 'application/octet-stream',
    });

    const xhr = new XMLHttpRequest();
    const startedAt = performance.now();
    xhr.open('POST', `/api/upload?${params.toString()}`);

    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable) return;
      const pct = Math.min(100, Math.round((e.loaded / e.total) * 100));
      const sec = Math.max(0.1, (performance.now() - startedAt) / 1000);
      fill.style.width = `${pct}%`;
      statusSpan.textContent = `${pct}% · ${formatBytes(e.loaded / sec)}/s`;
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        fill.style.width = '100%';
        statusSpan.textContent = 'Delivered ✨';
        playChime('drop');
        setPokaMood('happy', 1400);
        setTimeout(() => item.remove(), 1800);
      } else {
        let errText = 'Failed';
        try { errText = JSON.parse(xhr.responseText).error || errText; } catch {}
        statusSpan.textContent = 'Too large / Error';
        showToast(errText);
      }
      resolve();
    };

    xhr.onerror = () => {
      statusSpan.textContent = 'Network error';
      showToast(`Network error sending ${file.name}`);
      resolve();
    };

    xhr.send(file);
  });
}

async function sendSnippet() {
  const text = els.snippetInput.value.trim();
  if (!text) return;
  await sendSnippetText(text);
  els.snippetInput.value = '';
}

async function sendSnippetText(text) {
  const res = await fetch(`/api/snippet?room=${encodeURIComponent(state.room)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text,
      senderId: state.myId,
      senderName: state.myName,
      targetDeviceId: state.selectedTargetId,
    }),
  });
  if (res.ok) {
    playChime('drop');
    setPokaMood('happy', 1200);
    showToast('Note sent ✨');
  } else {
    showToast('Could not send note.');
  }
}

function triggerDownload(t) {
  const a = document.createElement('a');
  a.href = t.downloadUrl;
  a.download = t.filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function renderTransfers() {
  const filtered = state.transfers.filter((t) => {
    if (state.filter === 'inbox') return t.senderId !== state.myId && (t.targetDeviceId === state.myId || t.targetDeviceId === 'all');
    if (state.filter === 'sent') return t.senderId === state.myId;
    return true;
  });

  els.transfersList.innerHTML = '';
  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.innerHTML = '<span class="empty-emoji">🌱</span><p>No parcels in this room yet. Select a device and drop any file!</p>';
    els.transfersList.appendChild(empty);
    return;
  }

  for (const t of filtered) {
    const card = document.createElement('div');
    card.className = `transfer-card${state.newTransferIds.has(t.id) ? ' is-new' : ''}`;
    const left = document.createElement('div');
    left.className = 'transfer-left';
    const badge = document.createElement('div');
    badge.className = 'file-badge';
    badge.textContent = fileIcon(t.mimeType, t.filename, t.kind);
    const meta = document.createElement('div');
    meta.className = 'transfer-meta';
    const name = document.createElement('div');
    name.className = 'transfer-name';
    name.textContent = t.filename;
    const sub = document.createElement('div');
    sub.className = 'transfer-sub';
    sub.textContent = `${formatBytes(t.size)} · ${t.senderName} → ${t.targetName} · ${formatTime(t.createdAt)}`;
    meta.append(name, sub);

    if (t.kind === 'snippet' && t.text) {
      const pre = document.createElement('div');
      pre.className = 'snippet-preview';
      pre.textContent = t.text;
      meta.appendChild(pre);
    }
    left.append(badge, meta);

    const actions = document.createElement('div');
    actions.className = 'transfer-actions';
    if (t.kind === 'snippet' && t.text) {
      const btnCopy = document.createElement('button');
      btnCopy.type = 'button';
      btnCopy.className = 'pill-btn pill-soft';
      btnCopy.textContent = 'Copy';
      btnCopy.addEventListener('click', async () => {
        await navigator.clipboard.writeText(t.text).catch(() => {});
        showToast('Copied 📋');
      });
      actions.appendChild(btnCopy);
    } else if (t.downloadUrl) {
      if (canPreview(t.mimeType)) {
        const btnPrev = document.createElement('button');
        btnPrev.type = 'button';
        btnPrev.className = 'pill-btn pill-ghost';
        btnPrev.textContent = 'Preview';
        btnPrev.addEventListener('click', () => openPreview(t));
        actions.appendChild(btnPrev);
      }
      const btnSave = document.createElement('button');
      btnSave.type = 'button';
      btnSave.className = 'pill-btn pill-primary';
      btnSave.textContent = 'Save';
      btnSave.addEventListener('click', () => triggerDownload(t));
      actions.appendChild(btnSave);
    }

    const btnDel = document.createElement('button');
    btnDel.type = 'button';
    btnDel.className = 'icon-btn';
    btnDel.title = 'Remove parcel';
    btnDel.textContent = '🗑️';
    btnDel.addEventListener('click', async () => {
      await fetch(`/api/files/${t.id}?room=${encodeURIComponent(state.room)}`, { method: 'DELETE' }).catch(() => {});
    });
    actions.appendChild(btnDel);

    card.append(left, actions);
    els.transfersList.appendChild(card);
  }
}

function canPreview(mime = '') {
  return mime.startsWith('image/') || mime.startsWith('video/') || mime.startsWith('audio/') || mime.startsWith('text/');
}

async function openPreview(t) {
  els.previewTitle.textContent = t.filename;
  els.previewBody.innerHTML = '';
  const url = `${t.downloadUrl}&inline=1`;
  if (t.mimeType.startsWith('image/')) {
    const img = document.createElement('img');
    img.src = url;
    els.previewBody.appendChild(img);
  } else if (t.mimeType.startsWith('video/')) {
    const vid = document.createElement('video');
    vid.src = url;
    vid.controls = true;
    els.previewBody.appendChild(vid);
  } else if (t.mimeType.startsWith('audio/')) {
    const aud = document.createElement('audio');
    aud.src = url;
    aud.controls = true;
    els.previewBody.appendChild(aud);
  } else {
    const pre = document.createElement('pre');
    pre.textContent = (await fetch(url).then((r) => r.text()).catch(() => 'Unavailable')).slice(0, 64000);
    els.previewBody.appendChild(pre);
  }
  els.previewModal.classList.remove('hidden');
}

function closePreview() {
  els.previewModal.classList.add('hidden');
  els.previewBody.innerHTML = '';
}

function openQrModal() {
  const joinUrl = `${location.origin}/app?room=${encodeURIComponent(state.room)}`;
  els.qrUrlText.textContent = joinUrl;
  els.qrRoomBadge.textContent = state.room;
  const img = document.createElement('img');
  img.alt = `QR code for room ${state.room}`;
  img.src = `/api/qr?text=${encodeURIComponent(joinUrl)}`;
  els.qrImageWrap.innerHTML = '';
  els.qrImageWrap.appendChild(img);
  els.qrModal.classList.remove('hidden');
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/app/sw.js', { scope: '/' }).catch(() => {});
}

initControls();
setupDropHandlers();
connectWebSocket();
