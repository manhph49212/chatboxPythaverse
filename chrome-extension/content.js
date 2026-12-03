(() => {
  if (window.__PYTHAVERSE_AIROC_EXT_LOADED__) {
    return;
  }
  window.__PYTHAVERSE_AIROC_EXT_LOADED__ = true;

  function detectPlatformInfo() {
    const host = location.hostname.toLowerCase();
    if (host.includes('business.facebook.com')) return { key: 'messenger', label: 'Meta Business Suite' };
    if (host.includes('messenger.com') || host.includes('facebook.com')) return { key: 'messenger', label: 'Facebook Messenger' };
    if (host.includes('whatsapp.com')) return { key: 'whatsapp', label: 'WhatsApp Web' };
    if (host.includes('telegram.org')) return { key: 'telegram', label: 'Telegram Web' };
    if (host.includes('zalo.me')) return { key: 'zalo', label: 'Zalo Web' };
    return { key: 'messenger', label: 'Web Chat' };
  }

  function simpleHash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  function isVisible(el) {
    if (!el || !(el instanceof HTMLElement)) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function sendRuntimeMessage(message) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(message, (resp) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(resp || { ok: false, error: 'Không có phản hồi từ extension.' });
      });
    });
  }

  function cleanMessageText(raw) {
    return (raw || '')
      .replace(/\u200b/g, '')
      .replace(/\s+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function findActiveComposer(shadowHost) {
    const selectors = [
      '[role="main"] [contenteditable="true"][role="textbox"]',
      '[contenteditable="true"][role="textbox"]',
      'div[contenteditable="true"][data-lexical-editor="true"]',
      'div[contenteditable="true"][aria-label]',
      'div[contenteditable="true"]',
      'textarea',
    ];

    let best = null;
    let bestScore = -1;

    for (const sel of selectors) {
      const candidates = Array.from(document.querySelectorAll(sel));
      for (const el of candidates) {
        if (shadowHost && shadowHost.contains(el)) continue;
        if (!isVisible(el)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < 120 || rect.height < 18) continue;

        const label = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('placeholder') || ''}`.toLowerCase();
        if (label.includes('tìm') || label.includes('search')) continue;

        let score = 0;
        if (rect.top > window.innerHeight * 0.45) score += 3;
        if (rect.left > window.innerWidth * 0.25) score += 2;
        if (
          label.includes('tin nhắn') ||
          label.includes('message') ||
          label.includes('nhập') ||
          label.includes('reply') ||
          label.includes('trả lời')
        ) {
          score += 4;
        }
        if (el.getAttribute('role') === 'textbox') score += 2;

        if (score > bestScore) {
          bestScore = score;
          best = el;
        }
      }
      if (best && bestScore >= 6) break;
    }

    return best;
  }

  function findConversationRoot(shadowHost) {
    const composer = findActiveComposer(shadowHost);
    if (!composer) return document.body;
    let p = composer.parentElement;
    let root = document.body;
    for (let i = 0; i < 9 && p && p !== document.body; i += 1) {
      const rect = p.getBoundingClientRect();
      if (rect.height > 320 && rect.width > 280 && rect.width < window.innerWidth * 0.85) {
        root = p;
        if (rect.height > window.innerHeight * 0.55) {
          break;
        }
      }
      p = p.parentElement;
    }
    return root;
  }

  function isIgnoredUiLabel(txt) {
    if (!txt) return true;
    const clean = txt.trim();
    if (clean.length < 2 || clean.length > 80) return true;
    return /^(Hộp thư|Inbox|Tất cả|All|Tất cả tin nhắn|All messages|Chưa đọc|Unread|Xong|Done|Spam|Chi tiết|Details|Giới thiệu|About|Thông tin liên hệ|Contact info|Xem trang cá nhân|View profile|Facebook|Instagram|Messenger|WhatsApp|Telegram|Zalo|Đang hoạt động|Active now|Hoạt động\b|Active\b|Ghi chú|Notes|Nhãn|Labels)$/i.test(
      clean,
    );
  }

  function isCustomerFacebookHref(href) {
    if (!href) return false;
    try {
      const u = new URL(href, location.origin);
      if (!/(?:^|\.)(facebook\.com|fb\.com)$/i.test(u.hostname)) return false;
      const p = u.pathname.toLowerCase();
      if (
        p === '/' ||
        /^\/(latest|messages|inbox|help|policies|settings|business|privacy|ads|legal|notifications|pages)\b/.test(p)
      ) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  function extractCustomerProfile(shadowHost, displayName, composerRect) {
    const profile = {};
    if (displayName && !/^(User |Khách |Phụ huynh \()/i.test(displayName)) {
      profile.parentName = displayName;
    }

    const panelLeft = Math.max((composerRect ? composerRect.right : window.innerWidth * 0.62) - 20, window.innerWidth * 0.6);
    if (window.innerWidth < 760) {
      return profile;
    }

    // 1. Facebook Profile URL inside right-side customer details panel
    const anchors = Array.from(document.querySelectorAll('a[href*="facebook.com"], a[href*="fb.com"]'));
    for (const a of anchors) {
      if (shadowHost && shadowHost.contains(a)) continue;
      if (!isVisible(a)) continue;
      const rect = a.getBoundingClientRect();
      if (rect.left < panelLeft || rect.top < 56) continue;
      if (isCustomerFacebookHref(a.href)) {
        profile.profileUrl = a.href;
        break;
      }
    }

    // 2. Visible bio / hometown / birthday / phone / email inside right-side customer panel
    const candidates = Array.from(document.querySelectorAll('span, div, p, li, a'));
    const seen = new Set();
    const noteParts = [];

    for (const el of candidates) {
      if (shadowHost && shadowHost.contains(el)) continue;
      if (!isVisible(el)) continue;
      if (el.closest('nav, [role="navigation"], [contenteditable="true"], textarea, input')) continue;

      const rect = el.getBoundingClientRect();
      if (rect.left < panelLeft || rect.top < 56 || rect.height > 120) continue;
      if (el.querySelector('span[dir="auto"], div[dir="auto"]')) continue;

      const txt = cleanMessageText(el.innerText || el.textContent || '');
      if (!txt || txt.length < 3 || txt.length > 160 || seen.has(txt)) continue;
      seen.add(txt);

      const hometownMatch = txt.match(
        /^(?:Sống tại|Đến từ|Quê quán|Quê|Thành phố|Nơi ở|Lives in|From|Hometown|City)\s*[:\-]?\s*(.+)$/i,
      );
      if (hometownMatch && !profile.hometown) {
        const val = hometownMatch[1].trim().replace(/^\b(?:tại|ở)\s+/i, '');
        if (val.length >= 2 && val.length <= 100) {
          profile.hometown = val;
        }
        continue;
      }

      const ageMatch = txt.match(
        /^(?:Sinh nhật|Ngày sinh|Sinh năm|Tuổi|Birthday|Born|Birth year)\s*[:\-]?\s*(.+)$/i,
      );
      if (ageMatch && !profile.age) {
        const val = ageMatch[1].trim();
        const yearHit = val.match(/\b(19[5-9]\d|200[0-6])\b/);
        if (yearHit) {
          const yr = Number.parseInt(yearHit[1], 10);
          const yrs = new Date().getFullYear() - yr;
          profile.age = yrs >= 18 && yrs <= 80 ? `${val} (${yrs} tuổi)` : val;
        } else if (val.length >= 2 && val.length <= 60) {
          profile.age = val;
        }
        continue;
      }

      if (!profile.phone) {
        const phoneHit = txt.match(/(?:\+84|0)(?:3|5|7|8|9)\d(?:[\s.-]?\d){7}/);
        if (phoneHit) {
          profile.phone = phoneHit[0].replace(/[\s.-]+/g, '');
        }
      }

      if (!profile.email) {
        const emailHit = txt.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
        if (emailHit) {
          profile.email = emailHit[0];
        }
      }

      const workMatch = txt.match(/^(?:Làm việc tại|Từng học tại|Học tại|Works at|Studied at)\s+(.+)$/i);
      if (workMatch && noteParts.length < 2) {
        noteParts.push(txt);
      }
    }

    if (noteParts.length > 0 && !profile.notes) {
      profile.notes = noteParts.join(' · ').slice(0, 220);
    }

    return profile;
  }

  function extractThreadIdentity(shadowHost, root) {
    const info = detectPlatformInfo();
    const url = new URL(location.href);

    let threadId = '';
    if (location.hostname.includes('business.facebook.com')) {
      threadId = url.searchParams.get('selected_item_id') || url.searchParams.get('thread_id') || '';
    } else if (location.hostname.includes('messenger.com') || location.pathname.includes('/messages')) {
      const m = location.pathname.match(/\/t\/([^/]+)/);
      if (m) threadId = m[1];
    } else if (location.hostname.includes('telegram.org') && location.hash) {
      threadId = location.hash.replace(/^#/, '');
    }

    let displayName = '';

    // 1. Check active/selected sidebar row matching threadId or aria-selected
    const sidebarCandidates = Array.from(
      document.querySelectorAll('[aria-selected="true"], a[href*="selected_item_id"], a[href*="/t/"]'),
    );
    for (const el of sidebarCandidates) {
      if (shadowHost && shadowHost.contains(el)) continue;
      if (!isVisible(el)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.left > window.innerWidth * 0.34 || rect.top < 56) continue;
      const href = el.getAttribute('href') || '';
      const isMatch =
        el.getAttribute('aria-selected') === 'true' ||
        (threadId && href.includes(threadId));
      if (!isMatch) continue;
      const firstLine = cleanMessageText((el.innerText || '').split('\n')[0] || '');
      if (!isIgnoredUiLabel(firstLine)) {
        displayName = firstLine;
        break;
      }
    }

    // 2. Check right-hand customer profile panel heading (often shows full Facebook name cleanly)
    if (!displayName) {
      const rightHeadings = Array.from(
        document.querySelectorAll('h1, h2, h3, [role="heading"], a[href*="facebook.com"]'),
      );
      for (const el of rightHeadings) {
        if (shadowHost && shadowHost.contains(el)) continue;
        if (!isVisible(el)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.left < window.innerWidth * 0.6 || rect.top < 56 || rect.top > 280) continue;
        const txt = cleanMessageText((el.innerText || '').split('\n')[0] || '');
        if (!isIgnoredUiLabel(txt)) {
          displayName = txt;
          break;
        }
      }
    }

    // 3. Fallback to center conversation pane header
    if (!displayName) {
      const headerSelectors = [
        '[data-testid="conversation-info-header-chat-title"]',
        'header h1',
        'header h2',
        'header [dir="auto"]',
        '.chat-info-header .title',
        '.header-title',
        'h2[dir="auto"]',
        'h3[dir="auto"]',
      ];

      const rootRect = root.getBoundingClientRect();
      for (const sel of headerSelectors) {
        const els = Array.from(root.querySelectorAll(sel));
        for (const el of els) {
          if (shadowHost && shadowHost.contains(el)) continue;
          if (!isVisible(el)) continue;
          const r = el.getBoundingClientRect();
          if (r.top > rootRect.top + 140) continue;
          const txt = cleanMessageText((el.innerText || el.textContent || '').split('\n')[0] || '');
          if (!isIgnoredUiLabel(txt)) {
            displayName = txt;
            break;
          }
        }
        if (displayName) break;
      }
    }

    if (!threadId) {
      threadId = displayName ? `${info.key}_${simpleHash(displayName)}` : `${info.key}_active_tab`;
    }
    if (!displayName) {
      displayName = `Phụ huynh (${threadId.slice(-6)})`;
    }

    return {
      platformKey: info.key,
      platformLabel: info.label,
      threadId,
      displayName,
      threadUrl: location.href,
    };
  }

  function findChatScrollContainer(shadowHost, root, colLeft, colRight, colBottom) {
    const scope = root || document.body;
    const candidates = Array.from(scope.querySelectorAll('div, section, main'));
    if (root && root !== document.body) {
      candidates.unshift(root);
    }
    let best = null;
    let bestArea = 0;
    for (const el of candidates) {
      if (shadowHost && shadowHost.contains(el)) continue;
      if (!isVisible(el)) continue;
      if (el.scrollHeight <= el.clientHeight + 30) continue;
      const st = window.getComputedStyle(el);
      if (!/(auto|scroll)/.test(st.overflowY)) continue;
      const r = el.getBoundingClientRect();
      if (r.height < 160 || r.width < 200) continue;
      if (r.right < colLeft + 80 || r.left > colRight - 80) continue;
      if (r.top > colBottom - 80) continue;
      const area = r.width * r.height;
      if (area > bestArea) {
        bestArea = area;
        best = el;
      }
    }
    return best;
  }

  function extractChatContext(shadowHost) {
    const info = detectPlatformInfo();
    const composer = findActiveComposer(shadowHost);
    const root = findConversationRoot(shadowHost);
    const identity = extractThreadIdentity(shadowHost, root);

    const composerRect = composer ? composer.getBoundingClientRect() : null;
    const parentProfile = extractCustomerProfile(shadowHost, identity.displayName, composerRect);
    const colLeft = composerRect ? composerRect.left - 45 : window.innerWidth * 0.24;
    const colRight = composerRect ? composerRect.right + 45 : window.innerWidth * 0.82;
    const colBottom = composerRect ? composerRect.top + 8 : window.innerHeight - 60;
    const rootRect = root.getBoundingClientRect();
    const colTop = Math.min(Math.max(105, rootRect.top + 48), Math.max(56, colBottom - 80));
    const colWidth = Math.max(colRight - colLeft, 240);

    const scroller = findChatScrollContainer(shadowHost, root, colLeft, colRight, colBottom);
    const isNearBottom =
      !scroller || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 220;

    const selectorCandidates = [];
    if (info.key === 'whatsapp') {
      selectorCandidates.push('[data-testid="msg-container"] .selectable-text', 'div.copyable-text span.selectable-text');
    } else if (info.key === 'telegram') {
      selectorCandidates.push('.message .text-content', '.Message .text-content');
    } else if (info.key === 'zalo') {
      selectorCandidates.push('.card-content .text', '[data-id="div_ReceivedMsg_Text"]', '[data-id="div_SentMsg_Text"]');
    } else {
      selectorCandidates.push(
        '[role="row"] [dir="auto"]',
        '[data-testid="inbox_message_text"]',
        '[role="main"] [dir="auto"]',
        '[dir="auto"]',
        'span[dir="auto"], div[dir="auto"]',
      );
    }

    const foundTexts = [];
    const seenSlots = new Set();
    const scanRoot = document.body;
    const noiseRe =
      /^(\d{1,2}:\d{2}(\s?(AM|PM))?|\d+\s?(phút|giờ|ngày|tuần|m|h|d|w)|Hôm nay|Hôm qua|Today|Yesterday|Thứ (Hai|Ba|Tư|Năm|Sáu|Bảy)|Chủ Nhật|T[2-7]|CN|Thg\s?\d+|Tháng\s?\d+|\d{1,2}\/\d{1,2}(\/\d{2,4})?|Đã xem|Đã gửi|Đang nhập|Delivered|Seen|Sent|Đang hoạt động|Active now|Bạn đã gửi.*|You sent.*|Chỉnh sửa|Thu hồi|Trả lời|Reply|Gửi|Send)$/i;

    for (const sel of selectorCandidates) {
      const nodes = Array.from(scanRoot.querySelectorAll(sel));
      for (const node of nodes) {
        if (shadowHost && shadowHost.contains(node)) continue;
        if (!isVisible(node)) continue;
        if (node.closest('[contenteditable="true"], textarea, input, nav, header, [role="navigation"]')) continue;

        const rect = node.getBoundingClientRect();
        if (rect.width < 18 || rect.height < 12) continue;
        if (rect.left < colLeft || rect.right > colRight) continue;
        if (rect.top < colTop || rect.bottom > colBottom) continue;

        const hasChildTextEl = node.querySelector('[dir="auto"], .selectable-text');
        if (hasChildTextEl && hasChildTextEl !== node) continue;

        const txt = cleanMessageText(node.innerText || node.textContent || '');
        if (!txt || txt.length < 2 || txt.length > 2000) continue;
        if (txt === identity.displayName) continue;
        if (noiseRe.test(txt)) continue;

        const relCenter = (rect.left + rect.width / 2 - colLeft) / colWidth;
        const role = relCenter > 0.56 ? 'staff' : 'parent';
        const slotKey = `${Math.round(rect.top / 8)}:${role}:${txt}`;
        if (seenSlots.has(slotKey)) continue;
        seenSlots.add(slotKey);

        foundTexts.push({ role, text: txt, top: rect.top });
      }
      if (foundTexts.length >= 2) break;
    }

    // Also capture chat images (both parent & staff, <img> and background-image) inside the conversation column
    const foundImages = [];
    const seenImgSrcs = new Set();

    const pushCapturedImage = (rect, src, imgEl) => {
      if (!src || src.startsWith('chrome-extension://') || src.startsWith('data:image/svg')) return;
      if (src.includes('emoji') || src.includes('/images/emoji')) return;
      if (seenImgSrcs.has(src)) return;
      seenImgSrcs.add(src);

      const relCenter = (rect.left + rect.width / 2 - colLeft) / colWidth;
      const role = relCenter > 0.56 ? 'staff' : 'parent';
      const stableSrcKey = src.startsWith('data:')
        ? src.slice(0, 96)
        : src.split('?')[0].slice(-64);
      const idPrefix =
        role === 'staff'
          ? `ext_img_${identity.platformKey}_${identity.threadId}_staff`
          : `ext_img_${identity.platformKey}_${identity.threadId}`;
      const externalMessageId = `${idPrefix}_${simpleHash(stableSrcKey)}`;
      foundImages.push({
        role,
        text: role === 'staff' ? '[Nhân sự gửi hình ảnh]' : '[Phụ huynh gửi hình ảnh]',
        imageUrl: src,
        _imgEl: imgEl || null,
        externalMessageId,
        top: rect.top,
      });
    };

    const imgNodes = Array.from(scanRoot.querySelectorAll('img'));
    for (const img of imgNodes) {
      if (shadowHost && shadowHost.contains(img)) continue;
      if (!isVisible(img)) continue;
      if (img.closest('nav, header, [role="navigation"]')) continue;

      const rect = img.getBoundingClientRect();
      if (rect.width < 44 || rect.height < 44) continue;
      if (rect.left < colLeft || rect.right > colRight) continue;
      if (rect.top < colTop || rect.bottom > colBottom) continue;

      // Skip circular profile avatars
      const br = window.getComputedStyle(img).borderRadius || '';
      if (rect.width <= 72 && rect.height <= 72 && (br.includes('50%') || Number.parseFloat(br) >= 24)) {
        continue;
      }

      const src = img.currentSrc || img.src || '';
      pushCapturedImage(rect, src, img);
    }

    const bgNodes = Array.from(scanRoot.querySelectorAll('div[style*="background-image"], a[style*="background-image"]'));
    for (const node of bgNodes) {
      if (shadowHost && shadowHost.contains(node)) continue;
      if (!isVisible(node)) continue;
      if (node.closest('nav, header, [role="navigation"]')) continue;
      const rect = node.getBoundingClientRect();
      if (rect.width < 72 || rect.height < 72) continue;
      if (rect.left < colLeft || rect.right > colRight) continue;
      if (rect.top < colTop || rect.bottom > colBottom) continue;
      const bg = window.getComputedStyle(node).backgroundImage || '';
      const m = bg.match(/url\(["']?([^"')]+)["']?\)/i);
      if (m && m[1]) {
        pushCapturedImage(rect, m[1], null);
      }
    }

    const sortedCombined = [...foundTexts, ...foundImages.slice(-4)]
      .sort((a, b) => a.top - b.top)
      .slice(-15);

    const occCounts = new Map();
    const recent = sortedCombined.map(({ top: _t, externalMessageId: preId, ...rest }) => {
      if (preId) {
        return { ...rest, externalMessageId: preId };
      }
      const baseKey = `${rest.role}:${rest.text}`;
      const occ = (occCounts.get(baseKey) || 0) + 1;
      occCounts.set(baseKey, occ);
      const hash = simpleHash(baseKey);
      const externalMessageId =
        occ === 1
          ? `ext_${identity.platformKey}_${identity.threadId}_${hash}`
          : `ext_${identity.platformKey}_${identity.threadId}_${hash}_n${occ}`;
      return { ...rest, externalMessageId };
    });

    const lastParent = [...recent].reverse().find((m) => m.role === 'parent') || recent[recent.length - 1];

    return {
      ...identity,
      parentProfile,
      platform: identity.platformLabel,
      questionText: lastParent ? lastParent.text : '',
      messages: recent,
      isNearBottom,
      source: recent.length > 0 ? 'dom' : 'empty',
    };
  }

  async function pasteImagesIntoComposer(el, resolvedMedia) {
    if (!Array.isArray(resolvedMedia) || resolvedMedia.length === 0) return false;
    try {
      el.focus();
      const dt = new DataTransfer();
      let added = 0;
      for (const m of resolvedMedia.slice(0, 3)) {
        if (!m?.dataUrl) continue;
        const resp = await fetch(m.dataUrl);
        const blob = await resp.blob();
        const ext = (m.mimeType || 'image/jpeg').split('/')[1] || 'jpg';
        const safeName = `${(m.name || 'image').replace(/[^a-zA-Z0-9_-]+/g, '_')}.${ext}`;
        const file = new File([blob], safeName, { type: m.mimeType || blob.type || 'image/jpeg' });
        dt.items.add(file);
        added += 1;
      }
      if (added === 0) return false;
      const pasteEvent = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      });
      el.dispatchEvent(pasteEvent);
      await new Promise((r) => setTimeout(r, 850));
      return true;
    } catch {
      return false;
    }
  }

  let isInsertingText = false;

  async function insertIntoComposer(el, text) {
    if (isInsertingText) return false;
    isInsertingText = true;
    try {
      el.focus();

      const targetClean = cleanMessageText(text);
      const currentRaw =
        el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement
          ? el.value
          : el.innerText || el.textContent || '';
      const currentClean = cleanMessageText(currentRaw);
      if (targetClean.length >= 10 && currentClean.includes(targetClean.slice(0, 30))) {
        return true;
      }

      if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) {
          setter.call(el, text);
        } else {
          el.value = text;
        }
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      }

      const isMetaLexical =
        el.hasAttribute('data-lexical-editor') ||
        location.hostname.includes('facebook.com') ||
        location.hostname.includes('messenger.com');

      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      selection?.removeAllRanges();
      selection?.addRange(range);

      if (isMetaLexical) {
        // Meta Business Suite / Messenger Lexical editor handles a single paste event cleanly
        let pasted = false;
        try {
          const dt = new DataTransfer();
          dt.setData('text/plain', text);
          const pasteEvent = new ClipboardEvent('paste', {
            bubbles: true,
            cancelable: true,
            clipboardData: dt,
          });
          el.dispatchEvent(pasteEvent);
          pasted = true;
        } catch {
          pasted = false;
        }

        await new Promise((r) => setTimeout(r, 150));
        const afterPaste = cleanMessageText(el.innerText || el.textContent || '');
        if (afterPaste.length > 0) {
          return true;
        }

        if (!pasted || afterPaste.length === 0) {
          try {
            document.execCommand('selectAll', false);
            document.execCommand('insertText', false, text);
            await new Promise((r) => setTimeout(r, 100));
            return cleanMessageText(el.innerText || el.textContent || '').length > 0;
          } catch {
            return false;
          }
        }
        return true;
      }

      // Non-Meta editors (WhatsApp, Telegram, Zalo): delete then single execCommand('insertText')
      try {
        document.execCommand('delete', false);
      } catch {
        // ignore
      }
      await new Promise((r) => setTimeout(r, 30));

      try {
        document.execCommand('insertText', false, text);
      } catch {
        // ignore
      }

      await new Promise((r) => setTimeout(r, 120));
      const afterExec = cleanMessageText(el.innerText || el.textContent || '');
      if (afterExec.length > 0) {
        return true;
      }

      try {
        const dt = new DataTransfer();
        dt.setData('text/plain', text);
        el.dispatchEvent(
          new ClipboardEvent('paste', {
            bubbles: true,
            cancelable: true,
            clipboardData: dt,
          }),
        );
        await new Promise((r) => setTimeout(r, 100));
        return cleanMessageText(el.innerText || el.textContent || '').length > 0;
      } catch {
        return false;
      }
    } finally {
      isInsertingText = false;
    }
  }

  function findSendButton(shadowHost, composer) {
    const scope = composer?.closest('[role="main"]') || composer?.parentElement?.parentElement?.parentElement || document.body;
    const selectors = [
      '[aria-label="Gửi"]',
      '[aria-label="Send"]',
      '[aria-label="Press enter to send"]',
      '[aria-label="Nhấn Enter để gửi"]',
      'button[data-testid="send"]',
      'button[aria-label*="Gửi" i]',
      'button[aria-label*="Send" i]',
      '[role="button"][aria-label="Gửi"]',
      '[role="button"][aria-label="Send"]',
    ];

    for (const sel of selectors) {
      const els = Array.from(scope.querySelectorAll(sel));
      for (const el of els) {
        if (shadowHost && shadowHost.contains(el)) continue;
        if (isVisible(el)) return el;
      }
    }
    return null;
  }

  function triggerSend(shadowHost, composer) {
    const sendBtn = findSendButton(shadowHost, composer);
    if (sendBtn) {
      sendBtn.click();
      return true;
    }
    composer.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true,
      }),
    );
    return true;
  }

  function createWidget() {
    const host = document.createElement('div');
    host.id = 'pythaverse-airoc-assistant-root';
    host.style.all = 'initial';
    host.style.position = 'fixed';
    host.style.right = '18px';
    host.style.bottom = '18px';
    host.style.zIndex = '2147483647';
    document.documentElement.appendChild(host);

    const shadow = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      * { box-sizing: border-box; font-family: 'Segoe UI', system-ui, -apple-system, sans-serif; }
      .fab {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        background: linear-gradient(135deg, #2563eb, #4f46e5);
        color: #fff;
        border: none;
        border-radius: 999px;
        padding: 10px 16px;
        font-size: 13px;
        font-weight: 700;
        cursor: pointer;
        box-shadow: 0 8px 24px rgba(37, 99, 235, 0.38);
      }
      .fab:hover { filter: brightness(1.06); }
      .drawer {
        width: 396px;
        max-width: calc(100vw - 24px);
        max-height: calc(100vh - 36px);
        background: #ffffff;
        color: #0f172a;
        border: 1px solid #cbd5e1;
        border-radius: 14px;
        box-shadow: 0 16px 40px rgba(15, 23, 42, 0.24);
        display: none;
        flex-direction: column;
        overflow: hidden;
      }
      .drawer.open { display: flex; }
      .header {
        background: #0f172a;
        color: #f8fafc;
        padding: 11px 14px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .header-title { font-size: 13.5px; font-weight: 700; }
      .header-sub { font-size: 11px; color: #94a3b8; }
      .close-btn {
        background: rgba(255,255,255,0.12);
        color: #fff;
        border: none;
        border-radius: 6px;
        padding: 4px 8px;
        cursor: pointer;
        font-size: 12px;
      }
      .sync-bar {
        padding: 7px 14px;
        background: #eff6ff;
        border-bottom: 1px solid #dbeafe;
        font-size: 11.5px;
        color: #1e40af;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .body {
        padding: 12px 14px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      label {
        display: block;
        font-size: 11.5px;
        font-weight: 700;
        color: #475569;
        margin-bottom: 4px;
      }
      textarea, input[type="text"] {
        width: 100%;
        border: 1px solid #cbd5e1;
        border-radius: 8px;
        padding: 8px 10px;
        font-size: 12.5px;
        line-height: 1.45;
        color: #0f172a;
        background: #fff;
        resize: vertical;
      }
      .row { display: flex; gap: 6px; flex-wrap: wrap; }
      .btn {
        border: none;
        border-radius: 8px;
        padding: 8px 11px;
        font-size: 12.5px;
        font-weight: 600;
        cursor: pointer;
      }
      .btn:disabled { opacity: 0.55; cursor: wait; }
      .btn-primary { background: #2563eb; color: #fff; flex: 1; }
      .btn-success { background: #059669; color: #fff; flex: 1; }
      .btn-secondary { background: #e2e8f0; color: #0f172a; }
      .btn-outline { background: #fff; border: 1px solid #cbd5e1; color: #0f172a; }
      .badges { display: flex; gap: 6px; flex-wrap: wrap; }
      .badge {
        font-size: 11px;
        font-weight: 700;
        padding: 2px 8px;
        border-radius: 999px;
        background: #e0f2fe;
        color: #0369a1;
      }
      .badge-warn { background: #fef3c7; color: #b45309; }
      .badge-ok { background: #dcfce7; color: #166534; }
      .alert {
        background: #fffbeb;
        border: 1px solid #f59e0b;
        color: #92400e;
        border-radius: 8px;
        padding: 8px 10px;
        font-size: 12px;
        line-height: 1.4;
      }
      .error-box {
        background: #fef2f2;
        border: 1px solid #fca5a5;
        color: #991b1b;
        border-radius: 8px;
        padding: 8px 10px;
        font-size: 12px;
      }
      details {
        background: #f8fafc;
        border: 1px solid #e2e8f0;
        border-radius: 8px;
        padding: 7px 10px;
        font-size: 11.5px;
      }
      summary { cursor: pointer; font-weight: 700; color: #475569; }
      .cit { margin-top: 6px; padding-top: 6px; border-top: 1px solid #e2e8f0; }
      .cit-src { font-weight: 700; color: #2563eb; }
      .faq-row {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        color: #065f46;
        background: #f0fdf4;
        border: 1px solid #bbf7d0;
        border-radius: 8px;
        padding: 7px 9px;
      }
      .toast {
        font-size: 12px;
        color: #047857;
        font-weight: 600;
        min-height: 16px;
      }
      .hidden { display: none !important; }
    `;

    const info = detectPlatformInfo();
    const wrapper = document.createElement('div');
    wrapper.innerHTML = `
      <button id="fab-btn" class="fab" type="button">🤖 AIROC v1.8 · Auto</button>
      <div id="drawer" class="drawer">
        <div class="header">
          <div>
            <div class="header-title">🤖 Pythaverse AIROC 2026 · v1.8</div>
            <div id="platform-label" class="header-sub">${info.label} · Đồng bộ hai chiều</div>
          </div>
          <button id="close-btn" class="close-btn" type="button">Thu gọn</button>
        </div>
        <div class="sync-bar">
          <span id="sync-status-text">🔄 Đang theo dõi tin nhắn tự động...</span>
          <button id="sync-now-btn" class="btn btn-outline" style="padding:3px 7px;font-size:11px;" type="button">Đồng bộ ngay</button>
        </div>
        <div class="body">
          <div>
            <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:4px;">
              <label style="margin:0;">Tin nhắn phụ huynh (hoặc bôi đen)</label>
              <button id="read-btn" class="btn btn-outline" style="padding:4px 8px;font-size:11.5px;" type="button">📥 Đọc từ màn hình</button>
            </div>
            <textarea id="question-input" rows="3" placeholder="Tin nhắn tự động đẩy về Dashboard khi bạn mở hội thoại, hoặc bấm 'Đọc từ màn hình' để thử ngay tại đây..."></textarea>
          </div>

          <div class="row">
            <input id="instruction-input" type="text" style="flex:1;" placeholder="Ghi chú thêm cho AI (vd: ngắn hơn, tiếng Anh)..." />
            <button id="draft-btn" class="btn btn-primary" style="flex:0 0 auto;" type="button">✨ Soạn tại chỗ</button>
          </div>

          <div id="err-box" class="error-box hidden"></div>

          <div id="result-area" class="hidden" style="display:flex;flex-direction:column;gap:8px;">
            <div id="badges" class="badges"></div>
            <div id="attention-box" class="alert hidden"></div>
            <div>
              <label>Câu trả lời nháp</label>
              <textarea id="reply-output" rows="4"></textarea>
            </div>
            <details id="citations-wrap">
              <summary>📖 Căn cứ thể lệ AIROC (<span id="cit-count">0</span>)</summary>
              <div id="citations-list"></div>
            </details>
            <label class="faq-row">
              <input id="save-faq-cb" type="checkbox" />
              <span>💾 Lưu vào Kho FAQ chuẩn khi điền/copy</span>
            </label>
            <div class="row">
              <button id="fill-btn" class="btn btn-success" type="button">⬇️ Điền vào ô chat</button>
              <button id="copy-btn" class="btn btn-secondary" type="button">📋 Copy</button>
            </div>
          </div>

          <div id="toast" class="toast"></div>
        </div>
      </div>
    `;

    shadow.appendChild(style);
    shadow.appendChild(wrapper);

    const fabBtn = shadow.getElementById('fab-btn');
    const drawer = shadow.getElementById('drawer');
    const closeBtn = shadow.getElementById('close-btn');
    const syncStatusText = shadow.getElementById('sync-status-text');
    const syncNowBtn = shadow.getElementById('sync-now-btn');
    const readBtn = shadow.getElementById('read-btn');
    const questionInput = shadow.getElementById('question-input');
    const instructionInput = shadow.getElementById('instruction-input');
    const draftBtn = shadow.getElementById('draft-btn');
    const errBox = shadow.getElementById('err-box');
    const resultArea = shadow.getElementById('result-area');
    const badges = shadow.getElementById('badges');
    const attentionBox = shadow.getElementById('attention-box');
    const replyOutput = shadow.getElementById('reply-output');
    const citCount = shadow.getElementById('cit-count');
    const citationsList = shadow.getElementById('citations-list');
    const saveFaqCb = shadow.getElementById('save-faq-cb');
    const fillBtn = shadow.getElementById('fill-btn');
    const copyBtn = shadow.getElementById('copy-btn');
    const toast = shadow.getElementById('toast');

    let latestContextMessages = [];
    let toastTimer = null;
    const syncedMessageIds = new Set();
    const lastSentSnapshotByThread = new Map();
    const processedOutboxIds = new Set();
    const seenSidebarPreviews = new Map();
    let sidebarInitialized = false;
    let autoSyncEnabled = true;
    let isSyncRunning = false;

    let lastConnectionOk = true;

    function showLocalToast(msg) {
      toast.textContent = msg;
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        toast.textContent = '';
      }, 4500);
    }

    function setConnectionState(ok, errorMsg = '') {
      lastConnectionOk = ok;
      if (!ok) {
        fabBtn.textContent = '🤖 AIROC v1.8 · ⚠️ Lỗi nối';
        fabBtn.style.background = 'linear-gradient(135deg, #dc2626, #ea580c)';
        syncStatusText.textContent = `🔴 ${errorMsg || 'Chưa nối được Dashboard'}`;
        return;
      }
      fabBtn.style.background = '';
      fabBtn.textContent = autoSyncEnabled ? '🤖 AIROC v1.8 · Auto' : '🤖 AIROC v1.8';
      if (syncStatusText.textContent.startsWith('🔴')) {
        syncStatusText.textContent = autoSyncEnabled
          ? '🟢 Tự động đẩy tin về Dashboard'
          : '⏸️ Đang tắt tự động đồng bộ';
      }
    }

    async function refreshExtensionSettings() {
      const resp = await sendRuntimeMessage({ type: 'GET_SETTINGS' });
      if (resp.ok && resp.settings) {
        autoSyncEnabled = resp.settings.autoSyncEnabled !== false;
        if (lastConnectionOk) {
          fabBtn.textContent = autoSyncEnabled ? '🤖 AIROC v1.8 · Auto' : '🤖 AIROC v1.8';
          syncStatusText.textContent = autoSyncEnabled
            ? '🟢 Tự động đẩy tin về Dashboard'
            : '⏸️ Đang tắt tự động đồng bộ';
        }
      }
    }

    function collectSidebarRows() {
      const candidates = Array.from(
        document.querySelectorAll(
          '[role="listitem"], [role="row"], [role="option"], a[href*="selected_item_id"], a[href*="/t/"]',
        ),
      );

      const rows = [];
      for (const el of candidates) {
        if (host.contains(el)) continue;
        if (!isVisible(el)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.left > window.innerWidth * 0.34) continue;
        if (rect.top < 56 || rect.width < 160 || rect.height < 42 || rect.height > 150) continue;
        // Skip wrapper nodes that contain another row candidate
        const nested = el.querySelector('[role="listitem"], [role="row"], [role="option"]');
        if (nested && nested !== el) continue;
        rows.push(el);
      }
      rows.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
      return rows;
    }

    function parseSidebarRow(row) {
      const rawLines = (row.innerText || '')
        .split('\n')
        .map((l) => cleanMessageText(l))
        .filter((l) => l.length >= 2);

      const filtered = rawLines.filter(
        (l) =>
          !/^(\d{1,2}:\d{2}(\s?(AM|PM))?|\d+\s?(phút|giờ|ngày|tuần|m|h|d|w)|^\d{1,3}$|Messenger|Instagram|WhatsApp|Facebook|Hôm qua|Yesterday)$/i.test(
            l,
          ),
      );
      if (filtered.length < 2) return null;

      const displayName = filtered[0].slice(0, 80);
      const previewText = filtered.slice(1).find((l) => l !== displayName) || '';
      if (!displayName || !previewText || previewText.length < 2) return null;
      if (/^(Bạn:|You:|Bạn đã gửi|You sent|Đã gửi|Sent|Bạn đã trả lời|You replied)/i.test(previewText)) {
        return null;
      }

      const linkEl = row.matches('a[href]') ? row : row.querySelector('a[href]');
      let threadUrl = location.href;
      let threadId = '';
      if (linkEl && linkEl.getAttribute('href')) {
        try {
          const parsedUrl = new URL(linkEl.getAttribute('href'), location.origin);
          threadUrl = parsedUrl.href;
          threadId =
            parsedUrl.searchParams.get('selected_item_id') ||
            parsedUrl.searchParams.get('thread_id') ||
            (parsedUrl.pathname.match(/\/t\/([^/]+)/)?.[1] ?? '');
        } catch {
          threadId = '';
        }
      }
      if (!threadId) {
        threadId = `${info.key}_${simpleHash(displayName)}`;
      }

      let isUnread = /unread|chưa đọc/i.test(row.getAttribute('aria-label') || '');
      if (!isUnread) {
        const textEls = row.querySelectorAll('span, div, strong, p');
        for (const tEl of textEls) {
          if (!isVisible(tEl)) continue;
          const r = tEl.getBoundingClientRect();
          if (r.width <= 14 && r.height <= 14) {
            const bg = window.getComputedStyle(tEl).backgroundColor;
            if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') {
              isUnread = true;
              break;
            }
          }
          const txt = cleanMessageText(tEl.textContent || '');
          if (txt && txt === previewText) {
            const fw = Number.parseInt(window.getComputedStyle(tEl).fontWeight || '400', 10);
            if (fw >= 600) {
              isUnread = true;
              break;
            }
          }
        }
      }

      return { row, displayName, previewText, threadId, threadUrl, isUnread };
    }

    async function scanInboxSidebar(forcePush = false) {
      const rows = collectSidebarRows();
      if (rows.length === 0) return { pushed: 0, error: null };

      const activeIdentity = extractThreadIdentity(host, findConversationRoot(host));
      const toSync = [];
      let forceCandidates = 0;
      let rowRank = 0;

      for (const row of rows) {
        const parsed = parseSidebarRow(row);
        if (!parsed) continue;
        const currentRank = rowRank;
        rowRank += 1;

        const isActiveRow =
          parsed.threadId === activeIdentity.threadId ||
          (activeIdentity.displayName &&
            parsed.displayName.toLowerCase() === activeIdentity.displayName.toLowerCase());
        if (isActiveRow) {
          seenSidebarPreviews.set(parsed.threadId, parsed.previewText);
          continue;
        }

        const prev = seenSidebarPreviews.get(parsed.threadId);
        seenSidebarPreviews.set(parsed.threadId, parsed.previewText);

        let shouldPush = !sidebarInitialized
          ? parsed.isUnread
          : prev === undefined || prev !== parsed.previewText || parsed.isUnread;

        if (forcePush && !shouldPush && forceCandidates < 5) {
          shouldPush = true;
          forceCandidates += 1;
        }

        if (!shouldPush) continue;
        const extId = `ext_sb_${info.key}_${parsed.threadId}_${simpleHash(parsed.previewText)}`;
        if (syncedMessageIds.has(extId) && !forcePush) continue;

        toSync.push({
          ...parsed,
          externalMessageId: extId,
          rank: currentRank,
        });
        if (forcePush && toSync.length >= 5) break;
      }

      sidebarInitialized = true;
      let pushed = 0;
      let lastError = null;
      const baseNow = Date.now();
      const ordered = [...toSync].reverse();

      for (const item of ordered) {
        const res = await sendRuntimeMessage({
          type: 'BRIDGE_SYNC_INCOMING',
          payload: {
            platform: info.key,
            threadId: item.threadId,
            displayName: item.displayName,
            threadUrl: item.threadUrl,
            syncMode: 'sidebar_preview',
            messages: [
              {
                externalMessageId: item.externalMessageId,
                role: 'parent',
                text: item.previewText,
                timestampMs: baseNow - item.rank * 2000,
              },
            ],
            immediate: true,
          },
        });
        if (res.ok) {
          setConnectionState(true);
          syncedMessageIds.add(item.externalMessageId);
          if (res.data?.ingestedCount > 0) {
            pushed += res.data.ingestedCount;
            syncStatusText.textContent = `🟢 Đã đẩy tin mới từ ${item.displayName}`;
          }
        } else {
          lastError = res.error || 'Lỗi đồng bộ Dashboard.';
          setConnectionState(false, lastError);
          break;
        }
      }
      return { pushed, error: lastError };
    }

    const imageDataUrlCacheInPage = new Map();

    function drawImageToJpegDataUrl(img, maxDim = 1200, quality = 0.8) {
      const natW = img.naturalWidth || img.width || 0;
      const natH = img.naturalHeight || img.height || 0;
      if (natW < 30 || natH < 30) return null;
      const scale = Math.min(1, maxDim / Math.max(natW, natH));
      const w = Math.max(1, Math.round(natW * scale));
      const h = Math.max(1, Math.round(natH * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx2d = canvas.getContext('2d');
      if (!ctx2d) return null;
      ctx2d.drawImage(img, 0, 0, w, h);
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      return dataUrl && dataUrl.length < 2_200_000 ? dataUrl : null;
    }

    async function compressImageElementOrUrlInPage(imgEl, src) {
      if (!src || typeof src !== 'string') return null;
      if (src.startsWith('data:image/')) return src;
      if (imageDataUrlCacheInPage.has(src)) return imageDataUrlCacheInPage.get(src);

      let result = null;
      try {
        const res = await fetch(src, { credentials: 'include' });
        if (res.ok) {
          const blob = await res.blob();
          if (blob.size > 0 && blob.size <= 8_000_000) {
            const objUrl = URL.createObjectURL(blob);
            try {
              const tmpImg = await new Promise((resolve, reject) => {
                const im = new Image();
                im.onload = () => resolve(im);
                im.onerror = reject;
                im.src = objUrl;
              });
              result = drawImageToJpegDataUrl(tmpImg);
            } finally {
              URL.revokeObjectURL(objUrl);
            }
          }
        }
      } catch {
        // Cross-origin CDN blocked page fetch; try loaded element or background.js fallback
      }

      if (!result && imgEl && imgEl.complete && imgEl.naturalWidth >= 44) {
        try {
          result = drawImageToJpegDataUrl(imgEl);
        } catch {
          result = null;
        }
      }

      if (result) {
        if (imageDataUrlCacheInPage.size > 30) {
          const first = imageDataUrlCacheInPage.keys().next().value;
          if (first) imageDataUrlCacheInPage.delete(first);
        }
        imageDataUrlCacheInPage.set(src, result);
      }
      return result;
    }

    async function resolveContextMessagesImages(rawMessages) {
      if (!Array.isArray(rawMessages)) return [];
      const out = [];
      for (const m of rawMessages) {
        if (!m || typeof m !== 'object') continue;
        const { _imgEl, ...rest } = m;
        if (rest.imageUrl && !rest.imageDataUrl) {
          const compressed = await compressImageElementOrUrlInPage(_imgEl, rest.imageUrl);
          if (compressed) {
            rest.imageDataUrl = compressed;
            delete rest.imageUrl;
          }
        }
        out.push(rest);
      }
      return out;
    }

    async function syncActiveThread(forceReport = false) {
      const ctx = extractChatContext(host);

      if (!ctx.messages || ctx.messages.length === 0) {
        latestContextMessages = [];
        return { ingested: 0, alreadySynced: false, empty: true, error: null };
      }

      const preparedMessages = await resolveContextMessagesImages(ctx.messages);
      latestContextMessages = preparedMessages;

      if (!ctx.isNearBottom && !forceReport) {
        return { ingested: 0, alreadySynced: true, empty: false, skippedScrolledUp: true, error: null };
      }

      const snapshotKey = preparedMessages
        .map((m) => `${m.externalMessageId}${m.imageDataUrl ? ':img' : ''}`)
        .join('|');
      if (!forceReport && lastSentSnapshotByThread.get(ctx.threadId) === snapshotKey) {
        return { ingested: 0, alreadySynced: true, empty: false, error: null };
      }

      const res = await sendRuntimeMessage({
        type: 'BRIDGE_SYNC_INCOMING',
        payload: {
          platform: ctx.platformKey,
          threadId: ctx.threadId,
          displayName: ctx.displayName,
          threadUrl: ctx.threadUrl,
          parentProfile: ctx.parentProfile,
          syncMode: 'thread_snapshot',
          isNearBottom: ctx.isNearBottom,
          forceResync: forceReport,
          messages: preparedMessages,
          immediate: true,
        },
      });

      if (res.ok) {
        setConnectionState(true);
        lastSentSnapshotByThread.set(ctx.threadId, snapshotKey);
        for (const m of preparedMessages) {
          syncedMessageIds.add(m.externalMessageId);
        }
        const count = res.data?.ingestedCount ?? 0;
        if (count > 0) {
          syncStatusText.textContent = `🟢 Đã đẩy tin của ${ctx.displayName} lên Dashboard`;
          if (forceReport) showLocalToast(`Đã đồng bộ ${count} tin nhắn lên Dashboard!`);
        }
        return { ingested: count, alreadySynced: false, empty: false, error: null };
      }

      const errMsg = res.error || 'Lỗi kết nối Dashboard.';
      setConnectionState(false, errMsg);
      if (forceReport) {
        showLocalToast(errMsg);
      }
      return { ingested: 0, alreadySynced: false, empty: false, error: errMsg };
    }

    async function sendHeartbeat() {
      const resp = await sendRuntimeMessage({
        type: 'BRIDGE_HEARTBEAT',
        payload: { platform: info.label, tabUrl: location.href },
      });
      if (!resp.ok) {
        setConnectionState(false, resp.error || 'Chưa nối được Dashboard');
      } else {
        setConnectionState(true);
      }
    }

    function readFromPage() {
      const selectedText = cleanMessageText(window.getSelection()?.toString() || '');
      if (selectedText.length >= 2) {
        latestContextMessages = [{ role: 'parent', text: selectedText }];
        questionInput.value = selectedText;
        showLocalToast('Đã lấy đoạn chữ bạn vừa bôi đen.');
        return;
      }
      const ctx = extractChatContext(host);
      latestContextMessages = (ctx.messages || []).map(({ _imgEl, ...rest }) => rest);
      if (ctx.questionText) {
        questionInput.value = ctx.questionText;
        showLocalToast(`Đã đọc ${ctx.messages.length} tin nhắn gần nhất trên ${ctx.platform}.`);
      } else {
        showLocalToast('Chưa đọc được tin nhắn — bạn hãy bôi đen đoạn chat rồi bấm Đọc lại.');
      }
    }

    fabBtn.addEventListener('click', () => {
      fabBtn.style.display = 'none';
      drawer.classList.add('open');
      if (!questionInput.value.trim()) {
        readFromPage();
      }
    });

    closeBtn.addEventListener('click', () => {
      drawer.classList.remove('open');
      fabBtn.style.display = 'inline-flex';
    });

    readBtn.addEventListener('click', readFromPage);
    syncNowBtn.addEventListener('click', async () => {
      syncNowBtn.disabled = true;
      syncNowBtn.textContent = '⏳ Đang đẩy...';
      try {
        const sbRes = await scanInboxSidebar(true);
        const activeRes = await syncActiveThread(true);
        const total = (activeRes?.ingested || 0) + (sbRes?.pushed || 0);
        if (activeRes?.error || sbRes?.error) {
          showLocalToast(activeRes?.error || sbRes?.error);
        } else if (total > 0) {
          showLocalToast(`✅ Đã đẩy ${total} tin nhắn lên Dashboard!`);
        } else if (activeRes?.empty) {
          showLocalToast('Chưa đọc được tin nhắn mới ở hội thoại đang mở.');
        } else {
          showLocalToast('Các tin nhắn hiển thị trên màn hình đều đã đồng bộ.');
        }
      } finally {
        syncNowBtn.disabled = false;
        syncNowBtn.textContent = 'Đồng bộ ngay';
      }
    });

    draftBtn.addEventListener('click', async () => {
      const q = questionInput.value.trim();
      if (!q) {
        errBox.textContent = 'Vui lòng đọc hoặc nhập câu hỏi của phụ huynh trước.';
        errBox.classList.remove('hidden');
        return;
      }

      errBox.classList.add('hidden');
      draftBtn.disabled = true;
      draftBtn.textContent = '⏳ Đang soạn...';

      const ctx = extractChatContext(host);
      const prepared = await resolveContextMessagesImages(ctx.messages || []);
      latestContextMessages = prepared;
      const resp = await sendRuntimeMessage({
        type: 'GENERATE_DRAFT',
        payload: {
          platform: info.label,
          threadId: ctx.threadId,
          displayName: ctx.displayName,
          threadUrl: ctx.threadUrl,
          parentProfile: ctx.parentProfile,
          messages: prepared,
          questionText: q,
          instruction: instructionInput.value.trim(),
        },
      });

      draftBtn.disabled = false;
      draftBtn.textContent = '✨ Soạn tại chỗ';

      if (!resp.ok || !resp.data?.draft) {
        errBox.textContent = resp.error || 'Không tạo được bản nháp.';
        errBox.classList.remove('hidden');
        return;
      }

      const d = resp.data.draft;
      resultArea.classList.remove('hidden');
      replyOutput.value = d.draftReply || '';

      const confClass = d.confidence === 'high' ? 'badge-ok' : d.confidence === 'low' ? 'badge-warn' : '';
      badges.innerHTML = `
        <span class="badge ${confClass}">Tin cậy: ${d.confidence === 'high' ? 'CAO' : d.confidence === 'low' ? 'THẤP' : 'TRUNG BÌNH'}</span>
        <span class="badge">${(d.detectedLanguage || 'vi').toUpperCase()}</span>
        <span class="badge">${d.aiEngine === 'gemini' ? '✨ Gemini' : '🧪 Local Demo'}</span>
      `;

      if (d.needsHumanAttention) {
        attentionBox.textContent = `⚠️ Lưu ý người duyệt: ${d.attentionReason || 'Vui lòng kiểm tra kỹ trước khi gửi.'}`;
        attentionBox.classList.remove('hidden');
      } else {
        attentionBox.classList.add('hidden');
      }

      const citations = Array.isArray(d.citations) ? d.citations : [];
      citCount.textContent = String(citations.length);
      citationsList.innerHTML = citations.length
        ? citations
            .map(
              () => `
              <div class="cit">
                <div class="cit-src"></div>
                <div class="cit-exc"></div>
              </div>
            `,
            )
            .join('')
        : '<div class="cit">Không có trích dẫn cụ thể.</div>';
      if (citations.length) {
        const citEls = citationsList.querySelectorAll('.cit');
        citations.forEach((c, i) => {
          citEls[i].querySelector('.cit-src').textContent = c.source || '';
          citEls[i].querySelector('.cit-exc').textContent = c.excerpt || '';
        });
      }
      showLocalToast('Đã soạn xong bản nháp!');
    });

    async function maybeSaveFaq(answerText) {
      if (!saveFaqCb.checked) return;
      const q = questionInput.value.trim();
      if (!q || !answerText) return;
      const res = await sendRuntimeMessage({
        type: 'SAVE_FAQ',
        payload: { question: q, answer: answerText, createdBy: `Extension (${info.label})` },
      });
      if (res.ok) {
        saveFaqCb.checked = false;
      }
    }

    fillBtn.addEventListener('click', async () => {
      const text = replyOutput.value.trim();
      if (!text) return;
      await maybeSaveFaq(text);
      const composer = findActiveComposer(host);
      if (composer && (await insertIntoComposer(composer, text))) {
        showLocalToast('Đã điền vào ô chat! Bạn kiểm tra lại rồi bấm Enter để gửi.');
      } else {
        await navigator.clipboard.writeText(text).catch(() => {});
        showLocalToast('Không tìm thấy ô nhập chat — đã Copy vào Clipboard!');
      }
    });

    copyBtn.addEventListener('click', async () => {
      const text = replyOutput.value.trim();
      if (!text) return;
      await maybeSaveFaq(text);
      await navigator.clipboard.writeText(text);
      showLocalToast('Đã copy câu trả lời!');
    });

    // Listen for approved replies dispatched from Dashboard via background.js
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg?.type !== 'DELIVER_APPROVED_REPLY' || !msg.item) {
        return false;
      }

      const item = msg.item;
      if (processedOutboxIds.has(item.id)) {
        sendResponse({ handled: true });
        return false;
      }

      let ctx = extractChatContext(host);
      let matchesThread =
        ctx.threadId === item.externalUserId ||
        (item.displayName && ctx.displayName && ctx.displayName.toLowerCase() === item.displayName.toLowerCase());

      let targetRow = null;
      if (!matchesThread) {
        const rows = collectSidebarRows();
        targetRow =
          rows.find((r) => {
            const parsed = parseSidebarRow(r);
            if (!parsed) return false;
            return (
              parsed.threadId === item.externalUserId ||
              (item.displayName && parsed.displayName.toLowerCase() === item.displayName.toLowerCase())
            );
          }) || null;
        if (!targetRow) {
          sendResponse({ handled: false });
          return false;
        }
      }

      processedOutboxIds.add(item.id);
      sendResponse({ handled: true });

      (async () => {
        if (targetRow) {
          targetRow.click();
          await new Promise((r) => setTimeout(r, 900));
          ctx = extractChatContext(host);
        }
        const composer = findActiveComposer(host);
        if (!composer) {
          await navigator.clipboard.writeText(item.text).catch(() => {});
          await sendRuntimeMessage({
            type: 'BRIDGE_ACK_OUTBOX',
            payload: {
              outboxId: item.id,
              status: 'failed',
              errorMessage: 'Không tìm thấy ô nhập chat đang mở trên tab.',
            },
          });
          showLocalToast('Đã copy tin duyệt từ Dashboard (không tìm thấy ô nhập chat).');
          return;
        }

        if (Array.isArray(item.resolvedMedia) && item.resolvedMedia.length > 0) {
          await pasteImagesIntoComposer(composer, item.resolvedMedia);
        }

        await insertIntoComposer(composer, item.text);

        if (msg.autoSendApproved) {
          await new Promise((r) => setTimeout(r, 150));
          triggerSend(host, composer);
          await new Promise((r) => setTimeout(r, 600));

          const remaining = cleanMessageText(
            composer instanceof HTMLTextAreaElement || composer instanceof HTMLInputElement
              ? composer.value
              : composer.innerText || '',
          );

          if (!remaining) {
            // Mark our own sent reply so auto-sync doesn't re-import it as a new echo
            const sentHash = `ext_${ctx.platformKey}_${ctx.threadId}_${simpleHash(`staff:${cleanMessageText(item.text)}`)}`;
            syncedMessageIds.add(sentHash);

            await sendRuntimeMessage({
              type: 'BRIDGE_ACK_OUTBOX',
              payload: { outboxId: item.id, status: 'sent' },
            });
            showLocalToast(`✅ Đã tự động gửi tin duyệt cho ${item.displayName}!`);
          } else {
            await sendRuntimeMessage({
              type: 'BRIDGE_ACK_OUTBOX',
              payload: { outboxId: item.id, status: 'filled' },
            });
            showLocalToast(`📝 Đã điền tin duyệt cho ${item.displayName} — bấm Enter để gửi!`);
          }
        } else {
          await sendRuntimeMessage({
            type: 'BRIDGE_ACK_OUTBOX',
            payload: { outboxId: item.id, status: 'filled' },
          });
          showLocalToast(`📝 Đã điền tin duyệt từ Dashboard — bấm Enter để gửi!`);
        }
      })();

      return false;
    });

    // Background Auto-Sync Watcher (DOM mutations + URL transitions + periodic heartbeat)
    let syncDebounce = null;
    let lastObservedUrl = location.href;

    async function runAllAutoSync() {
      if (isSyncRunning) return;
      isSyncRunning = true;
      try {
        await scanInboxSidebar();
        await syncActiveThread(false);
      } finally {
        isSyncRunning = false;
      }
    }

    function scheduleAutoSync() {
      if (!autoSyncEnabled) return;
      if (syncDebounce) clearTimeout(syncDebounce);
      syncDebounce = setTimeout(() => {
        void runAllAutoSync();
      }, 1200);
    }

    const observer = new MutationObserver(() => {
      if (location.href !== lastObservedUrl) {
        lastObservedUrl = location.href;
      }
      scheduleAutoSync();
    });

    observer.observe(document.body, { childList: true, subtree: true });

    setInterval(() => {
      if (location.href !== lastObservedUrl) {
        lastObservedUrl = location.href;
        scheduleAutoSync();
      } else if (autoSyncEnabled) {
        void runAllAutoSync();
      }
    }, 2500);

    setInterval(() => {
      void sendHeartbeat();
    }, 10_000);

    void refreshExtensionSettings().then(() => {
      void sendHeartbeat();
      if (autoSyncEnabled) {
        setTimeout(() => void runAllAutoSync(), 1500);
      }
    });
  }

  createWidget();
})();
