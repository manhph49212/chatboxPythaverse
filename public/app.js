const state = {
  conversations: [],
  selectedConvId: null,
  selectedDetail: null,
  statusFilter: 'all',
  channelFilter: 'all',
  search: '',
  simChannel: 'messenger',
  faqs: [],
  mediaAssets: [],
  mediaCategoryFilter: 'all',
  mediaSearch: '',
  pendingMediaDataUrl: null,
  simImageDataUrl: null,
  selectedDraftMediaIds: [],
  lastReviewedDraftId: null,
  knowledgeDocs: [],
  docSearch: '',
  editingDocId: null,
  users: [],
  appStatus: null,
  authEnabled: true,
  currentUser: null,
  sse: null,
  pollStarted: false,
  lastPendingCount: null,
  lastRenderedConvId: null,
  lastRenderedMsgCount: 0,
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function getReviewerName() {
  return state.currentUser?.displayName || 'Admin Pythaverse';
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(message, type = 'info') {
  const container = $('#toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

function showLoginOverlay(msg = '') {
  const overlay = $('#login-overlay');
  const errBox = $('#login-error');
  overlay.classList.remove('hidden');
  if (msg) {
    errBox.textContent = msg;
    errBox.classList.remove('hidden');
  } else {
    errBox.classList.add('hidden');
  }
}

function hideLoginOverlay() {
  $('#login-overlay').classList.add('hidden');
  $('#login-error').classList.add('hidden');
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !url.startsWith('/api/auth/login')) {
    state.currentUser = null;
    $('#admin-bridge-box')?.classList.add('hidden');
    updateUserBar();
    showLoginOverlay();
    throw new Error(data.error || 'Vui lòng đăng nhập.');
  }
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

function getEffectiveChannel(conv) {
  return (conv.channel === 'simulator' || conv.channel === 'extension') && conv.simulatedChannel
    ? conv.simulatedChannel
    : conv.channel;
}

function channelBadge(conv) {
  const eff = getEffectiveChannel(conv);
  const label =
    eff === 'messenger'
      ? '🔵 Messenger'
      : eff === 'whatsapp'
        ? '🟢 WhatsApp'
        : eff === 'zalo'
          ? '💬 Zalo'
          : '✈️ Telegram';
  const suffix =
    conv.channel === 'simulator'
      ? ' (Test)'
      : conv.channel === 'extension'
        ? ' (Extension)'
        : '';
  return `<span class="badge badge-${eff}">${label}${suffix}</span>`;
}

function formatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
}

function formatWindowStatus(conv) {
  if (conv.channel === 'extension') {
    return {
      text: '🔌 Đồng bộ qua Chrome Extension (không bị giới hạn cửa sổ 24h API của Meta).',
      danger: false,
    };
  }
  const eff = getEffectiveChannel(conv);
  if (eff === 'telegram' || eff === 'zalo') {
    return { text: 'Không giới hạn cửa sổ thời gian trả lời.', danger: false };
  }
  if (!conv.lastInboundAt) {
    return { text: 'Cửa sổ 24h Meta: chưa có tin nhắn đến.', danger: false };
  }
  const elapsedMs = Date.now() - Date.parse(conv.lastInboundAt);
  const remainingMs = 24 * 3600 * 1000 - elapsedMs;
  if (remainingMs <= 0) {
    return {
      text: `⚠️ Đã hết hạn cửa sổ 24 giờ (${eff === 'messenger' ? 'Messenger' : 'WhatsApp'}).${conv.channel === 'simulator' ? ' (Chế độ Test vẫn gửi được).' : ' Meta chặn gửi API thường.'}`,
      danger: conv.channel !== 'simulator',
    };
  }
  const hours = Math.floor(remainingMs / 3600000);
  const mins = Math.floor((remainingMs % 3600000) / 60000);
  return {
    text: `⏱️ Cửa sổ trả lời 24h còn: ${hours} giờ ${mins} phút`,
    danger: hours < 2,
  };
}

function formatBridgeStatusText(ext) {
  if (ext?.connected) {
    const plat = ext.lastPlatform ? ` (${ext.lastPlatform})` : '';
    return `🟢 Đang kết nối với Chrome Extension${plat} — tin nhắn sẽ tự động đẩy lên Dashboard.`;
  }
  return '🔴 Chưa nhận tín hiệu từ Chrome Extension (hãy tải lại Extension v1.4 và cấu hình Server URL + Bridge Key).';
}

function renderChannelPills(channels, storage) {
  const chPills = $('#channel-pills');
  const extConnected = Boolean(channels?.extension?.connected);
  const extLabel = extConnected ? 'Extension (Đang nối)' : 'Extension';
  const dbLabel = storage?.mode === 'supabase-postgres' ? 'Supabase DB' : storage?.label || 'SQLite';
  const dbOk = storage?.mode === 'supabase-postgres' ? true : Boolean(storage?.persistent);
  chPills.innerHTML = [
    [extLabel, extConnected, true],
    [dbLabel, dbOk, false],
    ['Messenger API', channels?.messenger?.configured, false],
    ['WhatsApp API', channels?.whatsapp?.configured, false],
    ['Telegram API', channels?.telegram?.configured, false],
  ]
    .map(([name, ok, isExt]) => {
      const extra = isExt
        ? ' data-open-setup="1" style="cursor:pointer;" title="Bấm để mở cấu hình & Bridge API Key"'
        : '';
      return `<span class="ch-dot ${ok ? 'ready' : ''}"${extra}>${ok ? '●' : '○'} ${esc(name)}</span>`;
    })
    .join('');

  const extPill = chPills.querySelector('[data-open-setup="1"]');
  if (extPill) {
    extPill.addEventListener('click', () => {
      const setupBtn = $('.tab-btn[data-tab="setup"]');
      if (setupBtn) setupBtn.click();
    });
  }

  const setupStatusEl = $('#setup-bridge-status');
  if (setupStatusEl && channels?.extension) {
    setupStatusEl.textContent = formatBridgeStatusText(channels.extension);
  }
}

function updatePendingIndicators(stats) {
  const pending = Number(stats?.pendingDrafts ?? 0);
  $('#stat-pending').textContent = String(pending);
  $('#stat-sent').textContent = String(stats?.sentToday ?? 0);
  if (stats?.faqCount !== undefined) {
    $('#stat-faqs').textContent = String(stats.faqCount);
  }
  if (stats?.mediaCount !== undefined && $('#stat-media')) {
    $('#stat-media').textContent = String(stats.mediaCount);
  }
  document.title =
    pending > 0
      ? `(${pending}) Chờ duyệt — Pythaverse AIROC`
      : 'Pythaverse AIROC 2026 — Hộp thư Duyệt Chatbox';

  if (state.lastPendingCount !== null && pending > state.lastPendingCount) {
    showToast('📩 Có tin nhắn phụ huynh mới chờ duyệt!', 'info');
  }
  state.lastPendingCount = pending;
}

async function loadStatus() {
  const data = await api('/api/status');
  state.appStatus = data;

  const aiPill = $('#ai-pill');
  if (data.ai.geminiConfigured) {
    aiPill.className = 'pill pill-ai-live';
    aiPill.textContent = `✨ Gemini API (${data.ai.model})`;
  } else {
    aiPill.className = 'pill pill-ai-demo';
    aiPill.textContent = '🧪 Local Demo Mode (chưa có GEMINI_API_KEY)';
  }

  updatePendingIndicators(data.stats);
  renderChannelPills(data.channels, data.storage);
}

async function loadConversations() {
  const params = new URLSearchParams();
  if (state.statusFilter !== 'all') params.set('status', state.statusFilter);
  if (state.channelFilter !== 'all') params.set('channel', state.channelFilter);
  if (state.search.trim()) params.set('search', state.search.trim());

  const data = await api(`/api/conversations?${params.toString()}`);
  state.conversations = data.conversations || [];
  updatePendingIndicators(data.stats);
  renderConversationList();

  if (!state.selectedConvId && state.conversations.length > 0) {
    await selectConversation(state.conversations[0].id);
  }
}

function renderConversationList() {
  const container = $('#conversation-list');
  if (state.conversations.length === 0) {
    container.innerHTML = `<div class="empty-state">Không có hội thoại phù hợp. Hãy vào tab <strong>Giả lập phụ huynh</strong> để gửi thử tin nhắn!</div>`;
    return;
  }

  container.innerHTML = state.conversations
    .map((conv) => {
      const selected = conv.id === state.selectedConvId ? 'selected' : '';
      const pendingBadge =
        conv.pendingDraftCount > 0
          ? `<span class="badge badge-pending">⏳ ${conv.pendingDraftCount} chờ duyệt</span>`
          : '';
      const claimTag =
        conv.claimedBy && conv.claimedBy.userId !== state.currentUser?.id
          ? `<div class="presence-tag">👀 ${esc(conv.claimedBy.displayName)} đang xem</div>`
          : '';
      const p = conv.parentProfile || {};
      const miniTags = [
        p.hometown ? `📍 ${esc(p.hometown)}` : '',
        p.age ? `🎂 ${esc(p.age)}` : '',
        p.childAge ? `🧒 Bé ${esc(p.childAge)}` : '',
      ].filter(Boolean);
      const profileLine =
        miniTags.length > 0 ? `<div class="conv-profile-line">${miniTags.join(' · ')}</div>` : '';
      return `
        <div class="conv-item ${selected}" data-conv-id="${conv.id}">
          <div class="conv-top">
            <span class="conv-name">${esc(conv.displayName)}</span>
            ${pendingBadge}
          </div>
          ${profileLine}
          <div class="conv-preview">${esc(conv.lastMessagePreview || '')}</div>
          ${claimTag}
          <div class="conv-meta">
            ${channelBadge(conv)}
            <span>${formatTime(conv.updatedAt)}</span>
          </div>
        </div>
      `;
    })
    .join('');

  $$('.conv-item').forEach((el) => {
    el.addEventListener('click', () => {
      const id = Number(el.dataset.convId);
      void selectConversation(id);
    });
  });
}

async function selectConversation(convId, preserveDraftIfSame = false) {
  const prevId = state.selectedConvId;
  const prevPending = state.selectedDetail?.drafts?.find((d) => d.status === 'pending');
  state.selectedConvId = convId;
  renderConversationList();
  const detail = await api(`/api/conversations/${convId}`);
  const nextPending = detail?.drafts?.find((d) => d.status === 'pending');
  const draftEditor = $('#draft-editor');
  const isEditingSameDraft =
    preserveDraftIfSame &&
    draftEditor &&
    prevPending &&
    nextPending &&
    prevPending.id === nextPending.id &&
    prevPending.status === nextPending.status;

  state.selectedDetail = detail;
  if (prevId !== convId) {
    $('#profile-editor-form')?.classList.add('hidden');
  }
  renderChatDetail();
  if (!isEditingSameDraft) {
    renderDraftReview();
  }
  renderSimulatorPhoneIfMatching();

  if (prevId !== convId) {
    if (prevId) {
      void api(`/api/conversations/${prevId}/release`, { method: 'POST', body: '{}' }).catch(() => {});
    }
    void api(`/api/conversations/${convId}/claim`, { method: 'POST', body: '{}' }).catch(() => {});
  }
}

function compressImageFile(file, maxDim = 1280, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Không đọc được file ảnh.'));
    reader.onload = () => {
      const rawUrl = String(reader.result || '');
      if (file.type === 'image/gif' || file.size <= 180 * 1024) {
        resolve(rawUrl);
        return;
      }
      const img = new Image();
      img.onerror = () => resolve(rawUrl);
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(rawUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const outMime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
        const compressed = outMime === 'image/png' ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', quality);
        resolve(compressed.length < rawUrl.length ? compressed : rawUrl);
      };
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  });
}

function renderMessageImagesHtml(m) {
  const inboundImgs = Array.isArray(m.metadata?.images) ? m.metadata.images : [];
  const outboundMediaIds = Array.isArray(m.metadata?.mediaIds) ? m.metadata.mediaIds : [];
  const items = [
    ...inboundImgs
      .filter((img) => img && img.url)
      .map(
        (img) =>
          `<a href="${esc(img.url)}" target="_blank" rel="noopener"><img class="chat-img" src="${esc(img.url)}" alt="Ảnh phụ huynh gửi" /></a>`,
      ),
    ...outboundMediaIds.map(
      (id) =>
        `<a href="/api/media/${Number(id)}/raw" target="_blank" rel="noopener"><img class="chat-img" src="/api/media/${Number(id)}/raw" alt="Ảnh đính kèm" /></a>`,
    ),
  ];
  return items.length > 0 ? `<div class="chat-img-grid">${items.join('')}</div>` : '';
}

function renderChatDetail() {
  const detail = state.selectedDetail;
  const header = $('#chat-header');
  const box = $('#chat-messages');
  const manualForm = $('#manual-reply-form');

  if (!detail) {
    state.lastRenderedConvId = null;
    state.lastRenderedMsgCount = 0;
    header.innerHTML = `<div class="empty-state-inline">Chọn một hội thoại bên trái để xem chi tiết</div>`;
    box.innerHTML = '';
    manualForm.classList.add('hidden');
    return;
  }

  const { conversation, messages, drafts } = detail;
  const isSameConv = state.lastRenderedConvId === conversation.id;
  const prevScrollTop = box.scrollTop;
  const wasNearBottom = !box.scrollHeight || box.scrollHeight - box.scrollTop - box.clientHeight <= 120;
  const hasNewMsgs = (messages || []).length !== state.lastRenderedMsgCount;

  const p = conversation.parentProfile || {};
  const openOrigLink = conversation.threadUrl
    ? `<a class="btn btn-outline thread-link" href="${esc(conversation.threadUrl)}" target="_blank" rel="noopener">🔗 Mở chat gốc</a>`
    : '';
  const fbProfileLink = p.profileUrl
    ? `<a class="btn btn-outline thread-link" href="${esc(p.profileUrl)}" target="_blank" rel="noopener">👤 Trang FB</a>`
    : '';
  const deleteConvBtn =
    state.currentUser?.role === 'admin'
      ? `<button id="btn-delete-conv" type="button" class="btn btn-outline" style="padding:5px 9px;font-size:12px;color:#dc2626;border-color:#fecaca;" title="Xóa hội thoại khỏi Dashboard để đồng bộ lại sạch">🗑️ Xóa</button>`
      : '';
  const chips = [
    p.age ? `<span class="profile-chip">🎂 ${esc(p.age)}</span>` : '',
    p.hometown ? `<span class="profile-chip">📍 ${esc(p.hometown)}</span>` : '',
    p.childAge ? `<span class="profile-chip">🧒 Bé ${esc(p.childAge)}</span>` : '',
    p.phone ? `<span class="profile-chip">📞 ${esc(p.phone)}</span>` : '',
    p.email ? `<span class="profile-chip">✉️ ${esc(p.email)}</span>` : '',
    p.notes ? `<span class="profile-chip">📝 ${esc(p.notes)}</span>` : '',
  ].filter(Boolean);
  const chipsHtml =
    chips.length > 0
      ? `<div class="profile-chips">${chips.join('')}</div>`
      : `<div class="profile-chips"><span class="profile-chip profile-chip-muted">Chưa rõ tuổi / quê quán — bấm ✏️ Hồ sơ hoặc 👤 Trang FB để bổ sung</span></div>`;

  header.innerHTML = `
    <div style="min-width:0;flex:1;">
      <strong>${esc(conversation.displayName)}</strong>
      <div class="muted">ID: ${esc(conversation.externalUserId)}</div>
      ${chipsHtml}
    </div>
    <div class="chat-header-actions">
      <button id="btn-toggle-profile" type="button" class="btn btn-outline" style="padding:5px 9px;font-size:12px;">✏️ Hồ sơ</button>
      ${fbProfileLink}
      ${openOrigLink}
      ${deleteConvBtn}
      ${channelBadge(conversation)}
    </div>
  `;
  $('#btn-delete-conv')?.addEventListener('click', async () => {
    if (!confirm(`Xóa hội thoại "${conversation.displayName}" khỏi Dashboard? Bạn có thể mở lại bên Facebook để đồng bộ sạch từ đầu.`)) {
      return;
    }
    try {
      await api(`/api/conversations/${conversation.id}`, { method: 'DELETE' });
      state.selectedConvId = null;
      state.selectedDetail = null;
      state.lastRenderedConvId = null;
      state.lastRenderedMsgCount = 0;
      renderChatDetail();
      renderDraftReview();
      await loadConversations();
      showToast('Đã xóa hội thoại khỏi Dashboard.', 'info');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
  $('#btn-toggle-profile')?.addEventListener('click', () => {
    const form = $('#profile-editor-form');
    if (!form) return;
    if (form.classList.contains('hidden')) {
      $('#prof-name').value = conversation.displayName || '';
      $('#prof-age').value = p.age || '';
      $('#prof-hometown').value = p.hometown || '';
      $('#prof-child-age').value = p.childAge || '';
      $('#prof-phone').value = p.phone || '';
      $('#prof-url').value = p.profileUrl || '';
      $('#prof-notes').value = p.notes || '';
      form.classList.remove('hidden');
    } else {
      form.classList.add('hidden');
    }
  });
  manualForm.classList.remove('hidden');

  const pendingDraft = (drafts || []).find((d) => d.status === 'pending');

  box.innerHTML = messages
    .map((m) => {
      const cls =
        m.direction === 'inbound'
          ? 'msg-inbound'
          : m.senderType === 'human_native'
            ? 'msg-native'
            : 'msg-outbound';
      const who =
        m.senderType === 'parent'
          ? 'Phụ huynh'
          : m.senderType === 'bot_approved'
            ? `Đã duyệt gửi (${m.metadata?.reviewerName || 'Admin'})`
            : m.senderType === 'human_native'
              ? 'Trả lời trực tiếp trên app gốc (Echo)'
              : `Nhân sự gửi tay (${m.metadata?.reviewerName || 'Staff'})`;

      let deliveryNote = '';
      const ds = m.metadata?.deliveryStatus;
      if (ds === 'queued') {
        deliveryNote = ' · ⏳ Đang chờ Extension gửi sang app gốc...';
      } else if (ds === 'sent') {
        deliveryNote = ' · ✅ Extension đã gửi thành công';
      } else if (ds === 'filled') {
        deliveryNote = ' · 📝 Extension đã điền vào ô chat (chờ Enter)';
      } else if (ds === 'failed') {
        deliveryNote = ` · ⚠️ Chưa tự điền được (${m.metadata?.deliveryError || 'mở đúng tab chat'})`;
      }

      return `
        <div class="msg-bubble ${cls}">
          <div>${esc(m.text)}</div>
          ${renderMessageImagesHtml(m)}
          <div class="msg-meta">${esc(who)} · ${formatTime(m.createdAt)}${esc(deliveryNote)}</div>
        </div>
      `;
    })
    .join('');

  if (pendingDraft) {
    box.innerHTML += `
      <div class="pending-banner">
        ⏳ Có 1 bản nháp AI đang chờ nhân sự phê duyệt ở cột bên phải — CHƯA gửi cho phụ huynh.
      </div>
    `;
  }

  state.lastRenderedConvId = conversation.id;
  state.lastRenderedMsgCount = (messages || []).length;
  if (!isSameConv || hasNewMsgs || wasNearBottom) {
    box.scrollTop = box.scrollHeight;
  } else {
    box.scrollTop = prevScrollTop;
  }
}

function renderDraftReview() {
  const body = $('#draft-review-body');
  const detail = state.selectedDetail;
  if (!detail) {
    body.innerHTML = `<div class="empty-state">Chọn một hội thoại để kiểm duyệt bản nháp AI.</div>`;
    return;
  }

  const { conversation, drafts, messages } = detail;
  const pendingDraft = (drafts || []).find((d) => d.status === 'pending');
  const latestParentMsg = [...(messages || [])].reverse().find((m) => m.direction === 'inbound');
  const winInfo = formatWindowStatus(conversation);

  let html = `<div class="window-box ${winInfo.danger ? 'danger' : ''}">${esc(winInfo.text)}</div>`;

  if (conversation.claimedBy && conversation.claimedBy.userId !== state.currentUser?.id) {
    html += `
      <div class="presence-banner">
        👀 Đồng nghiệp <strong>${esc(conversation.claimedBy.displayName)}</strong> đang mở xem hội thoại này — hãy trao đổi trước khi bấm gửi để tránh làm trùng.
      </div>
    `;
  }

  if (pendingDraft) {
    if (state.lastReviewedDraftId !== pendingDraft.id) {
      state.lastReviewedDraftId = pendingDraft.id;
      state.selectedDraftMediaIds = [...(pendingDraft.suggestedMediaIds || [])];
    }

    const confLabel =
      pendingDraft.confidence === 'high'
        ? 'Độ tin cậy: CAO'
        : pendingDraft.confidence === 'low'
          ? 'Độ tin cậy: THẤP'
          : 'Độ tin cậy: TRUNG BÌNH';
    const engineLabel =
      pendingDraft.aiEngine === 'gemini' ? '✨ Gemini AI' : '🧪 Local Fallback';

    const mediaById = new Map(state.mediaAssets.map((a) => [a.id, a]));
    const selectedChips = state.selectedDraftMediaIds
      .map((id) => mediaById.get(id))
      .filter(Boolean);
    const availableToAdd = state.mediaAssets.filter((a) => !state.selectedDraftMediaIds.includes(a.id));

    html += `
      <div class="draft-badges">
        <span class="badge badge-${pendingDraft.confidence}">${confLabel}</span>
        <span class="badge badge-messenger">Ngôn ngữ: ${pendingDraft.detectedLanguage.toUpperCase()}</span>
        <span class="badge badge-pending">${engineLabel}</span>
      </div>
    `;

    if (pendingDraft.needsHumanAttention) {
      html += `
        <div class="alert-box">
          <strong>⚠️ Cần người duyệt kiểm tra kỹ:</strong><br />
          ${esc(pendingDraft.attentionReason || 'Câu hỏi có thể nằm ngoài bộ thể lệ hiện có.')}
        </div>
      `;
    }

    html += `
      <div>
        <label style="font-size:12px;font-weight:700;color:var(--muted);display:block;margin-bottom:4px;">
          Nội dung trả lời (có thể sửa trực tiếp trước khi gửi):
        </label>
        <textarea id="draft-editor" class="draft-textarea">${esc(pendingDraft.draftText)}</textarea>
      </div>

      <div class="draft-media-box">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;margin-bottom:6px;">
          <strong style="font-size:12px;color:#1e293b;">🖼️ Ảnh gợi ý đính kèm (${selectedChips.length})</strong>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
            <select id="draft-add-media-select" style="max-width:190px;font-size:11.5px;padding:3px 6px;border:1px solid var(--border);border-radius:6px;">
              <option value="">+ Chọn ảnh sẵn...</option>
              ${availableToAdd
                .map((a) => `<option value="${a.id}">${esc(a.category)}: ${esc(a.name)}</option>`)
                .join('')}
            </select>
            <button type="button" id="draft-upload-new-media" class="btn btn-outline" style="padding:3px 7px;font-size:11px;">⬆️ Tải ảnh mới</button>
          </div>
        </div>
        ${
          selectedChips.length > 0
            ? `<div class="draft-media-list">
                ${selectedChips
                  .map(
                    (a) => `
                  <div class="draft-media-chip">
                    <button type="button" class="draft-media-remove" data-remove-media="${a.id}" title="Bỏ ảnh này (không gửi)">✕</button>
                    <img src="${esc(a.url)}" alt="${esc(a.name)}" />
                    <div class="draft-media-name" title="${esc(a.name)}">${esc(a.name)}</div>
                  </div>
                `,
                  )
                  .join('')}
              </div>`
            : `<div class="muted" style="font-size:11.5px;">Không có ảnh đính kèm (bấm "+ Thêm ảnh" nếu muốn gửi ảnh chuẩn cho phụ huynh).</div>`
        }
      </div>

      <div class="citations-box">
        <h3>📖 Căn cứ thể lệ AIROC</h3>
        ${
          pendingDraft.citations && pendingDraft.citations.length > 0
            ? pendingDraft.citations
                .map(
                  (c) => `
                <div class="citation-item">
                  <div class="citation-source">${esc(c.source)}</div>
                  <div>${esc(c.excerpt)}</div>
                </div>
              `,
                )
                .join('')
            : '<div class="muted">Không có trích dẫn cụ thể.</div>'
        }
      </div>

      <div class="faq-save-box">
        <label style="display:flex;align-items:center;gap:8px;font-weight:600;cursor:pointer;">
          <input id="save-faq-check" type="checkbox" />
          💾 Lưu bản trả lời cuối cùng vào Kho FAQ chuẩn để AI học thêm
        </label>
        <input id="save-faq-question" type="text" class="hidden" value="${esc(latestParentMsg?.text || '')}" placeholder="Câu hỏi chuẩn hóa cho FAQ..." />
      </div>

      <div class="draft-actions">
        <button id="btn-approve-send" class="btn btn-success">✅ Duyệt & Gửi cho phụ huynh</button>
        <button id="btn-reject-draft" class="btn btn-danger">❌ Từ chối</button>
      </div>

      <div class="regen-row">
        <input id="regen-instruction" type="text" placeholder="Chỉ dẫn viết lại (vd: ngắn gọn hơn, thêm link đăng ký)..." />
        <button id="btn-regenerate" class="btn btn-secondary">🔄 Viết lại</button>
      </div>
    `;
  } else {
    html += `
      <div class="empty-state" style="padding:16px 8px;">
        Hiện không có bản nháp nào đang chờ duyệt cho hội thoại này.
        <div style="margin-top:10px;">
          <button id="btn-force-draft" class="btn btn-outline">✨ Tạo bản nháp mới từ AI</button>
        </div>
      </div>
    `;
  }

  const pastDrafts = (drafts || []).filter((d) => d.status !== 'pending');
  if (pastDrafts.length > 0) {
    const statusMap = {
      approved: '✅ Đã duyệt gửi nguyên bản',
      edited_and_sent: '✏️ Đã sửa & gửi',
      rejected: '❌ Đã từ chối',
      outdated: '🕒 Lỗi thời (khách nhắn thêm)',
      cancelled_by_native_reply: '🛑 Đã hủy (admin trả lời trực tiếp)',
    };
    html += `
      <div class="history-list">
        <strong style="font-size:12px;color:var(--muted);">Lịch sử kiểm duyệt gần đây</strong>
        ${pastDrafts
          .slice(0, 6)
          .map(
            (d) => `
          <div class="history-item">
            <div><strong>${statusMap[d.status] || d.status}</strong> · ${formatTime(d.updatedAt)}</div>
            <div class="muted" style="margin-top:3px;">${esc((d.finalText || d.draftText).slice(0, 120))}...</div>
          </div>
        `,
          )
          .join('')}
      </div>
    `;
  }

  body.innerHTML = html;

  if (pendingDraft) {
    $$('[data-remove-media]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rmId = Number(btn.dataset.removeMedia);
        state.selectedDraftMediaIds = state.selectedDraftMediaIds.filter((id) => id !== rmId);
        renderDraftReview();
      });
    });

    $('#draft-add-media-select')?.addEventListener('change', (e) => {
      const addId = Number(e.target.value);
      if (addId > 0 && !state.selectedDraftMediaIds.includes(addId)) {
        state.selectedDraftMediaIds.push(addId);
        renderDraftReview();
      }
    });

    $('#draft-upload-new-media')?.addEventListener('click', () => {
      switchTab('media');
    });

    const faqCheck = $('#save-faq-check');
    const faqQ = $('#save-faq-question');
    faqCheck?.addEventListener('change', () => {
      faqQ.classList.toggle('hidden', !faqCheck.checked);
    });

    $('#btn-approve-send')?.addEventListener('click', async () => {
      const btn = $('#btn-approve-send');
      btn.disabled = true;
      try {
        const editedText = $('#draft-editor').value;
        const reviewerName = getReviewerName();
        const saveAsFaq = Boolean($('#save-faq-check')?.checked);
        const faqQuestion = $('#save-faq-question')?.value;
        await api(`/api/drafts/${pendingDraft.id}/approve`, {
          method: 'POST',
          body: JSON.stringify({
            editedText,
            reviewerName,
            saveAsFaq,
            faqQuestion,
            mediaIds: state.selectedDraftMediaIds,
          }),
        });
        state.lastReviewedDraftId = null;
        state.selectedDraftMediaIds = [];
        showToast('Đã duyệt và gửi tin nhắn thành công!', 'success');
        await Promise.all([selectConversation(conversation.id), loadConversations(), loadStatus(), loadFaqs()]);
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });

    $('#btn-reject-draft')?.addEventListener('click', async () => {
      try {
        await api(`/api/drafts/${pendingDraft.id}/reject`, {
          method: 'POST',
          body: JSON.stringify({ reviewerName: getReviewerName() }),
        });
        showToast('Đã từ chối bản nháp.', 'info');
        await Promise.all([selectConversation(conversation.id), loadConversations(), loadStatus()]);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    $('#btn-regenerate')?.addEventListener('click', async () => {
      const btn = $('#btn-regenerate');
      btn.disabled = true;
      try {
        const instruction = $('#regen-instruction').value;
        state.lastReviewedDraftId = null;
        await api(`/api/drafts/${pendingDraft.id}/regenerate`, {
          method: 'POST',
          body: JSON.stringify({ instruction }),
        });
        showToast('AI đã soạn lại bản nháp mới.', 'success');
        await Promise.all([selectConversation(conversation.id), loadConversations()]);
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });
  } else {
    $('#btn-force-draft')?.addEventListener('click', async () => {
      const btn = $('#btn-force-draft');
      btn.disabled = true;
      try {
        const latestDraftId = drafts?.[0]?.id;
        if (latestDraftId) {
          await api(`/api/drafts/${latestDraftId}/regenerate`, { method: 'POST', body: '{}' });
        } else {
          showToast('Chưa có tin nhắn để tạo nháp.', 'error');
        }
        await Promise.all([selectConversation(conversation.id), loadConversations(), loadStatus()]);
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });
  }
}

async function renderSimulatorPhoneIfMatching() {
  const userId = $('#sim-user-id')?.value.trim();
  const matching = state.conversations.find(
    (c) => c.channel === 'simulator' && c.externalUserId === userId,
  );
  const box = $('#sim-phone-messages');
  if (!box) return;

  if (!matching) {
    box.innerHTML = `<div class="empty-state">Bấm một câu hỏi mẫu bên trái hoặc nhập tin nhắn bên dưới để test.</div>`;
    return;
  }

  const detail =
    state.selectedDetail && state.selectedDetail.conversation.id === matching.id
      ? state.selectedDetail
      : await api(`/api/conversations/${matching.id}`);

  const messages = detail.messages || [];
  const hasPending = (detail.drafts || []).some((d) => d.status === 'pending');

  box.innerHTML = messages
    .map((m) => {
      const isParent = m.direction === 'inbound';
      return `
        <div class="msg-bubble ${isParent ? 'msg-outbound' : 'msg-inbound'}" style="max-width:85%;">
          <div>${esc(m.text)}</div>
          ${renderMessageImagesHtml(m)}
          <div class="msg-meta">${isParent ? 'Bạn (Phụ huynh)' : 'Pythaverse'} · ${formatTime(m.createdAt)}</div>
        </div>
      `;
    })
    .join('');

  if (hasPending) {
    box.innerHTML += `
      <div class="pending-banner" style="align-self:flex-start;">
        ⏳ Tin nhắn đã gửi tới Pythaverse. Đang chờ nhân sự duyệt câu trả lời ở tab "Hộp thư duyệt"...
      </div>
    `;
  }
  box.scrollTop = box.scrollHeight;
}

async function loadMediaAssets() {
  const data = await api('/api/media');
  state.mediaAssets = data.media || [];
  if ($('#media-count-title')) $('#media-count-title').textContent = String(state.mediaAssets.length);
  if ($('#stat-media')) $('#stat-media').textContent = String(state.mediaAssets.length);
  const manualSelect = $('#manual-media-select');
  if (manualSelect) {
    const prevVal = manualSelect.value;
    manualSelect.innerHTML = [
      `<option value="">🖼️ Gửi kèm ảnh...</option>`,
      ...state.mediaAssets.map((a) => `<option value="${a.id}">${esc(a.category)}: ${esc(a.name)}</option>`),
    ].join('');
    if (prevVal && state.mediaAssets.some((a) => String(a.id) === prevVal)) {
      manualSelect.value = prevVal;
    }
  }
  renderMediaLibrary();
  if (state.selectedDetail) {
    renderDraftReview();
  }
}

function renderMediaLibrary() {
  const filterBar = $('#media-cat-filters');
  const grid = $('#media-grid');
  if (!filterBar || !grid) return;

  const categories = Array.from(new Set(state.mediaAssets.map((a) => a.category || 'Khác'))).sort();
  filterBar.innerHTML = [
    `<button type="button" class="filter-chip ${state.mediaCategoryFilter === 'all' ? 'active' : ''}" data-media-cat="all">Tất cả (${state.mediaAssets.length})</button>`,
    ...categories.map(
      (cat) =>
        `<button type="button" class="filter-chip ${state.mediaCategoryFilter === cat ? 'active' : ''}" data-media-cat="${esc(cat)}">${esc(cat)}</button>`,
    ),
  ].join('');

  filterBar.querySelectorAll('[data-media-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mediaCategoryFilter = btn.dataset.mediaCat;
      renderMediaLibrary();
    });
  });

  const q = state.mediaSearch.trim().toLowerCase();
  const filtered = state.mediaAssets.filter((a) => {
    if (state.mediaCategoryFilter !== 'all' && a.category !== state.mediaCategoryFilter) return false;
    if (!q) return true;
    return `${a.name} ${a.category} ${a.tags} ${a.description}`.toLowerCase().includes(q);
  });

  if (filtered.length === 0) {
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">Chưa có hình ảnh nào phù hợp. Hãy tải ảnh lên ở cột bên trái để AI gợi ý cho phụ huynh!</div>`;
    return;
  }

  grid.innerHTML = filtered
    .map(
      (a) => `
      <div class="media-card">
        <a href="${esc(a.url)}" target="_blank" rel="noopener" class="media-card-thumb">
          <img src="${esc(a.url)}" alt="${esc(a.name)}" loading="lazy" />
        </a>
        <div class="media-card-body">
          <div class="media-card-cat">${esc(a.category)}</div>
          <div class="media-card-title">${esc(a.name)}</div>
          ${a.tags ? `<div class="media-card-tags">🏷️ ${esc(a.tags)}</div>` : ''}
          ${a.description ? `<div class="media-card-desc">${esc(a.description)}</div>` : ''}
          <div class="faq-card-foot" style="margin-top:auto;padding-top:6px;">
            <span>#${a.id} · ${Math.max(1, Math.round((a.sizeBytes || 0) / 1024))}KB</span>
            <button type="button" class="btn btn-danger" style="padding:3px 8px;font-size:11px;" data-del-media="${a.id}">Xóa</button>
          </div>
        </div>
      </div>
    `,
    )
    .join('');

  grid.querySelectorAll('[data-del-media]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.delMedia);
      await api(`/api/media/${id}`, { method: 'DELETE' });
      showToast('Đã xóa ảnh khỏi danh mục.', 'info');
      await loadMediaAssets();
    });
  });
}

function renderSimImagePreview() {
  const box = $('#sim-image-preview');
  if (!box) return;
  if (!state.simImageDataUrl) {
    box.classList.add('hidden');
    box.innerHTML = '';
    return;
  }
  box.classList.remove('hidden');
  box.innerHTML = `
    <img src="${esc(state.simImageDataUrl)}" alt="Ảnh đính kèm" />
    <span>Ảnh sẵn sàng gửi kèm</span>
    <button type="button" id="sim-clear-img-btn" class="btn btn-danger" style="padding:2px 8px;font-size:11px;">✕ Bỏ ảnh</button>
  `;
  $('#sim-clear-img-btn')?.addEventListener('click', () => {
    state.simImageDataUrl = null;
    if ($('#sim-image-input')) $('#sim-image-input').value = '';
    renderSimImagePreview();
  });
}

async function loadFaqs() {
  const data = await api('/api/faqs');
  state.faqs = data.faqs || [];
  $('#faq-count-title').textContent = String(state.faqs.length);
  $('#stat-faqs').textContent = String(state.faqs.length);

  const list = $('#faq-list');
  if (state.faqs.length === 0) {
    list.innerHTML = `<div class="empty-state">Chưa có FAQ nào. Bạn có thể thêm ở bên trái hoặc tích "Lưu vào Kho FAQ chuẩn" khi duyệt tin nhắn.</div>`;
    return;
  }

  list.innerHTML = state.faqs
    .map(
      (f) => `
      <div class="faq-card">
        <div class="faq-card-q">❓ ${esc(f.question)}</div>
        <div class="faq-card-a">${esc(f.answer)}</div>
        <div class="faq-card-foot">
          <span>Bởi ${esc(f.createdBy || 'Staff')} · ${formatTime(f.createdAt)}</span>
          <button class="btn btn-danger" style="padding:4px 10px;font-size:11.5px;" data-del-faq="${f.id}">Xóa</button>
        </div>
      </div>
    `,
    )
    .join('');

  $$('[data-del-faq]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.delFaq);
      await api(`/api/faqs/${id}`, { method: 'DELETE' });
      showToast('Đã xóa FAQ.', 'info');
      await loadFaqs();
    });
  });
}

