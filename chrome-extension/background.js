const DEFAULT_SETTINGS = {
  serverUrl: 'https://pythaverse-airoc-chatbox.onrender.com',
  bridgeApiKey: '',
  autoSyncEnabled: true,
  autoSendApproved: true,
};

const inFlightOutbox = new Map();
const imageDataUrlCache = new Map();
let outboxPollTimer = null;

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const parts = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    parts.push(String.fromCharCode.apply(null, sub));
  }
  return btoa(parts.join(''));
}

async function compressBlobInWorker(blob, maxDim = 1280, quality = 0.8) {
  try {
    if (
      typeof createImageBitmap !== 'function' ||
      typeof OffscreenCanvas !== 'function'
    ) {
      return null;
    }
    const bitmap = await createImageBitmap(blob);
    try {
      const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0, w, h);
      const outMime = blob.type === 'image/png' && blob.size <= 350_000 ? 'image/png' : 'image/jpeg';
      const outBlob = await canvas.convertToBlob({ type: outMime, quality });
      if (outBlob.size > 2_200_000) return null;
      const buf = await outBlob.arrayBuffer();
      return `data:${outMime};base64,${arrayBufferToBase64(buf)}`;
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
}

async function fetchImageAsDataUrl(url, extraHeaders = {}, withCredentials = false) {
  if (!url || typeof url !== 'string') return null;
  if (url.startsWith('data:image/')) return url;
  if (imageDataUrlCache.has(url)) return imageDataUrlCache.get(url);

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: extraHeaders,
      credentials: withCredentials ? 'include' : 'omit',
    });
    if (!res.ok) return null;
    const rawMime = (res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim().toLowerCase();
    const mimeType = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mimeType)) {
      return null;
    }
    const blob = await res.blob();
    if (!blob.size || blob.size > 8_000_000) {
      return null;
    }

    let dataUrl = null;
    if (blob.size > 450_000 && mimeType !== 'image/gif') {
      dataUrl = await compressBlobInWorker(blob, 1280, 0.8);
    }
    if (!dataUrl) {
      if (blob.size > 2_300_000) return null;
      const buf = await blob.arrayBuffer();
      dataUrl = `data:${mimeType};base64,${arrayBufferToBase64(buf)}`;
    }

    if (imageDataUrlCache.size > 40) {
      const firstKey = imageDataUrlCache.keys().next().value;
      if (firstKey) imageDataUrlCache.delete(firstKey);
    }
    imageDataUrlCache.set(url, dataUrl);
    return dataUrl;
  } catch {
    return null;
  }
}

async function resolveIncomingMessageImages(messages) {
  if (!Array.isArray(messages)) return [];
  const out = [];
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue;
    const next = { ...m };
    delete next._imgEl;
    if (!next.imageDataUrl && typeof next.imageUrl === 'string' && next.imageUrl.length > 0) {
      const resolved = await fetchImageAsDataUrl(next.imageUrl, {}, true);
      if (resolved) {
        next.imageDataUrl = resolved;
      }
      delete next.imageUrl;
    }
    out.push(next);
  }
  return out;
}

async function getSettings() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
  return {
    serverUrl:
      typeof stored.serverUrl === 'string' && stored.serverUrl.trim()
        ? stored.serverUrl.trim().replace(/\/+$/, '')
        : DEFAULT_SETTINGS.serverUrl,
    bridgeApiKey: typeof stored.bridgeApiKey === 'string' ? stored.bridgeApiKey.trim() : '',
    autoSyncEnabled: stored.autoSyncEnabled !== false,
    autoSendApproved: stored.autoSendApproved !== false,
  };
}

