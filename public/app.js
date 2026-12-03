const state = {
  conversations: [],
  selectedConvId: null,
  selectedDetail: null,
  statusFilter: 'all',
  channelFilter: 'all',
  search: '',
  simChannel: 'messenger',
  faqs: [],
  users: [],
  appStatus: null,
  authEnabled: true,
  currentUser: null,
  sse: null,
  pollStarted: false,
  lastPendingCount: null,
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

function renderChatDetail() {
  const detail = state.selectedDetail;
  const header = $('#chat-header');
  const box = $('#chat-messages');
  const manualForm = $('#manual-reply-form');

  if (!detail) {
    header.innerHTML = `<div class="empty-state-inline">Chọn một hội thoại bên trái để xem chi tiết</div>`;
    box.innerHTML = '';
    manualForm.classList.add('hidden');
    return;
  }

  const { conversation, messages, drafts } = detail;
  const p = conversation.parentProfile || {};
  const openOrigLink = conversation.threadUrl
    ? `<a class="btn btn-outline thread-link" href="${esc(conversation.threadUrl)}" target="_blank" rel="noopener">🔗 Mở chat gốc</a>`
    : '';
  const fbProfileLink = p.profileUrl
    ? `<a class="btn btn-outline thread-link" href="${esc(p.profileUrl)}" target="_blank" rel="noopener">👤 Trang FB</a>`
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
      ${channelBadge(conversation)}
    </div>
  `;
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

  box.scrollTop = box.scrollHeight;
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
    const confLabel =
      pendingDraft.confidence === 'high'
        ? 'Độ tin cậy: CAO'
        : pendingDraft.confidence === 'low'
          ? 'Độ tin cậy: THẤP'
          : 'Độ tin cậy: TRUNG BÌNH';
    const engineLabel =
      pendingDraft.aiEngine === 'gemini' ? '✨ Gemini AI' : '🧪 Local Fallback';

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
          body: JSON.stringify({ editedText, reviewerName, saveAsFaq, faqQuestion }),
        });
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
  box.innerHTML = `
    <p>File tổng hợp: <code>${esc(data.path)}</code> (${data.charCount.toLocaleString('vi-VN')} ký tự · ${data.sectionCount} mục).</p>
    <p>Tài liệu gốc đã nạp (${data.sourceFiles.length} file): ${data.sourceFiles.map((f) => `<code>${esc(f)}</code>`).join(' ')}</p>
  `;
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

function setupEvents() {
  // Tabs
  $$('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      $$('.tab-btn').forEach((b) => b.classList.remove('active'));
      $$('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      $(`#tab-${btn.dataset.tab}`).classList.add('active');
      if (btn.dataset.tab === 'simulator') {
        void renderSimulatorPhoneIfMatching();
      } else if (btn.dataset.tab === 'setup') {
        void loadAdminBridgeConfig();
      }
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
    const text = input.value.trim();
    if (!text) return;
    try {
      await api(`/api/conversations/${state.selectedConvId}/manual-reply`, {
        method: 'POST',
        body: JSON.stringify({ text, reviewerName: getReviewerName() }),
      });
      input.value = '';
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

  async function sendSimulatorMessage(text) {
    const res = await api('/api/simulator/send', {
      method: 'POST',
      body: JSON.stringify({
        simulatedChannel: state.simChannel,
        userId: $('#sim-user-id').value.trim(),
        displayName: $('#sim-display-name').value.trim(),
        text,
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

  $('#sim-send-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('#sim-message-input');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    try {
      await sendSimulatorMessage(text);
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
}

async function startAuthorizedSession() {
  await loadStatus();
  if (state.appStatus?.realtimeMode !== 'polling') {
    setupSse();
  }
  const tasks = [loadConversations(), loadFaqs(), loadKnowledgeInfo()];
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
        await Promise.all([loadStatus(), loadConversations()]);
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