async function loadKnowledgeInfo() {
  const data = await api('/api/knowledge');
  const box = $('#knowledge-summary-box');
  if (box) {
    box.innerHTML = `
      <p>File tổng hợp nền: <code>${esc(data.path)}</code> (${data.charCount.toLocaleString('vi-VN')} ký tự · ${data.sectionCount} mục).</p>
      <p>Tài liệu gốc đã nạp (${data.sourceFiles.length} file): ${data.sourceFiles.map((f) => `<code>${esc(f)}</code>`).join(' ')}</p>
    `;
  }
  const baseFooter = $('#doc-base-summary');
  if (baseFooter) {
    baseFooter.innerHTML = `📚 <strong>Kho thể lệ nền mặc định:</strong> ${data.sourceFiles.length} file PDF AIROC 2026 (${data.charCount.toLocaleString('vi-VN')} ký tự) — luôn hoạt động song song. Các tài liệu bạn thêm ở trên sẽ có <strong>quyền ưu tiên cao hơn</strong> khi có thông báo mới.`;
  }
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Không đọc được file từ máy.'));
    reader.onload = () => resolve(String(reader.result || ''));
    reader.readAsDataURL(file);
  });
}

function resetDocForm() {
  state.editingDocId = null;
  $('#doc-create-form')?.reset();
  if ($('#doc-category')) $('#doc-category').value = 'Cập nhật mới nhất';
  if ($('#doc-priority')) $('#doc-priority').value = '100';
  if ($('#doc-form-heading')) $('#doc-form-heading').textContent = '📄 Tải tài liệu mới cho AI tự cập nhật';
  if ($('#doc-submit-btn')) $('#doc-submit-btn').textContent = '⬆️ Lưu & Tự cập nhật AI ngay';
  $('#doc-cancel-edit-btn')?.classList.add('hidden');
  if ($('#doc-extract-status')) $('#doc-extract-status').textContent = '';
}

