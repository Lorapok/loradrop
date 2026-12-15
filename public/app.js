const AVATARS = ['🐛', '🌱', '🐱', '🐰', '🐸', '☁️'];

const els = {
  connectionSubtitle: document.getElementById('connectionSubtitle'),
  btnQr: document.getElementById('btnQr'),
  btnInstallPwa: document.getElementById('btnInstallPwa'),
  btnSound: document.getElementById('btnSound'),
  btnTheme: document.getElementById('btnTheme'),
  btnCycleAvatar: document.getElementById('btnCycleAvatar'),
  inputMyName: document.getElementById('inputMyName'),
  myOsBadge: document.getElementById('myOsBadge'),
  chkAutoReceive: document.getElementById('chkAutoReceive'),
  deviceCountPill: document.getElementById('deviceCountPill'),
  devicesList: document.getElementById('devicesList'),
  hostInboxNote: document.getElementById('hostInboxNote'),
  hostInboxPath: document.getElementById('hostInboxPath'),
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
  ifacePickerWrap: document.getElementById('ifacePickerWrap'),
  ifaceSelect: document.getElementById('ifaceSelect'),
  qrUrlText: document.getElementById('qrUrlText'),
  btnCopyUrl: document.getElementById('btnCopyUrl'),
  pinModal: document.getElementById('pinModal'),
  pinForm: document.getElementById('pinForm'),
  pinInput: document.getElementById('pinInput'),
  pinError: document.getElementById('pinError'),
  previewModal: document.getElementById('previewModal'),
  previewTitle: document.getElementById('previewTitle'),
  previewBody: document.getElementById('previewBody'),
  btnClosePreview: document.getElementById('btnClosePreview'),
  toastStack: document.getElementById('toastStack'),
};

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
    id = (crypto.randomUUID ? crypto.randomUUID() : `dev-${Math.random().toString(36).slice(2)}-${Date.now()}`);
    localStorage.setItem('loradrop_device_id', id);
  }
  return id;
}

const detectedOs = detectOs();
const state = {
  myId: getOrCreateDeviceId(),
  myName: localStorage.getItem('loradrop_name') || `${detectedOs} Device`,
  myOs: detectedOs,
  myAvatar: localStorage.getItem('loradrop_avatar') || (detectedOs === 'Android' ? '🐰' : '🐛'),
  pin: new URLSearchParams(location.search).get('pin') || sessionStorage.getItem('loradrop_pin') || '',
  soundEnabled: localStorage.getItem('loradrop_sound') !== '0',
  autoReceive: localStorage.getItem('loradrop_autorecv') !== '0',
  theme: localStorage.getItem('loradrop_theme') || 'blossom',
  selectedTargetId: localStorage.getItem('loradrop_target') || 'all',
  filter: 'all',
  devices: [],
  transfers: [],
  serverInfo: null,
  ws: null,
  pingTimer: null,
  rttMs: null,
  reconnectDelay: 1000,
  deferredPrompt: null,
  newTransferIds: new Set(),
  speedsById: new Map(),
};

/* ---------- Sensory Audio & Visual Helpers ---------- */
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
  } catch {
    // Audio optional
  }
}