async function tryAutoPairBridgeKey(serverUrl) {
  const cleanUrl = (serverUrl || DEFAULT_SETTINGS.serverUrl).trim().replace(/\/+$/, '');
  try {
    const res = await fetch(`${cleanUrl}/api/bridge/admin-key`, {
      method: 'GET',
      credentials: 'include',
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.ok) {
      const key = typeof data.bridgeApiKey === 'string' ? data.bridgeApiKey.trim() : '';
      if (key) {
        await chrome.storage.local.set({ bridgeApiKey: key });
      }
      return { ok: true, bridgeApiKey: key, required: Boolean(data.required) };
    }
    return {
      ok: false,
      error: data.error || 'Hãy mở Dashboard và đăng nhập tài khoản Admin trên trình duyệt Chrome này trước.',
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Không kết nối được server để tự lấy Bridge Key.',
    };
  }
}

async function callServer(path, options = {}, allowAutoPair = true) {
  const settings = await getSettings();
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  if (settings.bridgeApiKey) {
    headers['X-Bridge-Key'] = settings.bridgeApiKey;
  }

  const res = await fetch(`${settings.serverUrl}${path}`, {
    ...options,
    credentials: 'include',
    headers,
  });
  const data = await res.json().catch(() => ({}));
  if ((res.status === 401 || res.status === 403) && allowAutoPair) {
    const paired = await tryAutoPairBridgeKey(settings.serverUrl);
    if (paired.ok && paired.bridgeApiKey) {
      return callServer(path, options, false);
    }
  }
  if (!res.ok) {
    throw new Error(data.error || `Server trả lỗi HTTP ${res.status}`);
  }
  return data;
}

function getPlatformHostPatterns(platform) {
  switch (platform) {
    case 'whatsapp':
      return ['https://web.whatsapp.com/*'];
    case 'telegram':
      return ['https://web.telegram.org/*'];
    case 'zalo':
      return ['https://chat.zalo.me/*'];
    default:
      return [
        'https://business.facebook.com/*',
        'https://www.messenger.com/*',
        'https://www.facebook.com/messages/*',
      ];
  }
}

async function findTargetTab(item) {
  const patterns = getPlatformHostPatterns(item.platform);
  const tabs = await chrome.tabs.query({ url: patterns });
  if (!tabs || tabs.length === 0) return null;

  if (item.threadUrl) {
    const exactUrlMatch = tabs.find((t) => t.url && t.url === item.threadUrl);
    if (exactUrlMatch) return exactUrlMatch;
  }
  if (item.externalUserId) {
    const idMatch = tabs.find((t) => t.url && t.url.includes(item.externalUserId));
    if (idMatch) return idMatch;
  }
  return tabs.find((t) => t.active) || tabs[0];
}

async function pollAndDeliverOutbox() {
  try {
    const settings = await getSettings();
    const res = await callServer('/api/bridge/outbox', { method: 'GET' });
    const items = Array.isArray(res.items) ? res.items : [];
    const now = Date.now();

    for (const [id, ts] of inFlightOutbox.entries()) {
      if (now - ts > 15_000) {
        inFlightOutbox.delete(id);
      }
    }

    for (const item of items) {
      if (inFlightOutbox.has(item.id)) continue;
      const tab = await findTargetTab(item);
      if (!tab?.id) continue;

      const resolvedMedia = [];
      if (Array.isArray(item.mediaItems) && item.mediaItems.length > 0) {
        const mediaHeaders = settings.bridgeApiKey ? { 'X-Bridge-Key': settings.bridgeApiKey } : {};
        for (const m of item.mediaItems.slice(0, 3)) {
          const fullUrl = m.url?.startsWith('http') ? m.url : `${settings.serverUrl}${m.url}`;
          const dataUrl = await fetchImageAsDataUrl(fullUrl, mediaHeaders, true);
          if (dataUrl) {
            resolvedMedia.push({ name: m.name || 'image.jpg', mimeType: m.mimeType || 'image/jpeg', dataUrl });
          }
        }
      }

      inFlightOutbox.set(item.id, now);
      chrome.tabs.sendMessage(
        tab.id,
        {
          type: 'DELIVER_APPROVED_REPLY',
          item: { ...item, resolvedMedia },
          autoSendApproved: settings.autoSendApproved,
        },
        (ack) => {
          if (chrome.runtime.lastError) {
            inFlightOutbox.delete(item.id);
            return;
          }
          if (!ack?.handled) {
            inFlightOutbox.delete(item.id);
          }
        },
      );
    }
  } catch {
    // Server offline or unreachable; silently retry on next tick
  }
}

function ensureOutboxPolling() {
  if (!outboxPollTimer) {
    outboxPollTimer = setInterval(() => {
      void pollAndDeliverOutbox();
    }, 2500);
  }
  if (chrome.alarms) {
    chrome.alarms.get('airoc_outbox_poll', (existing) => {
      if (!existing) {
        chrome.alarms.create('airoc_outbox_poll', { periodInMinutes: 0.5 });
      }
    });
  }
}

if (chrome.alarms) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === 'airoc_outbox_poll') {
      ensureOutboxPolling();
      void pollAndDeliverOutbox();
    }
  });
}

