const AVATARS = ['🐛', '🌱', '🐱', '🐰', '🐸', '☁️'];
const P2P_CHUNK_BYTES = 64 * 1024;
const P2P_BUFFER_LIMIT = 512 * 1024;
const MAX_RELAY_BYTES = 25 * 1024 * 1024;
const RTC_CONFIG = {
  iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }],
};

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
  pingTimer: null,
  rttMs: null,
  reconnectDelay: 1000,
  deferredPrompt: null,
  newTransferIds: new Set(),
  speedsById: new Map(), // transferId -> { speedText, modeLabel }
  p2pPeers: new Map(), // peerId -> { pc, dc, readyPromise, incoming }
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

function applyTheme(theme) {
  state.theme = theme;
  document.documentElement.setAttribute('data-theme', theme);
  els.btnTheme.textContent = theme === 'night' ? '☀️' : '🌙';
  localStorage.setItem('loradrop_theme', theme);
}

function closeAllP2P() {
  for (const peer of state.p2pPeers.values()) {
    try { peer.dc?.close(); } catch {}
    try { peer.pc?.close(); } catch {}
  }
  state.p2pPeers.clear();
}

function switchRoom(newCode) {
  const clean = String(newCode || '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 20);
  if (!clean) return;
  closeAllP2P();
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
  els.inputRoomCode.addEventListener('keydown', (e) => { if (e.key === 'Enter') switchRoom(els.inputRoomCode.value); });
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
  clearInterval(state.pingTimer);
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
    ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
    state.pingTimer = setInterval(() => sendWs({ type: 'ping', ts: Date.now() }), 10000);
  });

  ws.addEventListener('message', async (event) => {
    let msg;
    try { msg = JSON.parse(event.data); } catch { return; }

    if (msg.type === 'pong' && msg.ts) {
      state.rttMs = Math.max(1, Date.now() - Number(msg.ts));
      updateSubtitle();
      return;
    }

    if (msg.type === 'welcome') {
      state.devices = msg.devices || [];
      const relayTransfers = (msg.transfers || []).map((t) => ({ ...t, modeLabel: '☁️ Cloud Relay' }));
      const p2pOnly = state.transfers.filter((t) => t.isP2P);
      state.transfers = [...p2pOnly, ...relayTransfers];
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

    if (msg.type === 'rtc:signal' && msg.from && msg.signal) {
      await handleRtcSignal(msg.from, msg.signal);
      return;
    }

    if (msg.type === 'transfer:new' && msg.transfer) {
      const t = { ...msg.transfer, modeLabel: '☁️ Cloud Relay' };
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
        if (state.autoReceive && t.kind === 'file' && t.downloadUrl) {
          await downloadWithSpeed(t, true);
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
  const rtt = state.rttMs ? ` · ${state.rttMs} ms` : '';
  els.connectionSubtitle.textContent =
    count <= 1
      ? `Room ${state.room} · Tap Pair Phone to join from Android${rtt}`
      : `Room ${state.room} · ${count} devices connected${rtt}`;
}

function ensureValidSelection() {
  if (state.selectedTargetId === 'all') return;
  if (!state.devices.some((d) => d.id === state.selectedTargetId)) {
    const other = state.devices.find((d) => d.id !== state.myId);
    state.selectedTargetId = other ? other.id : 'all';
  }
}

/* ---------- WebRTC Direct LAN P2P ---------- */
function getOrCreatePeer(peerId, isInitiator) {
  let peer = state.p2pPeers.get(peerId);
  if (peer && peer.pc.connectionState !== 'failed' && peer.pc.connectionState !== 'closed') {
    return peer;
  }

  const pc = new RTCPeerConnection(RTC_CONFIG);
  let resolveReady;
  const readyPromise = new Promise((res) => { resolveReady = res; });

  peer = {
    pc,
    dc: null,
    readyPromise,
    resolveReady,
    incoming: null,
    pendingCandidates: [],
  };
  state.p2pPeers.set(peerId, peer);

  const wireDataChannel = (dc) => {
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = P2P_BUFFER_LIMIT;
    peer.dc = dc;

    dc.onopen = () => {
      peer.resolveReady(true);
    };
    dc.onclose = () => {
      peer.resolveReady(false);
      state.p2pPeers.delete(peerId);
    };
    dc.onerror = () => {
      peer.resolveReady(false);
    };
    dc.onmessage = (ev) => handleP2PMessage(peer, ev.data);
  };

  pc.onicecandidate = (ev) => {
    if (ev.candidate) {
      sendWs({ type: 'rtc:signal', to: peerId, signal: { candidate: ev.candidate } });
    }
  };

  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
      peer.resolveReady(false);
      state.p2pPeers.delete(peerId);
    }
  };

  if (isInitiator) {
    const dc = pc.createDataChannel('loradrop', { ordered: true });
    wireDataChannel(dc);
  } else {
    pc.ondatachannel = (ev) => wireDataChannel(ev.channel);
  }

  return peer;
}

async function handleRtcSignal(fromId, signal) {
  try {
    if (signal.sdp) {
      const peer = getOrCreatePeer(fromId, false);
      await peer.pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
      for (const c of peer.pendingCandidates) {
        await peer.pc.addIceCandidate(c).catch(() => {});
      }
      peer.pendingCandidates = [];

      if (signal.sdp.type === 'offer') {
        const answer = await peer.pc.createAnswer();
        await peer.pc.setLocalDescription(answer);
        sendWs({ type: 'rtc:signal', to: fromId, signal: { sdp: peer.pc.localDescription } });
      }
    } else if (signal.candidate) {
      const peer = state.p2pPeers.get(fromId);
      if (!peer) return;
      const cand = new RTCIceCandidate(signal.candidate);
      if (peer.pc.remoteDescription) {
        await peer.pc.addIceCandidate(cand).catch(() => {});
      } else {
        peer.pendingCandidates.push(cand);
      }
    }
  } catch {
    // Fallback to cloud relay seamlessly
  }
}

async function ensureP2PChannel(peerId, timeoutMs = 2500) {
  if (typeof RTCPeerConnection === 'undefined') return null;
  const existing = state.p2pPeers.get(peerId);
  if (existing?.dc?.readyState === 'open') return existing;

  const peer = getOrCreatePeer(peerId, true);
  try {
    const offer = await peer.pc.createOffer();
    await peer.pc.setLocalDescription(offer);
    sendWs({ type: 'rtc:signal', to: peerId, signal: { sdp: peer.pc.localDescription } });
  } catch {
    return null;
  }

  const ok = await Promise.race([
    peer.readyPromise,
    new Promise((res) => setTimeout(() => res(false), timeoutMs)),
  ]);
  return ok && peer.dc?.readyState === 'open' ? peer : null;
}

function handleP2PMessage(peer, data) {
  if (typeof data === 'string') {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }

    if (msg.kind === 'file-start') {
      peer.incoming = {
        meta: msg,
        chunks: [],
        received: 0,
        tracker: createSpeedTracker(),
      };
      return;
    }

    if (msg.kind === 'file-end' && peer.incoming && peer.incoming.meta.id === msg.id) {
      const inc = peer.incoming;
      peer.incoming = null;
      const bps = inc.tracker.finish(inc.received);
      const blob = new Blob(inc.chunks, { type: inc.meta.mimeType || 'application/octet-stream' });
      const blobUrl = URL.createObjectURL(blob);
      const speedText = formatSpeed(bps);

      const record = {
        id: inc.meta.id,
        kind: 'file',
        isP2P: true,
        modeLabel: '⚡ Direct LAN P2P',
        filename: inc.meta.filename,
        size: inc.received,
        mimeType: inc.meta.mimeType || 'application/octet-stream',
        senderId: inc.meta.senderId,
        senderName: inc.meta.senderName,
        targetDeviceId: inc.meta.targetDeviceId,
        targetName: inc.meta.targetName,
        createdAt: Date.now(),
        downloadUrl: blobUrl,
      };
      state.speedsById.set(record.id, { speedText, modeLabel: record.modeLabel });
      state.transfers.unshift(record);
      state.newTransferIds.add(record.id);
      renderTransfers();

      playChime('receive');
      setPokaMood('happy', 1500);
      showToast(`⚡ ${record.senderName} sent ${record.filename} (${speedText})`);
      if (state.autoReceive) {
        triggerBlobDownload(blobUrl, record.filename);
      }
    }
    return;
  }

  if (peer.incoming && data instanceof ArrayBuffer) {
    peer.incoming.chunks.push(data);
    peer.incoming.received += data.byteLength;
    peer.incoming.tracker.sample(peer.incoming.received);
  }
}

/* ---------- Device Radar ---------- */
function renderDevices() {
  els.deviceCountPill.textContent = `${state.devices.length} online`;
  els.devicesList.innerHTML = '';

  const targetOptions = [
    { id: 'all', name: 'All Devices in Room', sub: `Cloud Relay broadcast (${state.room})`, avatar: '✨', isAll: true },
    ...state.devices.map((d) => ({
      id: d.id,
      name: d.name,
      sub: `${osIcon(d.os)} ${d.os}${d.id === state.myId ? ' · You' : ' · Direct P2P Ready'}`,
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

/* ---------- Drag & Drop + Uploads ---------- */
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

function createProgressCard(file) {
  const item = document.createElement('div');
  item.className = 'upload-item';
  const row = document.createElement('div');
  row.className = 'upload-row';
  const nameSpan = document.createElement('span');
  nameSpan.textContent = `${fileIcon(file.type, file.name)} ${file.name} (${formatBytes(file.size)})`;
  const statusSpan = document.createElement('span');
  statusSpan.textContent = 'Connecting…';
  row.append(nameSpan, statusSpan);
  const track = document.createElement('div');
  track.className = 'progress-track';
  const fill = document.createElement('div');
  fill.className = 'progress-fill';
  track.appendChild(fill);
  item.append(row, track);
  els.uploadQueue.prepend(item);
  return { item, statusSpan, fill };
}

async function enqueueFiles(fileList) {
  for (const file of Array.from(fileList)) {
    await sendFileAuto(file);
  }
}

async function sendFileAuto(file) {
  const targetIsSpecificPeer = state.selectedTargetId !== 'all' && state.selectedTargetId !== state.myId;
  const ui = createProgressCard(file);

  if (targetIsSpecificPeer) {
    ui.statusSpan.textContent = 'Connecting Direct Wi-Fi P2P…';
    const peer = await ensureP2PChannel(state.selectedTargetId, 2500);
    if (peer) {
      const ok = await sendViaP2P(peer, file, ui);
      if (ok) return;
    }
  }

  if (file.size > MAX_RELAY_BYTES) {
    ui.statusSpan.textContent = 'Needs local app (>25 MB)';
    showToast('File >25 MB and direct P2P unavailable — use local Desktop LAN app for unlimited size!');
    return;
  }

  await uploadViaCloudRelay(file, ui);
}

async function sendViaP2P(peer, file, ui) {
  try {
    const dc = peer.dc;
    const targetName = els.targetLabel.textContent || 'Selected Device';
    const id = crypto.randomUUID ? crypto.randomUUID() : `p2p-${Date.now()}`;
    const tracker = createSpeedTracker();

    dc.send(JSON.stringify({
      kind: 'file-start',
      id,
      filename: file.name || 'drop.bin',
      size: file.size,
      mimeType: file.type || 'application/octet-stream',
      senderId: state.myId,
      senderName: state.myName,
      targetDeviceId: state.selectedTargetId,
      targetName,
    }));

    let offset = 0;
    while (offset < file.size) {
      if (dc.readyState !== 'open') return false;
      if (dc.bufferedAmount > P2P_BUFFER_LIMIT) {
        await new Promise((res) => {
          const onLow = () => { dc.removeEventListener('bufferedamountlow', onLow); res(); };
          dc.addEventListener('bufferedamountlow', onLow);
          setTimeout(onLow, 150);
        });
      }
      const chunk = await file.slice(offset, offset + P2P_CHUNK_BYTES).arrayBuffer();
      dc.send(chunk);
      offset += chunk.byteLength;
      const pct = Math.min(100, Math.round((offset / Math.max(1, file.size)) * 100));
      const bps = tracker.sample(offset);
      ui.fill.style.width = `${pct}%`;
      ui.statusSpan.textContent = `⚡ P2P ${pct}% · ${formatSpeed(bps)}`;
    }

    dc.send(JSON.stringify({ kind: 'file-end', id }));
    const finalBps = tracker.finish(file.size);
    const speedText = formatSpeed(finalBps);

    ui.fill.style.width = '100%';
    ui.statusSpan.textContent = `⚡ Direct P2P · ${speedText}`;
    setTimeout(() => ui.item.remove(), 4200);

    const record = {
      id,
      kind: 'file',
      isP2P: true,
      modeLabel: '⚡ Direct LAN P2P',
      filename: file.name || 'drop.bin',
      size: file.size,
      mimeType: file.type || 'application/octet-stream',
      senderId: state.myId,
      senderName: state.myName,
      targetDeviceId: state.selectedTargetId,
      targetName,
      createdAt: Date.now(),
      downloadUrl: URL.createObjectURL(file),
    };
    state.speedsById.set(id, { speedText, modeLabel: record.modeLabel });
    state.transfers.unshift(record);
    renderTransfers();

    playChime('drop');
    setPokaMood('happy', 1400);
    return true;
  } catch {
    return false;
  }
}

function uploadViaCloudRelay(file, ui) {
  return new Promise((resolve) => {
    const params = new URLSearchParams({
      room: state.room,
      filename: file.name || 'drop.bin',
      targetDeviceId: state.selectedTargetId,
      senderId: state.myId,
      senderName: state.myName,
      mimeType: file.type || 'application/octet-stream',
    });

    const xhr = new XMLHttpRequest();
    const tracker = createSpeedTracker();
    xhr.open('POST', `/api/upload?${params.toString()}`);

    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable) return;
      const pct = Math.min(100, Math.round((e.loaded / e.total) * 100));
      const bps = tracker.sample(e.loaded);
      ui.fill.style.width = `${pct}%`;
      ui.statusSpan.textContent = `☁️ ${pct}% · ${formatSpeed(bps)}`;
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        const finalBps = tracker.finish(file.size);
        const speedText = formatSpeed(finalBps);
        try {
          const { transfer } = JSON.parse(xhr.responseText);
          if (transfer?.id) {
            state.speedsById.set(transfer.id, { speedText, modeLabel: '☁️ Cloud Relay' });
            renderTransfers();
          }
        } catch {}
        ui.fill.style.width = '100%';
        ui.statusSpan.textContent = `☁️ Relay · ${speedText}`;
        playChime('drop');
        setPokaMood('happy', 1400);
        setTimeout(() => ui.item.remove(), 4200);
      } else {
        let errText = 'Failed';
        try { errText = JSON.parse(xhr.responseText).error || errText; } catch {}
        ui.statusSpan.textContent = 'Error';
        showToast(errText);
      }
      resolve();
    };

    xhr.onerror = () => {
      ui.statusSpan.textContent = 'Network error';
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

function triggerBlobDownload(href, filename) {
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function downloadWithSpeed(t, silent = false) {
  if (t.isP2P && t.downloadUrl) {
    triggerBlobDownload(t.downloadUrl, t.filename);
    return;
  }
  const tracker = createSpeedTracker();
  try {
    const res = await fetch(t.downloadUrl);
    if (!res.ok || !res.body) {
      triggerBlobDownload(t.downloadUrl, t.filename);
      return;
    }
    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      tracker.sample(received);
    }
    const finalBps = tracker.finish(received);
    const speedText = formatSpeed(finalBps);
    state.speedsById.set(t.id, { speedText, modeLabel: t.modeLabel || '☁️ Cloud Relay' });
    renderTransfers();
    if (!silent) showToast(`Saved ${t.filename} · ${speedText}`);
    const blobUrl = URL.createObjectURL(new Blob(chunks, { type: t.mimeType || 'application/octet-stream' }));
    triggerBlobDownload(blobUrl, t.filename);
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
  } catch {
    triggerBlobDownload(t.downloadUrl, t.filename);
  }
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
    const speedInfo = state.speedsById.get(t.id);
    const modeTag = speedInfo?.modeLabel || t.modeLabel || '☁️ Cloud Relay';
    const speedPart = speedInfo?.speedText ? ` · ${speedInfo.speedText}` : '';
    sub.textContent = `${formatBytes(t.size)}${speedPart} · ${modeTag} · ${t.senderName} → ${t.targetName} · ${formatTime(t.createdAt)}`;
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
      btnSave.addEventListener('click', () => downloadWithSpeed(t, false));
      actions.appendChild(btnSave);
    }

    const btnDel = document.createElement('button');
    btnDel.type = 'button';
    btnDel.className = 'icon-btn';
    btnDel.title = 'Remove parcel';
    btnDel.textContent = '🗑️';
    btnDel.addEventListener('click', async () => {
      if (t.isP2P) {
        if (t.downloadUrl?.startsWith('blob:')) URL.revokeObjectURL(t.downloadUrl);
        state.transfers = state.transfers.filter((x) => x.id !== t.id);
        renderTransfers();
        return;
      }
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
  const url = t.isP2P ? t.downloadUrl : `${t.downloadUrl}&inline=1`;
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