function setPokaMood(mood, revertMs = 0) {
  els.pokaStage.dataset.mood = mood;
  if (revertMs > 0) {
    setTimeout(() => {
      if (els.pokaStage.dataset.mood === mood) {
        els.pokaStage.dataset.mood = 'idle';
      }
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
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let u = 0;
  while (val >= 1024 && u < units.length - 1) {
    val /= 1024;
    u++;
  }
  return `${val < 10 && u > 0 ? val.toFixed(1) : Math.round(val)} ${units[u]}`;
}

function formatSpeed(bytesPerSec) {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 B/s';
  const mbps = (bytesPerSec * 8) / 1_000_000;
  const mbpsStr = mbps >= 10 ? `${Math.round(mbps)} Mbps` : `${mbps.toFixed(1)} Mbps`;
  return `${formatBytes(bytesPerSec)}/s (${mbpsStr})`;
}

function createSpeedTracker() {
  const startedAt = performance.now();
  let lastAt = startedAt;
  let lastBytes = 0;
  let emaBps = 0;
  return {
    sample(loadedBytes) {
      const now = performance.now();
      const dt = (now - lastAt) / 1000;
      const db = loadedBytes - lastBytes;
      if (dt >= 0.06 && db >= 0) {
        const inst = db / dt;
        emaBps = emaBps === 0 ? inst : emaBps * 0.65 + inst * 0.35;
        lastAt = now;
        lastBytes = loadedBytes;
      }
      const totalSec = Math.max(0.005, (now - startedAt) / 1000);
      return emaBps > 0 ? emaBps : loadedBytes / totalSec;
    },
    finish(totalBytes) {
      const totalSec = Math.max(0.004, (performance.now() - startedAt) / 1000);
      return totalBytes / totalSec;
    },
  };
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

/* ---------- Theme & Settings Init ---------- */
function applyTheme(theme) {
  state.theme = theme;
  document.documentElement.setAttribute('data-theme', theme);
  els.btnTheme.textContent = theme === 'night' ? '☀️' : '🌙';
  localStorage.setItem('loradrop_theme', theme);
}

function initControls() {
  applyTheme(state.theme);
  els.inputMyName.value = state.myName;
  els.myOsBadge.textContent = state.myOs;
  els.btnCycleAvatar.textContent = state.myAvatar;
  els.chkAutoReceive.checked = state.autoReceive;
  els.btnSound.textContent = state.soundEnabled ? '🔔' : '🔕';
  els.btnSound.setAttribute('aria-pressed', String(state.soundEnabled));

  els.btnTheme.addEventListener('click', () => {
    applyTheme(state.theme === 'night' ? 'blossom' : 'night');
  });

  els.btnSound.addEventListener('click', () => {
    state.soundEnabled = !state.soundEnabled;
    localStorage.setItem('loradrop_sound', state.soundEnabled ? '1' : '0');
    els.btnSound.textContent = state.soundEnabled ? '🔔' : '🔕';
    els.btnSound.setAttribute('aria-pressed', String(state.soundEnabled));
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
    if (!els.snippetBox.classList.contains('hidden')) {
      els.snippetInput.focus();
    }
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

  // QR Modal
  els.btnQr.addEventListener('click', openQrModal);
  els.btnCloseQr.addEventListener('click', () => els.qrModal.classList.add('hidden'));
  els.qrModal.addEventListener('click', (e) => {
    if (e.target === els.qrModal) els.qrModal.classList.add('hidden');
  });
  els.ifaceSelect.addEventListener('change', () => updateQrDisplay(els.ifaceSelect.value));
  els.btnCopyUrl.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(els.qrUrlText.textContent);
      showToast('Link copied! 📋');
    } catch {
      showToast('Copy from the URL box above.');
    }
  });

  // Preview Modal
  els.btnClosePreview.addEventListener('click', closePreview);
  els.previewModal.addEventListener('click', (e) => {
    if (e.target === els.previewModal) closePreview();
  });

  // PIN Form
  els.pinForm.addEventListener('submit', (e) => {
    e.preventDefault();
    state.pin = els.pinInput.value.trim();
    sessionStorage.setItem('loradrop_pin', state.pin);
    els.pinError.classList.add('hidden');
    els.pinModal.classList.add('hidden');
    connectWebSocket();
  });

  // PWA Install Prompt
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

/* ---------- WebSocket & Server Info ---------- */
async function loadServerInfo() {
  try {
    const res = await fetch('/api/info');
    state.serverInfo = await res.json();
    if (state.serverInfo.hostInboxDir) {
      els.hostInboxPath.textContent = state.serverInfo.hostInboxDir;
      els.hostInboxNote.classList.remove('hidden');
    }
    if (state.serverInfo.pinRequired && !state.pin) {
      els.pinModal.classList.remove('hidden');
    }
  } catch {
    // Will retry via WS
  }
}

function sendWs(payload) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(payload));
  }
}

function connectWebSocket() {
  clearInterval(state.pingTimer);
  if (state.ws) {
    try { state.ws.close(); } catch {}
  }
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${proto}//${location.host}/ws`;
  const ws = new WebSocket(wsUrl);
  state.ws = ws;

  ws.addEventListener('open', () => {
    state.reconnectDelay = 1000;
    ws.send(JSON.stringify({
      type: 'hello',
      id: state.myId,
      name: state.myName,
      os: state.myOs,
      avatar: state.myAvatar,
      pin: state.pin,
    }));
    ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
    state.pingTimer = setInterval(() => sendWs({ type: 'ping', ts: Date.now() }), 10000);
  });

  ws.addEventListener('message', (event) => {
    let msg;
    try { msg = JSON.parse(event.data); } catch { return; }

    if (msg.type === 'pong' && msg.ts) {
      state.rttMs = Math.max(1, Date.now() - Number(msg.ts));
      updateSubtitle();
      return;
    }

    if (msg.type === 'auth:error') {
      els.pinError.classList.remove('hidden');
      els.pinModal.classList.remove('hidden');
      return;
    }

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

      const isForMe =
        t.senderId !== state.myId &&
        (t.targetDeviceId === state.myId || t.targetDeviceId === 'all');

      if (isForMe) {
        playChime('receive');
        setPokaMood('happy', 1500);
        showToast(`🎁 ${t.senderName} sent ${t.filename}`);
        if (state.autoReceive && t.kind === 'file' && t.downloadUrl) {
          triggerDownload(t);
        }
      }
      return;
    }

    if (msg.type === 'transfer:deleted') {
      state.transfers = state.transfers.filter((t) => t.id !== msg.id);
      renderTransfers();
    }
  });

  ws.addEventListener('close', () => {
    clearInterval(state.pingTimer);
    els.connectionSubtitle.textContent = 'Reconnecting to nest…';
    setTimeout(() => {
      state.reconnectDelay = Math.min(state.reconnectDelay * 1.5, 6000);
      connectWebSocket();
    }, state.reconnectDelay);
  });
}