ensureOutboxPolling();

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    ensureOutboxPolling();

    if (message?.type === 'GET_SETTINGS') {
      const settings = await getSettings();
      return { ok: true, settings };
    }
    if (message?.type === 'UPDATE_SETTINGS') {
      const current = await getSettings();
      const next = {
        serverUrl:
          typeof message.payload?.serverUrl === 'string' && message.payload.serverUrl.trim()
            ? message.payload.serverUrl.trim().replace(/\/+$/, '')
            : current.serverUrl,
        bridgeApiKey:
          typeof message.payload?.bridgeApiKey === 'string'
            ? message.payload.bridgeApiKey.trim()
            : current.bridgeApiKey,
        autoSyncEnabled:
          typeof message.payload?.autoSyncEnabled === 'boolean'
            ? message.payload.autoSyncEnabled
            : current.autoSyncEnabled,
        autoSendApproved:
          typeof message.payload?.autoSendApproved === 'boolean'
            ? message.payload.autoSendApproved
            : current.autoSendApproved,
      };
      await chrome.storage.local.set(next);
      return { ok: true, settings: next };
    }
    if (message?.type === 'CHECK_SERVER') {
      const data = await callServer('/api/status', { method: 'GET' });
      return { ok: true, data };
    }
    if (message?.type === 'AUTO_PAIR_BRIDGE_KEY') {
      const rawUrl = typeof message.payload?.serverUrl === 'string' ? message.payload.serverUrl.trim().replace(/\/+$/, '') : '';
      if (rawUrl) {
        await chrome.storage.local.set({ serverUrl: rawUrl });
      }
      const settings = await getSettings();
      const paired = await tryAutoPairBridgeKey(settings.serverUrl);
      const updated = await getSettings();
      return { ...paired, settings: updated };
    }
    if (message?.type === 'GENERATE_DRAFT') {
      const payload = { ...(message.payload || {}) };
      if (Array.isArray(payload.messages)) {
        payload.messages = await resolveIncomingMessageImages(payload.messages);
      }
      const data = await callServer('/api/assist/draft', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      return { ok: true, data };
    }
    if (message?.type === 'SAVE_FAQ') {
      const data = await callServer('/api/faqs', {
        method: 'POST',
        body: JSON.stringify(message.payload || {}),
      });
      return { ok: true, data };
    }
    if (message?.type === 'BRIDGE_HEARTBEAT') {
      const data = await callServer('/api/bridge/heartbeat', {
        method: 'POST',
        body: JSON.stringify(message.payload || {}),
      });
      void pollAndDeliverOutbox();
      return { ok: true, data };
    }
    if (message?.type === 'BRIDGE_SYNC_INCOMING') {
      const payload = { ...(message.payload || {}) };
      if (Array.isArray(payload.messages)) {
        payload.messages = await resolveIncomingMessageImages(payload.messages);
      }
      const data = await callServer('/api/bridge/incoming', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      return { ok: true, data };
    }
    if (message?.type === 'BRIDGE_ACK_OUTBOX') {
      const { outboxId, status, errorMessage } = message.payload || {};
      const data = await callServer(`/api/bridge/outbox/${encodeURIComponent(outboxId)}/ack`, {
        method: 'POST',
        body: JSON.stringify({ status, errorMessage: errorMessage || null }),
      });
      inFlightOutbox.delete(outboxId);
      return { ok: true, data };
    }
    return { ok: false, error: 'Unsupported message type' };
  })()
    .then((result) => sendResponse(result))
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      sendResponse({
        ok: false,
        error: msg.includes('Failed to fetch')
          ? 'Không kết nối được server. Hãy chạy "npm run dev" hoặc kiểm tra Server URL.'
          : msg,
      });
    });

  return true;
});
