const RENDER_URL = 'https://pythaverse-airoc-chatbox.onrender.com';
const statusBox = document.getElementById('status-box');
const urlInput = document.getElementById('server-url');
const keyInput = document.getElementById('bridge-key');
const autoSyncCb = document.getElementById('auto-sync');
const autoSendCb = document.getElementById('auto-send');
const useRenderBtn = document.getElementById('use-render-btn');
const autoPairBtn = document.getElementById('auto-pair-btn');
const saveBtn = document.getElementById('save-btn');
const openDashboardBtn = document.getElementById('open-dashboard-btn');
const saveMsg = document.getElementById('save-msg');

function getHostLabel(rawUrl) {
  try {
    return new URL(rawUrl).host;
  } catch {
    return rawUrl || 'chưa rõ';
  }
}

function sendMsg(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (resp) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(resp || { ok: false, error: 'No response' });
    });
  });
}

async function loadAndCheck() {
  const settingsResp = await sendMsg({ type: 'GET_SETTINGS' });
  if (settingsResp.ok && settingsResp.settings) {
    urlInput.value = settingsResp.settings.serverUrl;
    keyInput.value = settingsResp.settings.bridgeApiKey || '';
    autoSyncCb.checked = settingsResp.settings.autoSyncEnabled !== false;
    autoSendCb.checked = settingsResp.settings.autoSendApproved !== false;
  }

  const hostLabel = getHostLabel(urlInput.value.trim());
  statusBox.className = 'status-box';
  statusBox.textContent = `Đang kiểm tra ${hostLabel}...`;

  const resp = await sendMsg({ type: 'CHECK_SERVER' });
  if (!resp.ok) {
    statusBox.className = 'status-box status-err';
    const rawErr = resp.error || 'Chưa kết nối được server';
    const needsKeyHint = /đăng nhập|bridge|key|401|403/i.test(rawErr)
      ? ' — bấm "🔑 Tự lấy Key (Admin)" hoặc copy từ Dashboard → tab Kết nối kênh.'
      : '';
    statusBox.textContent = `🔴 [${hostLabel}] ${rawErr}${needsKeyHint}`;
    return;
  }
  const ai = resp.data?.ai;
  const pending = resp.data?.stats?.pendingDrafts ?? 0;
  if (ai?.geminiConfigured) {
    statusBox.className = 'status-box status-ok';
    statusBox.textContent = `🟢 [${hostLabel}] · Gemini (${ai.model}) · ${pending} chờ duyệt`;
  } else {
    statusBox.className = 'status-box status-warn';
    statusBox.textContent = `🟡 [${hostLabel}] · Local Demo · ${pending} chờ duyệt`;
  }
}

async function autoPairKey() {
  saveMsg.textContent = '⏳ Đang lấy Bridge API Key từ phiên Admin trên Chrome...';
  const resp = await sendMsg({
    type: 'AUTO_PAIR_BRIDGE_KEY',
    payload: { serverUrl: urlInput.value.trim() },
  });
  if (resp.ok) {
    if (resp.bridgeApiKey) {
      keyInput.value = resp.bridgeApiKey;
      saveMsg.textContent = '✅ Đã tự lấy Bridge API Key thành công!';
    } else {
      saveMsg.textContent = '✅ Server này không yêu cầu Bridge API Key.';
    }
  } else {
    saveMsg.textContent = `⚠️ ${resp.error || 'Chưa lấy được Key — hãy đăng nhập Admin trên Dashboard rồi bấm lại.'}`;
  }
  await loadAndCheck();
}

async function saveSettings() {
  await sendMsg({
    type: 'UPDATE_SETTINGS',
    payload: {
      serverUrl: urlInput.value.trim(),
      bridgeApiKey: keyInput.value.trim(),
      autoSyncEnabled: autoSyncCb.checked,
      autoSendApproved: autoSendCb.checked,
    },
  });
  saveMsg.textContent = '✅ Đã lưu cấu hình. Reload lại tab Facebook nếu vừa đổi tên miền.';
  await loadAndCheck();
}

useRenderBtn.addEventListener('click', async () => {
  urlInput.value = RENDER_URL;
  await sendMsg({
    type: 'UPDATE_SETTINGS',
    payload: {
      serverUrl: RENDER_URL,
      bridgeApiKey: keyInput.value.trim(),
      autoSyncEnabled: autoSyncCb.checked,
      autoSendApproved: autoSendCb.checked,
    },
  });
  await autoPairKey();
});

autoPairBtn.addEventListener('click', () => void autoPairKey());
saveBtn.addEventListener('click', () => void saveSettings());
autoSyncCb.addEventListener('change', () => void saveSettings());
autoSendCb.addEventListener('change', () => void saveSettings());

openDashboardBtn.addEventListener('click', () => {
  const val = urlInput.value.trim().replace(/\/+$/, '') || RENDER_URL;
  chrome.tabs.create({ url: val });
});

void loadAndCheck();
