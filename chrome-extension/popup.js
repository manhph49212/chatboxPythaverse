const statusBox = document.getElementById('status-box');
const urlInput = document.getElementById('server-url');
const keyInput = document.getElementById('bridge-key');
const autoSyncCb = document.getElementById('auto-sync');
const autoSendCb = document.getElementById('auto-send');
const saveBtn = document.getElementById('save-btn');
const openDashboardBtn = document.getElementById('open-dashboard-btn');
const saveMsg = document.getElementById('save-msg');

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

  statusBox.className = 'status-box';
  statusBox.textContent = 'Đang kiểm tra kết nối Dashboard...';

  const resp = await sendMsg({ type: 'CHECK_SERVER' });
  if (!resp.ok) {
    statusBox.className = 'status-box status-err';
    statusBox.textContent = `🔴 Chưa kết nối được server (${resp.error || 'Hãy chạy npm run dev'})`;
    return;
  }
  const ai = resp.data?.ai;
  const pending = resp.data?.stats?.pendingDrafts ?? 0;
  if (ai?.geminiConfigured) {
    statusBox.className = 'status-box status-ok';
    statusBox.textContent = `🟢 Đã nối · Gemini (${ai.model}) · ${pending} chờ duyệt`;
  } else {
    statusBox.className = 'status-box status-warn';
    statusBox.textContent = `🟡 Đã nối · Local Demo · ${pending} chờ duyệt`;
  }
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

saveBtn.addEventListener('click', () => void saveSettings());
autoSyncCb.addEventListener('change', () => void saveSettings());
autoSendCb.addEventListener('change', () => void saveSettings());

openDashboardBtn.addEventListener('click', () => {
  const val = urlInput.value.trim().replace(/\/+$/, '') || 'https://pythaverse-airoc-chatbox.onrender.com';
  chrome.tabs.create({ url: val });
});

void loadAndCheck();