function updateSubtitle() {
  const count = state.devices.length;
  const rtt = state.rttMs ? ` · ${state.rttMs} ms` : '';
  els.connectionSubtitle.textContent =
    count <= 1
      ? `Local LAN ready${rtt} · Open Pair Phone to connect Android`
      : `Local LAN active · ${count} devices connected${rtt}`;
}

function ensureValidSelection() {
  if (state.selectedTargetId === 'all' || state.selectedTargetId === 'host-folder') return;
  const stillOnline = state.devices.some((d) => d.id === state.selectedTargetId);
  if (!stillOnline) {
    const other = state.devices.find((d) => d.id !== state.myId);
    state.selectedTargetId = other ? other.id : 'all';
  }
}

/* ---------- Device Radar Rendering ---------- */
function renderDevices() {
  els.deviceCountPill.textContent = `${state.devices.length} online`;
  els.devicesList.innerHTML = '';

  const targetOptions = [
    {
      id: 'all',
      name: 'All Connected Devices',
      sub: 'Broadcast to everyone in this nest',
      avatar: '✨',
      isAll: true,
    },
    ...state.devices.map((d) => ({
      id: d.id,
      name: d.name,
      sub: `${osIcon(d.os)} ${d.os}${d.isHost ? ' · Host' : ''}${d.id === state.myId ? ' · You' : ''}`,
      avatar: d.avatar || '🐛',
      isHost: d.isHost,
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
      localStorage.setItem('loradrop_target', item.id);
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

/* ---------- Drag & Drop / Upload Streaming ---------- */
function setupDropHandlers() {
  let dragDepth = 0;

  const activateDrag = () => {
    els.dropNest.classList.add('drag-over');
    setPokaMood('excited');
    els.dropTitle.textContent = 'Poka is ready — release to drop!';
  };

  const resetDrag = () => {
    els.dropNest.classList.remove('drag-over');
    setPokaMood('idle');
    els.dropTitle.textContent = 'Drop any file right here!';
  };

  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    activateDrag();
  });

  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });

  window.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) resetDrag();
  });

  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    resetDrag();
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) {
      enqueueFiles(files);
    } else {
      const text = e.dataTransfer?.getData('text/plain');
      if (text && text.trim()) {
        sendSnippetText(text.trim());
      }
    }
  });

  els.dropNest.addEventListener('click', (e) => {
    if (e.target === els.btnPickFiles || els.btnPickFiles.contains(e.target)) return;
    els.fileInput.click();
  });

  els.btnPickFiles.addEventListener('click', () => els.fileInput.click());

  els.dropNest.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      els.fileInput.click();
    }
  });

  els.fileInput.addEventListener('change', () => {
    if (els.fileInput.files && els.fileInput.files.length > 0) {
      enqueueFiles(els.fileInput.files);
      els.fileInput.value = '';
    }
  });

  window.addEventListener('paste', (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const files = e.clipboardData?.files;
    if (files && files.length > 0) {
      e.preventDefault();
      enqueueFiles(files);
      return;
    }
    const text = e.clipboardData?.getData('text/plain');
    if (text && text.trim()) {
      e.preventDefault();
      sendSnippetText(text.trim());
    }
  });
}