async function loadKnowledgeDocs() {
  const data = await api('/api/knowledge/docs');
  state.knowledgeDocs = data.docs || [];
  const activeCount = state.knowledgeDocs.filter((d) => d.isActive).length;
  if ($('#stat-docs')) $('#stat-docs').textContent = String(activeCount);
  if ($('#doc-count-title')) $('#doc-count-title').textContent = String(state.knowledgeDocs.length);
  renderKnowledgeDocs();
}

function renderKnowledgeDocs() {
  const list = $('#doc-list');
  if (!list) return;
  const q = state.docSearch.trim().toLowerCase();
  const filtered = state.knowledgeDocs.filter((d) => {
    if (!q) return true;
    return `${d.title} ${d.category} ${d.sourceFilename || ''} ${d.content}`.toLowerCase().includes(q);
  });

  if (filtered.length === 0) {
    list.innerHTML = `<div class="empty-state">Chưa có tài liệu cập nhật nào. Hãy chọn file (Word/PDF/TXT/Ảnh) hoặc dán thông báo mới ở cột bên trái để AI tự học ngay!</div>`;
    return;
  }

  list.innerHTML = filtered
    .map(
      (d) => `
      <div class="doc-card ${d.isActive ? '' : 'doc-card-inactive'}">
        <div class="doc-badges">
          <span class="badge ${d.priority >= 150 ? 'badge-low' : 'badge-messenger'}">${d.priority >= 150 ? '🔥 Ưu tiên cao' : '📌 Chuẩn'} (${d.priority})</span>
          <span class="badge badge-high">${esc(d.category)}</span>
          <span class="badge ${d.isActive ? 'badge-high' : 'badge-medium'}">${d.isActive ? '✅ AI đang dùng' : '⏸️ Đang tắt'}</span>
          ${d.sourceFilename ? `<span class="muted" style="font-size:11.5px;">📎 ${esc(d.sourceFilename)}</span>` : ''}
        </div>
        <div class="faq-card-q">${esc(d.title)}</div>
        <div class="doc-content-preview">${esc(d.content.slice(0, 600))}${d.content.length > 600 ? '\n...' : ''}</div>
        <div class="faq-card-foot">
          <span>Bởi ${esc(d.createdBy || 'Staff')} · ${d.charCount.toLocaleString('vi-VN')} ký tự · ${formatTime(d.updatedAt)}</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn btn-outline" style="padding:4px 9px;font-size:11.5px;" data-edit-doc="${d.id}">✏️ Sửa</button>
            <button type="button" class="btn btn-secondary" style="padding:4px 9px;font-size:11.5px;" data-toggle-doc="${d.id}">${d.isActive ? '⏸️ Tạm tắt' : '▶️ Bật lại'}</button>
            <button type="button" class="btn btn-danger" style="padding:4px 9px;font-size:11.5px;" data-del-doc="${d.id}">🗑️ Xóa</button>
          </div>
        </div>
      </div>
    `,
    )
    .join('');

  list.querySelectorAll('[data-edit-doc]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.editDoc);
      const doc = state.knowledgeDocs.find((x) => x.id === id);
      if (!doc) return;
      state.editingDocId = doc.id;
      $('#doc-title').value = doc.title;
      $('#doc-category').value = doc.category;
      $('#doc-priority').value = doc.priority >= 150 ? '200' : '100';
      $('#doc-content').value = doc.content;
      if ($('#doc-form-heading')) $('#doc-form-heading').textContent = `✏️ Sửa tài liệu #${doc.id}`;
      if ($('#doc-submit-btn')) $('#doc-submit-btn').textContent = '💾 Lưu cập nhật cho AI';
      $('#doc-cancel-edit-btn')?.classList.remove('hidden');
      $('#doc-content')?.focus();
    });
  });

  list.querySelectorAll('[data-toggle-doc]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.toggleDoc);
      const doc = state.knowledgeDocs.find((x) => x.id === id);
      if (!doc) return;
      await api(`/api/knowledge/docs/${id}`, {
        method: 'POST',
        body: JSON.stringify({ isActive: !doc.isActive }),
      });
      showToast(doc.isActive ? 'Đã tạm tắt tài liệu này khỏi AI.' : 'Đã bật lại tài liệu cho AI sử dụng.', 'info');
      await Promise.all([loadKnowledgeDocs(), loadStatus()]);
    });
  });

  list.querySelectorAll('[data-del-doc]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.delDoc);
      if (!confirm('Xóa vĩnh viễn tài liệu này khỏi trí nhớ AI?')) return;
      await api(`/api/knowledge/docs/${id}`, { method: 'DELETE' });
      if (state.editingDocId === id) resetDocForm();
      showToast('Đã xóa tài liệu.', 'info');
      await Promise.all([loadKnowledgeDocs(), loadStatus()]);
    });
  });
}