async function enqueueFiles(fileList) {
  const files = Array.from(fileList);
  for (const file of files) {
    await uploadSingleFile(file);
  }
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
      filename: file.name || 'drop.bin',
      targetDeviceId: state.selectedTargetId,
      senderId: state.myId,
      senderName: state.myName,
      mimeType: file.type || 'application/octet-stream',
    });
    if (state.pin) params.set('pin', state.pin);

    const xhr = new XMLHttpRequest();
    const tracker = createSpeedTracker();
    xhr.open('POST', `/api/upload?${params.toString()}`);

    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable) return;
      const pct = Math.min(100, Math.round((e.loaded / e.total) * 100));
      const bps = tracker.sample(e.loaded);
      fill.style.width = `${pct}%`;
      statusSpan.textContent = `⚡ ${pct}% · ${formatSpeed(bps)}`;
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        const finalBps = tracker.finish(file.size);
        const speedText = formatSpeed(finalBps);
        try {
          const { transfer } = JSON.parse(xhr.responseText);
          if (transfer?.id) {
            state.speedsById.set(transfer.id, speedText);
            renderTransfers();
          }
        } catch {}
        fill.style.width = '100%';
        statusSpan.textContent = `⚡ LAN · ${speedText}`;
        playChime('drop');
        setPokaMood('happy', 1400);
        setTimeout(() => item.remove(), 4200);
      } else {
        statusSpan.textContent = 'Failed';
        showToast(`Upload failed for ${file.name}`);
      }
      resolve();
    };

    xhr.onerror = () => {
      statusSpan.textContent = 'Network error';
      showToast(`Connection error sending ${file.name}`);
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
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (state.pin) headers['x-loradrop-pin'] = state.pin;
    const res = await fetch('/api/snippet', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        text,
        senderId: state.myId,
        senderName: state.myName,
        targetDeviceId: state.selectedTargetId,
      }),
    });
    if (!res.ok) throw new Error('Failed');
    playChime('drop');
    setPokaMood('happy', 1200);
    showToast('Note sent ✨');
  } catch {
    showToast('Could not send note.');
  }
}

/* ---------- Transfers Tray & Actions ---------- */
function triggerDownload(transfer) {
  const url = withPin(transfer.downloadUrl);
  const a = document.createElement('a');
  a.href = url;
  a.download = transfer.filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function withPin(url) {
  if (!state.pin) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}pin=${encodeURIComponent(state.pin)}`;
}

function renderTransfers() {
  const filtered = state.transfers.filter((t) => {
    if (state.filter === 'inbox') {
      return t.senderId !== state.myId && (t.targetDeviceId === state.myId || t.targetDeviceId === 'all');
    }
    if (state.filter === 'sent') {
      return t.senderId === state.myId;
    }
    return true;
  });

  els.transfersList.innerHTML = '';
  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.innerHTML = '<span class="empty-emoji">🌱</span><p>No parcels here yet. Select a device and drop any file!</p>';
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
    const speedPart = state.speedsById.get(t.id) ? ` · ${state.speedsById.get(t.id)}` : '';
    const hostNote = t.hostSavedPath ? ' · Saved to Linux Inbox' : '';
    sub.textContent = `${formatBytes(t.size)}${speedPart} · ⚡ Local LAN · ${t.senderName} → ${t.targetName} · ${formatTime(t.createdAt)}${hostNote}`;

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
        showToast('Copied to clipboard 📋');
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
      const headers = state.pin ? { 'x-loradrop-pin': state.pin } : {};
      await fetch(`/api/files/${t.id}`, { method: 'DELETE', headers }).catch(() => {});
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
  const url = withPin(`${t.downloadUrl}?inline=1`);

  if (t.mimeType.startsWith('image/')) {
    const img = document.createElement('img');
    img.src = url;
    img.alt = t.filename;
    els.previewBody.appendChild(img);
  } else if (t.mimeType.startsWith('video/')) {
    const vid = document.createElement('video');
    vid.src = url;
    vid.controls = true;
    vid.autoplay = true;
    els.previewBody.appendChild(vid);
  } else if (t.mimeType.startsWith('audio/')) {
    const aud = document.createElement('audio');
    aud.src = url;
    aud.controls = true;
    els.previewBody.appendChild(aud);
  } else {
    const pre = document.createElement('pre');
    const txt = await fetch(url).then((r) => r.text()).catch(() => 'Could not load preview.');
    pre.textContent = txt.slice(0, 64000);
    els.previewBody.appendChild(pre);
  }

  els.previewModal.classList.remove('hidden');
}

function closePreview() {
  els.previewModal.classList.add('hidden');
  els.previewBody.innerHTML = '';
}

/* ---------- QR Pairing Modal ---------- */
async function openQrModal() {
  await loadServerInfo();
  const info = state.serverInfo;
  const addrs = info?.addresses || [];
  els.ifaceSelect.innerHTML = '';

  if (addrs.length > 0) {
    addrs.forEach((a) => {
      const opt = document.createElement('option');
      const proto = info.protocol || 'http';
      const url = `${proto}://${a.address}:${info.port}${state.pin ? `/?pin=${encodeURIComponent(state.pin)}` : '/'}`;
      opt.value = url;
      opt.textContent = `${a.address} (${a.iface}${a.virtual ? ' · virtual' : ''})`;
      els.ifaceSelect.appendChild(opt);
    });
    els.ifacePickerWrap.classList.toggle('hidden', addrs.length <= 1);
    updateQrDisplay(els.ifaceSelect.value);
  } else {
    els.ifacePickerWrap.classList.add('hidden');
    updateQrDisplay(location.origin + '/');
  }

  els.qrModal.classList.remove('hidden');
}

function updateQrDisplay(url) {
  els.qrUrlText.textContent = url;
  const img = document.createElement('img');
  img.alt = `QR code for ${url}`;
  img.src = `/api/qr?text=${encodeURIComponent(url)}`;
  els.qrImageWrap.innerHTML = '';
  els.qrImageWrap.appendChild(img);
}

/* ---------- Boot ---------- */
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

initControls();
setupDropHandlers();
await loadServerInfo();
connectWebSocket();

if (new URLSearchParams(location.search).get('shared') === '1') {
  showToast('Shared file added to LoraDrop! ✨');
}