async function loadAdminBridgeConfig() {
  const box = $('#admin-bridge-box');
  if (!box) return;
  if (state.authEnabled && state.currentUser?.role !== 'admin') {
    box.classList.add('hidden');
    return;
  }
  try {
    const data = await api('/api/bridge/admin-key');
    $('#setup-server-url').value = window.location.origin;
    const keyInput = $('#setup-bridge-key');
    keyInput.value = data.bridgeApiKey || '';
    keyInput.placeholder = data.required ? 'Bridge API Key' : 'Không bắt buộc (đang tắt BRIDGE_API_KEY)';
    $('#setup-bridge-status').textContent = formatBridgeStatusText(data.extension);
    box.classList.remove('hidden');
  } catch {
    box.classList.add('hidden');
  }
}

function switchTab(tabName) {
  if (!tabName) return;
  $$('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabName));
  $$('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabName}`));
  if (tabName === 'simulator') {
    void renderSimulatorPhoneIfMatching();
  } else if (tabName === 'setup') {
    void loadAdminBridgeConfig();
  } else if (tabName === 'docs') {
    void loadKnowledgeDocs();
  }
}

function setupEvents() {
  // Tabs
  $$('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchTab(btn.dataset.tab);
    });
  });

  $$('[data-jump-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchTab(btn.dataset.jumpTab);
    });
  });

  $('#btn-copy-server-url')?.addEventListener('click', async () => {
    const val = $('#setup-server-url').value.trim();
    if (!val) return;
    await navigator.clipboard.writeText(val);
    showToast('Đã copy Server URL!', 'success');
  });

  $('#btn-toggle-bridge-key')?.addEventListener('click', () => {
    const input = $('#setup-bridge-key');
    const btn = $('#btn-toggle-bridge-key');
    if (input.type === 'password') {
      input.type = 'text';
      btn.textContent = '🙈 Ẩn';
    } else {
      input.type = 'password';
      btn.textContent = '👁️ Hiện';
    }
  });

  $('#btn-copy-bridge-key')?.addEventListener('click', async () => {
    const val = $('#setup-bridge-key').value.trim();
    if (!val) {
      showToast('Server hiện không yêu cầu Bridge Key (đang để trống).', 'info');
      return;
    }
    await navigator.clipboard.writeText(val);
    showToast('Đã copy Bridge API Key!', 'success');
  });

  $('#prof-cancel-btn')?.addEventListener('click', () => {
    $('#profile-editor-form')?.classList.add('hidden');
  });

  $('#profile-editor-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.selectedConvId) return;
    const displayName = $('#prof-name').value.trim();
    const parentProfile = {
      parentName: displayName || undefined,
      age: $('#prof-age').value.trim() || undefined,
      hometown: $('#prof-hometown').value.trim() || undefined,
      childAge: $('#prof-child-age').value.trim() || undefined,
      phone: $('#prof-phone').value.trim() || undefined,
      profileUrl: $('#prof-url').value.trim() || undefined,
      notes: $('#prof-notes').value.trim() || undefined,
    };
    try {
      const res = await api(`/api/conversations/${state.selectedConvId}/profile`, {
        method: 'POST',
        body: JSON.stringify({ displayName, parentProfile }),
      });
      if (state.selectedDetail && res.conversation) {
        state.selectedDetail.conversation = res.conversation;
      }
      $('#profile-editor-form')?.classList.add('hidden');
      renderChatDetail();
      await loadConversations();
      showToast('Đã lưu hồ sơ phụ huynh vào cơ sở dữ liệu!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Filters
  $$('.filter-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      $$('.filter-chip').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.statusFilter = btn.dataset.status;
      void loadConversations();
    });
  });

  $$('.channel-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      $$('.channel-chip').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.channelFilter = btn.dataset.channel;
      void loadConversations();
    });
  });

  $('#search-input').addEventListener('input', (e) => {
    state.search = e.target.value;
    void loadConversations();
  });

  // Manual reply
  $('#manual-reply-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.selectedConvId) return;
    const input = $('#manual-reply-input');
    const mediaSelect = $('#manual-media-select');
    const text = input.value.trim();
    const selectedMediaId = Number(mediaSelect?.value || 0);
    const mediaIds = selectedMediaId > 0 ? [selectedMediaId] : [];
    if (!text && mediaIds.length === 0) return;
    try {
      await api(`/api/conversations/${state.selectedConvId}/manual-reply`, {
        method: 'POST',
        body: JSON.stringify({ text, mediaIds, reviewerName: getReviewerName() }),
      });
      input.value = '';
      if (mediaSelect) mediaSelect.value = '';
      showToast('Đã gửi phản hồi thủ công.', 'success');
      await Promise.all([selectConversation(state.selectedConvId), loadConversations(), loadStatus()]);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Simulator channel buttons
  $$('.sim-ch-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      $$('.sim-ch-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.simChannel = btn.dataset.simCh;
      $('#sim-user-id').value = `sim_${state.simChannel}_parent_1`;
      $('#sim-display-name').value = `Phụ huynh Test (${state.simChannel})`;
      const badge = $('#sim-phone-badge');
      badge.className = `badge badge-${state.simChannel}`;
      badge.textContent =
        state.simChannel === 'messenger'
          ? '🔵 Messenger'
          : state.simChannel === 'whatsapp'
            ? '🟢 WhatsApp'
            : '✈️ Telegram';
      void renderSimulatorPhoneIfMatching();
    });
  });

  async function sendSimulatorMessage(text, imageDataUrl = null) {
    const res = await api('/api/simulator/send', {
      method: 'POST',
      body: JSON.stringify({
        simulatedChannel: state.simChannel,
        userId: $('#sim-user-id').value.trim(),
        displayName: $('#sim-display-name').value.trim(),
        text,
        imageDataUrl: imageDataUrl || undefined,
        immediate: true,
      }),
    });
    showToast('AI đã soạn bản nháp! Sang tab "Hộp thư duyệt" để phê duyệt gửi.', 'info');
    await Promise.all([loadConversations(), loadStatus()]);
    if (res.conversation?.id) {
      await selectConversation(res.conversation.id);
    }
    await renderSimulatorPhoneIfMatching();
  }

  $('#sim-image-btn')?.addEventListener('click', () => {
    $('#sim-image-input')?.click();
  });

  $('#sim-image-input')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      state.simImageDataUrl = await compressImageFile(file);
      renderSimImagePreview();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('#sim-send-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('#sim-message-input');
    const text = input.value.trim();
    const imgData = state.simImageDataUrl;
    if (!text && !imgData) return;
    input.value = '';
    state.simImageDataUrl = null;
    if ($('#sim-image-input')) $('#sim-image-input').value = '';
    renderSimImagePreview();
    try {
      await sendSimulatorMessage(text, imgData);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $$('.prompt-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      void sendSimulatorMessage(btn.dataset.prompt).catch((err) => showToast(err.message, 'error'));
    });
  });

  $('#sim-echo-btn').addEventListener('click', async () => {
    try {
      await api('/api/simulator/echo', {
        method: 'POST',
        body: JSON.stringify({
          simulatedChannel: state.simChannel,
          userId: $('#sim-user-id').value.trim(),
          displayName: $('#sim-display-name').value.trim(),
        }),
      });
      showToast('Đã giả lập Echo: nháp đang chờ của hội thoại này đã tự động hủy!', 'success');
      await Promise.all([loadConversations(), loadStatus()]);
      if (state.selectedConvId) {
        await selectConversation(state.selectedConvId);
      }
      await renderSimulatorPhoneIfMatching();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // FAQ form
  $('#faq-create-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const question = $('#faq-question').value.trim();
    const answer = $('#faq-answer').value.trim();
    if (!question || !answer) {
      showToast('Vui lòng nhập đủ câu hỏi và câu trả lời.', 'error');
      return;
    }
    try {
      await api('/api/faqs', {
        method: 'POST',
        body: JSON.stringify({ question, answer, createdBy: getReviewerName() }),
      });
      $('#faq-question').value = '';
      $('#faq-answer').value = '';
      showToast('Đã lưu FAQ chuẩn mới.', 'success');
      await loadFaqs();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Media library upload & search
  $('#media-file')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await compressImageFile(file);
      state.pendingMediaDataUrl = dataUrl;
      const previewWrap = $('#media-preview-wrap');
      const previewImg = $('#media-preview-img');
      if (previewImg && previewWrap) {
        previewImg.src = dataUrl;
        previewWrap.classList.remove('hidden');
      }
      if ($('#media-name') && !$('#media-name').value.trim()) {
        $('#media-name').value = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('#media-create-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.pendingMediaDataUrl) {
      showToast('Vui lòng chọn file ảnh trước.', 'error');
      return;
    }
    const btn = $('#media-submit-btn');
    btn.disabled = true;
    try {
      await api('/api/media', {
        method: 'POST',
        body: JSON.stringify({
          name: $('#media-name').value.trim(),
          category: $('#media-category').value.trim(),
          tags: $('#media-tags').value.trim(),
          description: $('#media-desc').value.trim(),
          dataUrl: state.pendingMediaDataUrl,
        }),
      });
      $('#media-create-form').reset();
      $('#media-category').value = 'Robot Leanbot';
      $('#media-preview-wrap')?.classList.add('hidden');
      state.pendingMediaDataUrl = null;
      showToast('Đã lưu ảnh chuẩn vào Danh mục ảnh!', 'success');
      await loadMediaAssets();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  $('#media-search')?.addEventListener('input', (e) => {
    state.mediaSearch = e.target.value;
    renderMediaLibrary();
  });

  async function extractDocFileIntoForm() {
    const file = $('#doc-file')?.files?.[0];
    if (!file) return;
    const statusEl = $('#doc-extract-status');
    const extractBtn = $('#doc-extract-btn');
    if (statusEl) statusEl.textContent = `⏳ Đang đọc "${file.name}"...`;
    if (extractBtn) extractBtn.disabled = true;
    try {
      const isPlainImg = file.type.startsWith('image/');
      const fileDataUrl = isPlainImg ? await compressImageFile(file, 1600, 0.85) : await readFileAsDataUrl(file);
      const res = await api('/api/knowledge/extract', {
        method: 'POST',
        body: JSON.stringify({ fileName: file.name, fileDataUrl }),
      });
      if ($('#doc-title') && !$('#doc-title').value.trim()) {
        $('#doc-title').value = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
      }
      if ($('#doc-content')) {
        $('#doc-content').value = res.text || '';
      }
      if (statusEl) {
        statusEl.textContent = `✅ Đã đọc ${(res.text || '').length.toLocaleString('vi-VN')} ký tự từ "${file.name}" (${res.method}). Bạn có thể sửa rồi bấm Lưu.`;
      }
    } catch (err) {
      if (statusEl) statusEl.textContent = `⚠️ ${err.message}`;
      showToast(err.message, 'error');
    } finally {
      if (extractBtn) extractBtn.disabled = false;
    }
  }

  $('#doc-file')?.addEventListener('change', () => {
    void extractDocFileIntoForm();
  });

  $('#doc-extract-btn')?.addEventListener('click', () => {
    void extractDocFileIntoForm();
  });

  $('#doc-cancel-edit-btn')?.addEventListener('click', () => {
    resetDocForm();
  });

  $('#doc-create-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#doc-submit-btn');
    btn.disabled = true;
    try {
      const file = $('#doc-file')?.files?.[0];
      if (!$('#doc-content').value.trim() && file) {
        await extractDocFileIntoForm();
      }
      const title = $('#doc-title').value.trim();
      const category = $('#doc-category').value.trim();
      const priority = Number($('#doc-priority').value || 100);
      const content = $('#doc-content').value.trim();
      if (!title || !content) {
        showToast('Vui lòng nhập tiêu đề và nội dung tài liệu.', 'error');
        return;
      }

      if (state.editingDocId) {
        await api(`/api/knowledge/docs/${state.editingDocId}`, {
          method: 'POST',
          body: JSON.stringify({ title, category, priority, content }),
        });
        showToast('Đã cập nhật tài liệu — AI đã tự học nội dung mới!', 'success');
      } else {
        await api('/api/knowledge/docs', {
          method: 'POST',
          body: JSON.stringify({
            title,
            category,
            priority,
            content,
            fileName: file ? file.name : null,
          }),
        });
        showToast('Đã lưu tài liệu mới — AI đã tự cập nhật ngay lập tức!', 'success');
      }
      resetDocForm();
      await Promise.all([loadKnowledgeDocs(), loadStatus()]);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  $('#doc-search')?.addEventListener('input', (e) => {
    state.docSearch = e.target.value;
    renderKnowledgeDocs();
  });

  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('#login-error');
    errBox.classList.add('hidden');
    const btn = $('#login-submit-btn');
    btn.disabled = true;
    try {
      const res = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          username: $('#login-username').value.trim(),
          password: $('#login-password').value,
        }),
      });
      state.currentUser = res.user;
      $('#login-password').value = '';
      hideLoginOverlay();
      updateUserBar();
      await startAuthorizedSession();
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    } finally {
      btn.disabled = false;
    }
  });

  $('#btn-logout').addEventListener('click', async () => {
    try {
      await api('/api/auth/logout', { method: 'POST', body: '{}' });
    } catch {
      // ignore
    }
    if (state.sse) {
      state.sse.close();
      state.sse = null;
    }
    state.currentUser = null;
    $('#admin-bridge-box')?.classList.add('hidden');
    updateUserBar();
    showLoginOverlay();
  });

  $('#btn-change-pw').addEventListener('click', () => {
    $('#cpw-error').classList.add('hidden');
    $('#cpw-current').value = '';
    $('#cpw-next').value = '';
    $('#change-pw-overlay').classList.remove('hidden');
  });

  $('#cpw-cancel').addEventListener('click', () => {
    $('#change-pw-overlay').classList.add('hidden');
  });

  $('#change-pw-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('#cpw-error');
    errBox.classList.add('hidden');
    try {
      await api('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword: $('#cpw-current').value,
          newPassword: $('#cpw-next').value,
        }),
      });
      $('#change-pw-overlay').classList.add('hidden');
      showToast('Đã đổi mật khẩu thành công!', 'success');
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  });

  $('#user-create-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/users', {
        method: 'POST',
        body: JSON.stringify({
          username: $('#new-username').value.trim(),
          displayName: $('#new-display-name').value.trim(),
          password: $('#new-password').value,
          role: $('#new-role').value,
        }),
      });
      $('#new-username').value = '';
      $('#new-display-name').value = '';
      $('#new-password').value = '';
      showToast('Đã tạo tài khoản nhân sự mới!', 'success');
      await loadUsers();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

function updateUserBar() {
  const pill = $('#current-user-pill');
  const btnPw = $('#btn-change-pw');
  const btnOut = $('#btn-logout');
  const tabUsers = $('#tab-btn-users');

  if (!state.authEnabled) {
    pill.textContent = '👤 Local Mode (tắt đăng nhập)';
    btnPw.classList.add('hidden');
    btnOut.classList.add('hidden');
    tabUsers.classList.add('hidden');
    return;
  }

  if (state.currentUser) {
    const roleLabel = state.currentUser.role === 'admin' ? 'Admin' : 'Duyệt tin';
    pill.textContent = `👤 ${state.currentUser.displayName} (${roleLabel})`;
    btnPw.classList.remove('hidden');
    btnOut.classList.remove('hidden');
    tabUsers.classList.toggle('hidden', state.currentUser.role !== 'admin');
  } else {
    pill.textContent = 'Chưa đăng nhập';
    btnPw.classList.add('hidden');
    btnOut.classList.add('hidden');
    tabUsers.classList.add('hidden');
  }
}

async function loadUsers() {
  if (state.currentUser?.role !== 'admin') return;
  const data = await api('/api/users');
  state.users = data.users || [];
  const list = $('#users-list');
  if (!list) return;
  list.innerHTML = state.users
    .map((u) => {
      const isMe = u.id === state.currentUser?.id;
      const roleText = u.role === 'admin' ? 'Quản trị viên (Admin)' : 'Nhân sự duyệt (Reviewer)';
      return `
        <div class="faq-card">
          <div class="faq-card-q">👤 ${esc(u.displayName)} (<code>${esc(u.username)}</code>)</div>
          <div class="faq-card-foot">
            <span>Vai trò: ${roleText}</span>
            ${
              isMe
                ? '<span class="badge badge-ok">Đang đăng nhập</span>'
                : `<button class="btn btn-danger" style="padding:4px 10px;font-size:11.5px;" data-del-user="${u.id}">Xóa</button>`
            }
          </div>
        </div>
      `;
    })
    .join('');

  $$('[data-del-user]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.delUser);
      await api(`/api/users/${id}`, { method: 'DELETE' });
      showToast('Đã xóa tài khoản.', 'info');
      await loadUsers();
    });
  });
}

function setupSse() {
  if (state.sse) {
    state.sse.close();
  }
  const es = new EventSource('/api/events');
  state.sse = es;
  const refresh = async (payload) => {
    await Promise.all([loadConversations(), loadStatus()]);
    const convId = payload?.conversationId || payload?.conversation?.id;
    if (convId && convId === state.selectedConvId) {
      await selectConversation(convId, true);
    }
    await renderSimulatorPhoneIfMatching();
  };

  for (const evtName of ['conversation_updated', 'message_created', 'draft_created', 'draft_updated', 'outbox_updated']) {
    es.addEventListener(evtName, (e) => {
      try {
        const data = JSON.parse(e.data);
        void refresh(data);
      } catch {
        void refresh({});
      }
    });
  }

  es.addEventListener('presence_updated', (e) => {
    try {
      const data = JSON.parse(e.data);
      const conv = state.conversations.find((c) => c.id === data.conversationId);
      if (conv) {
        conv.claimedBy = data.claimedBy;
        renderConversationList();
      }
      if (state.selectedDetail?.conversation?.id === data.conversationId) {
        state.selectedDetail.conversation.claimedBy = data.claimedBy;
        renderDraftReview();
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener('bridge_status', () => {
    void loadStatus();
  });

  es.addEventListener('faq_updated', () => {
    void loadFaqs();
  });

  es.addEventListener('media_updated', () => {
    void loadMediaAssets();
  });

  es.addEventListener('knowledge_updated', () => {
    void loadKnowledgeDocs();
  });

  es.addEventListener('conversation_deleted', (e) => {
    try {
      const data = JSON.parse(e.data);
      if (data?.conversationId && data.conversationId === state.selectedConvId) {
        state.selectedConvId = null;
        state.selectedDetail = null;
        renderChatDetail();
        renderDraftReview();
      }
    } catch {
      // ignore
    }
    void loadConversations();
  });
}

async function startAuthorizedSession() {
  await loadStatus();
  if (state.appStatus?.realtimeMode !== 'polling') {
    setupSse();
  }
  const tasks = [loadConversations(), loadFaqs(), loadMediaAssets(), loadKnowledgeDocs(), loadKnowledgeInfo()];
  if (!state.authEnabled || state.currentUser?.role === 'admin') {
    tasks.push(loadUsers(), loadAdminBridgeConfig());
  }
  await Promise.all(tasks);

  if (!state.pollStarted) {
    state.pollStarted = true;
    // Safety background sync every 3s + renew active claim every ~24s
    let tick = 0;
    setInterval(async () => {
      if (state.authEnabled && !state.currentUser) return;
      tick += 1;
      try {
        const prevSelected = state.conversations.find((c) => c.id === state.selectedConvId);
        const prevMediaCount = state.mediaAssets.length;
        const prevActiveDocCount = state.knowledgeDocs.filter((d) => d.isActive).length;
        await Promise.all([loadStatus(), loadConversations()]);
        if ((state.appStatus?.stats?.mediaCount ?? prevMediaCount) !== prevMediaCount) {
          await loadMediaAssets();
        }
        if ((state.appStatus?.stats?.knowledgeDocCount ?? prevActiveDocCount) !== prevActiveDocCount) {
          await loadKnowledgeDocs();
        }
        const nextSelected = state.conversations.find((c) => c.id === state.selectedConvId);
        if (
          nextSelected &&
          (!prevSelected ||
            nextSelected.updatedAt !== prevSelected.updatedAt ||
            nextSelected.pendingDraftCount !== prevSelected.pendingDraftCount)
        ) {
          await selectConversation(nextSelected.id, true);
        }
        if (state.selectedConvId && tick % 8 === 0) {
          void api(`/api/conversations/${state.selectedConvId}/claim`, { method: 'POST', body: '{}' }).catch(() => {});
        }
      } catch {
        // ignore transient poll errors
      }
    }, 3000);
  }
}

async function init() {
  setupEvents();
  try {
    const me = await api('/api/auth/me');
    state.authEnabled = Boolean(me.authEnabled);
    state.currentUser = me.user || null;
    updateUserBar();

    if (state.authEnabled && !state.currentUser) {
      showLoginOverlay();
      return;
    }
    hideLoginOverlay();
    await startAuthorizedSession();
  } catch (err) {
    showLoginOverlay(err.message);
  }
}

void init();
