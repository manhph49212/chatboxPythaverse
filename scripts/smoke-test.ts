import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { config } from '../src/config.js';
import {
  closeDatabase,
  convertPlaceholdersToPg,
  initDatabase,
  preparePgConnectionConfig,
} from '../src/db/database.js';
import { repository } from '../src/db/repository.js';
import { getKnowledgeSummary, loadKnowledgeBase } from '../src/ai/knowledge.js';
import {
  BOT_ECHO_METADATA,
  parseMessengerPayload,
  verifyMessengerQuery,
  verifyMetaSignature,
} from '../src/channels/messenger.js';
import { parseWhatsAppPayload, verifyWhatsAppQuery } from '../src/channels/whatsapp.js';
import { parseTelegramPayload } from '../src/channels/telegram.js';
import { createApp } from '../src/server.js';
import {
  approveAndSendDraft,
  clearAllDebounceTimers,
  handleIncomingMessage,
  HttpError,
} from '../src/services/hitl.js';
import { extractProfileFromText } from '../src/services/profile-extractor.js';

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'airoc-smoke-'));
  const tmpDb = path.join(tmpDir, 'test.sqlite');

  try {
    // 1. Knowledge base check
    const { markdown, sections } = loadKnowledgeBase(true);
    const summary = getKnowledgeSummary();
    assert.ok(markdown.length > 10_000, 'Knowledge base markdown should be loaded');
    assert.ok(sections.length >= 10, 'Knowledge base should contain structured sections');
    assert.equal(summary.sourceFiles.length, 11, 'All 11 extracted source files should be present');
    assert.ok(markdown.includes('Clarification 25/11'), 'Should include 25-Nov clarifications');
    assert.ok(markdown.includes('USD 200'), 'Should include international fee info');

    // 1b. Parent profile text extraction check
    const extractedProf = extractProfileFromText(
      'Chào ad, mình tên Thu Hà, sinh năm 1990 ở Hải Phòng, con mình 10 tuổi, sđt 0912345678.',
    );
    assert.equal(extractedProf.parentName, 'Thu Hà');
    assert.equal(extractedProf.hometown, 'Hải Phòng');
    assert.equal(extractedProf.childAge, '10 tuổi');
    assert.equal(extractedProf.phone, '0912345678');
    assert.ok(extractedProf.age?.includes('1990'));

    // 2. Database initialization & PostgreSQL placeholder/SSL helper check
    assert.equal(
      convertPlaceholdersToPg("SELECT * FROM users WHERE a = ? AND b = 'what?' AND c = ?"),
      "SELECT * FROM users WHERE a = $1 AND b = 'what?' AND c = $2",
    );
    const supaPg = preparePgConnectionConfig(
      'postgres://postgres.abc:pass@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres?sslmode=require',
      true,
    );
    assert.equal(supaPg.connectionString.includes('sslmode='), false);
    assert.deepEqual(supaPg.ssl, { rejectUnauthorized: false });
    const localPg = preparePgConnectionConfig('postgres://postgres:pass@localhost:5432/db', true);
    assert.equal(localPg.ssl, undefined);
    await initDatabase(tmpDb);
    await repository.setKv('smoke_test_kv', { ok: true, count: 42 }, 10_000);
    const kvVal = await repository.getKv<{ ok: boolean; count: number }>('smoke_test_kv');
    assert.deepEqual(kvVal, { ok: true, count: 42 });

    // 3. Incoming parent message -> pending draft, NO outbound sent yet
    const res1 = await handleIncomingMessage(
      {
        channel: 'simulator',
        simulatedChannel: 'messenger',
        externalUserId: 'parent_test_1',
        displayName: 'Chị Hương',
        text: 'Nếu đội Innovator thi 2 robot mà 1 robot bị hỏng giữa chừng thì sao ạ?',
        externalMessageId: 'ext_msg_1',
        timestampMs: Date.now(),
      },
      { immediate: true },
    );

    assert.equal(res1.deduplicated, false);
    assert.ok(res1.draft, 'Draft should be generated');
    assert.equal(res1.draft.status, 'pending');
    assert.ok(res1.draft.citations.length > 0, 'Draft should include citations');

    let msgs = await repository.listMessages(res1.conversation.id);
    assert.equal(msgs.length, 1, 'Only inbound parent message should exist before approval');
    assert.equal(msgs[0].direction, 'inbound');

    // 4. Rapid follow-up message -> marks previous draft outdated & creates new draft
    const res2 = await handleIncomingMessage(
      {
        channel: 'simulator',
        simulatedChannel: 'messenger',
        externalUserId: 'parent_test_1',
        displayName: 'Chị Hương',
        text: 'À cho hỏi thêm lệ phí quốc tế bảng Innovator là bao nhiêu?',
        externalMessageId: 'ext_msg_2',
        timestampMs: Date.now() + 100,
      },
      { immediate: true },
    );

    const oldDraft = (await repository.getDraftById(res1.draft.id))!;
    assert.equal(oldDraft.status, 'outdated', 'Old pending draft must become outdated');
    assert.ok(res2.draft, 'New draft must be generated');
    assert.equal(res2.draft.status, 'pending', 'New draft must be pending');

    // Approving an outdated draft must fail with 409 Conflict
    await assert.rejects(
      () => approveAndSendDraft(oldDraft.id),
      (err: unknown) => err instanceof HttpError && err.statusCode === 409,
    );

    // 5. Approve & edit latest draft + save as FAQ
    const draft2 = res2.draft;
    const editedReply = `${draft2.draftText}\n\n(Đã kiểm tra xác nhận bởi Pythaverse Admin.)`;
    const approved = await approveAndSendDraft(draft2.id, {
      editedText: editedReply,
      reviewerName: 'Tester Admin',
      saveAsFaq: true,
      faqQuestion: 'Lệ phí và xử lý hỏng 1 robot bảng Innovator?',
    });

    assert.equal(approved.draft.status, 'edited_and_sent');
    assert.equal(approved.outboundMessage.direction, 'outbound');
    assert.equal(approved.outboundMessage.senderType, 'bot_approved');
    assert.ok(approved.faq && approved.faq.id > 0, 'Approved FAQ should be saved');

    // Double-approval must fail with 409
    await assert.rejects(
      () => approveAndSendDraft(draft2.id),
      (err: unknown) => err instanceof HttpError && err.statusCode === 409,
    );

    // 6. Deduplication check
    const dup = await handleIncomingMessage({
      channel: 'simulator',
      simulatedChannel: 'messenger',
      externalUserId: 'parent_test_1',
      displayName: 'Chị Hương',
      text: 'Duplicate payload',
      externalMessageId: 'ext_msg_2',
      timestampMs: Date.now(),
    });
    assert.equal(dup.deduplicated, true);

    // 7. Native human Echo cancels pending draft
    const res3 = await handleIncomingMessage(
      {
        channel: 'simulator',
        simulatedChannel: 'messenger',
        externalUserId: 'parent_test_1',
        displayName: 'Chị Hương',
        text: 'Cho hỏi thêm về vòng Việt Nam và hoàn phí nếu bé ốm?',
        externalMessageId: 'ext_msg_3',
        timestampMs: Date.now() + 200,
      },
      { immediate: true },
    );
    assert.equal(res3.draft?.needsHumanAttention, true, 'Out-of-scope question must flag needsHumanAttention');

    await handleIncomingMessage({
      channel: 'simulator',
      simulatedChannel: 'messenger',
      externalUserId: 'parent_test_1',
      displayName: 'Chị Hương',
      text: 'Admin đã gọi điện tư vấn trực tiếp cho chị rồi nhé.',
      externalMessageId: 'ext_echo_1',
      timestampMs: Date.now() + 300,
      isEcho: true,
    });

    const cancelledDraft = (await repository.getDraftById(res3.draft!.id))!;
    assert.equal(cancelledDraft.status, 'cancelled_by_native_reply');

    // 8. Webhook parsers & Meta signature verification
    assert.equal(
      verifyMessengerQuery({
        'hub.mode': 'subscribe',
        'hub.verify_token': config.messenger.verifyToken,
        'hub.challenge': '12345',
      }).challenge,
      '12345',
    );
    assert.equal(
      verifyWhatsAppQuery({
        'hub.mode': 'subscribe',
        'hub.verify_token': config.whatsapp.verifyToken,
        'hub.challenge': '67890',
      }).challenge,
      '67890',
    );

    const fbParsed = parseMessengerPayload({
      object: 'page',
      entry: [
        {
          messaging: [
            { sender: { id: 'psid_1' }, timestamp: 1700000000000, message: { mid: 'm1', text: 'Hi FB' } },
            {
              sender: { id: 'page_1' },
              recipient: { id: 'psid_1' },
              timestamp: 1700000001000,
              message: { mid: 'm_bot', text: 'Bot echo', is_echo: true, metadata: BOT_ECHO_METADATA },
            },
            {
              sender: { id: 'page_1' },
              recipient: { id: 'psid_1' },
              timestamp: 1700000002000,
              message: { mid: 'm_human', text: 'Human echo', is_echo: true },
            },
          ],
        },
      ],
    });
    assert.equal(fbParsed.length, 2, 'Bot self-echo must be ignored; human echo & parent msg kept');
    assert.equal(fbParsed[0].isEcho, false);
    assert.equal(fbParsed[1].isEcho, true);

    const waParsed = parseWhatsAppPayload({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              value: {
                contacts: [{ wa_id: '84901234567', profile: { name: 'Anh Minh' } }],
                messages: [{ id: 'wamid.1', from: '84901234567', timestamp: '1700000000', type: 'text', text: { body: 'Hi WA' } }],
              },
            },
          ],
        },
      ],
    });
    assert.equal(waParsed.length, 1);
    assert.equal(waParsed[0].displayName, 'Anh Minh');

    const tgParsed = parseTelegramPayload({
      message: {
        message_id: 99,
        date: 1700000000,
        text: 'Hi TG',
        from: { id: 555, first_name: 'Minh', last_name: 'Tran' },
        chat: { id: 555 },
      },
    });
    assert.equal(tgParsed.length, 1);
    assert.equal(tgParsed[0].displayName, 'Minh Tran');

    // Signature test (when secret temporarily set)
    const mutableConfig = config as { metaAppSecret: string };
    const prevSecret = mutableConfig.metaAppSecret;
    mutableConfig.metaAppSecret = 'test_secret_123';
    const raw = Buffer.from('{"hello":"world"}', 'utf8');
    const validSig = `sha256=${crypto.createHmac('sha256', 'test_secret_123').update(raw).digest('hex')}`;
    assert.equal(verifyMetaSignature(raw, validSig), true);
    assert.equal(verifyMetaSignature(raw, 'sha256=deadbeef'), false);
    mutableConfig.metaAppSecret = prevSecret;

    // 9. Express HTTP server endpoint probe (start, probe, close in-process)
    await closeDatabase();
    const app = await createApp({ dbPath: ':memory:' });
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
      const healthRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(healthRes.status, 200);
      const healthJson = (await healthRes.json()) as { ok: boolean; storage?: { mode: string } };
      assert.equal(healthJson.ok, true);
      assert.ok(healthJson.storage?.mode);

      const htmlRes = await fetch(`${baseUrl}/`);
      assert.equal(htmlRes.status, 200);
      const htmlText = await htmlRes.text();
      assert.ok(htmlText.includes('Pythaverse AIROC 2026'));

      // Unauthenticated dashboard API must be blocked with 401
      const unauthConv = await fetch(`${baseUrl}/api/conversations`);
      assert.equal(unauthConv.status, 401);

      // Login with default seeded admin
      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: config.auth.adminUsername,
          password: config.auth.adminPassword,
        }),
      });
      assert.equal(loginRes.status, 200);
      const setCookie = loginRes.headers.get('set-cookie') ?? '';
      const sessionCookie = setCookie.split(';')[0];
      assert.ok(sessionCookie.includes('ptv_airoc_session='), 'Login must set session cookie');

      const authHeaders = {
        'Content-Type': 'application/json',
        Cookie: sessionCookie,
      };

      const meRes = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: sessionCookie } });
      const meJson = (await meRes.json()) as { authEnabled: boolean; user: { username: string; role: string } | null };
      assert.equal(meJson.authEnabled, true);
      assert.equal(meJson.user?.role, 'admin');

      const statusRes = await fetch(`${baseUrl}/api/status`, { headers: { Cookie: sessionCookie } });
      assert.equal(statusRes.status, 200);
      const statusJson = (await statusRes.json()) as {
        ok: boolean;
        realtimeMode?: string;
        storage?: { mode: string };
        knowledge: { sourceCount: number };
      };
      assert.equal(statusJson.ok, true);
      assert.equal(statusJson.knowledge.sourceCount, 11);
      assert.ok(statusJson.realtimeMode === 'sse' || statusJson.realtimeMode === 'polling');
      assert.ok(statusJson.storage?.mode);

      const knowRes = await fetch(`${baseUrl}/api/knowledge`, { headers: { Cookie: sessionCookie } });
      assert.equal(knowRes.status, 200);

      const simRes = await fetch(`${baseUrl}/api/simulator/send`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          simulatedChannel: 'whatsapp',
          text: 'Con mình 10 tuổi thi bảng nào và lệ phí bao nhiêu?',
          immediate: true,
        }),
      });
      assert.equal(simRes.status, 201);
      const simJson = (await simRes.json()) as { conversation: { id: number }; draft?: { id: number; status: string } };
      assert.equal(simJson.draft?.status, 'pending');

      // Staff user CRUD + conversation presence claim
      const newUserRes = await fetch(`${baseUrl}/api/users`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          username: 'reviewer.mai',
          displayName: 'Cô Mai',
          password: 'password123',
          role: 'reviewer',
        }),
      });
      assert.equal(newUserRes.status, 201);
      const newUserJson = (await newUserRes.json()) as { user: { id: number } };

      const claimRes = await fetch(`${baseUrl}/api/conversations/${simJson.conversation.id}/claim`, {
        method: 'POST',
        headers: authHeaders,
        body: '{}',
      });
      assert.equal(claimRes.status, 200);

      const convRes = await fetch(`${baseUrl}/api/conversations`, { headers: { Cookie: sessionCookie } });
      assert.equal(convRes.status, 200);
      const convJson = (await convRes.json()) as {
        conversations: Array<{ claimedBy?: { displayName: string } | null }>;
        stats: { pendingDrafts: number };
      };
      assert.equal(convJson.conversations.length, 1);
      assert.equal(convJson.stats.pendingDrafts, 1);
      assert.ok(convJson.conversations[0].claimedBy?.displayName);

      const delUserRes = await fetch(`${baseUrl}/api/users/${newUserJson.user.id}`, {
        method: 'DELETE',
        headers: { Cookie: sessionCookie },
      });
      assert.equal(delUserRes.status, 200);

      const approveRes = await fetch(`${baseUrl}/api/drafts/${simJson.draft!.id}/approve`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ reviewerName: 'HTTP Probe Admin' }),
      });
      assert.equal(approveRes.status, 200);

      // 10. Extension assist endpoint + X-Bridge-Key + CORS check
      const prevBridgeKey = (config as { bridgeApiKey: string }).bridgeApiKey;
      (config as { bridgeApiKey: string }).bridgeApiKey = 'test_bridge_key_999';

      const badAssist = await fetch(`${baseUrl}/api/assist/draft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Bridge-Key': 'wrong_key' },
        body: JSON.stringify({ questionText: 'Test' }),
      });
      assert.equal(badAssist.status, 401);

      const assistRes = await fetch(`${baseUrl}/api/assist/draft`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Bridge-Key': 'test_bridge_key_999',
          Origin: 'chrome-extension://abcdefghijklmnop',
        },
        body: JSON.stringify({
          platform: 'Meta Business Suite',
          questionText: 'Lệ phí bảng Master là bao nhiêu USD?',
        }),
      });
      assert.equal(assistRes.status, 200);
      assert.equal(
        assistRes.headers.get('access-control-allow-origin'),
        'chrome-extension://abcdefghijklmnop',
      );
      const assistJson = (await assistRes.json()) as {
        ok: boolean;
        conversationId?: number;
        draftId?: number;
        draft?: { draftReply: string; citations: unknown[] };
      };
      assert.equal(assistJson.ok, true);
      assert.ok((assistJson.conversationId ?? 0) > 0, 'Assist endpoint must persist conversation to Dashboard');
      assert.ok((assistJson.draftId ?? 0) > 0, 'Assist endpoint must persist pending draft to Dashboard');
      assert.ok((assistJson.draft?.draftReply ?? '').length > 10);

      const convAfterAssist = (await (
        await fetch(`${baseUrl}/api/conversations`, { headers: { Cookie: sessionCookie } })
      ).json()) as {
        conversations: Array<{ id: number; pendingDraftCount?: number }>;
      };
      assert.ok(
        convAfterAssist.conversations.some((c) => c.id === assistJson.conversationId && (c.pendingDraftCount ?? 0) > 0),
        'Persisted assist conversation must appear on Dashboard with pending draft',
      );

      // 11. Chrome Extension files & manifest check
      const extDir = path.resolve(process.cwd(), 'chrome-extension');
      const manifestRaw = fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8');
      const manifest = JSON.parse(manifestRaw) as {
        manifest_version: number;
        permissions: string[];
        content_scripts: Array<{ matches: string[] }>;
      };
      assert.equal(manifest.manifest_version, 3);
      assert.ok(manifest.permissions.includes('tabs'));
      assert.ok(manifest.content_scripts[0].matches.includes('https://business.facebook.com/*'));
      for (const f of ['background.js', 'content.js', 'popup.html', 'popup.js']) {
        assert.ok(fs.existsSync(path.join(extDir, f)), `Missing extension file ${f}`);
      }

      // 12. Two-way Extension Bridge end-to-end flow (admin-key + heartbeat -> incoming -> approve -> outbox -> ack)
      const adminKeyRes = await fetch(`${baseUrl}/api/bridge/admin-key`, {
        headers: { Cookie: sessionCookie },
      });
      assert.equal(adminKeyRes.status, 200);
      const adminKeyJson = (await adminKeyRes.json()) as {
        ok: boolean;
        bridgeApiKey: string;
        required: boolean;
      };
      assert.equal(adminKeyJson.ok, true);
      assert.equal(adminKeyJson.bridgeApiKey, 'test_bridge_key_999');
      assert.equal(adminKeyJson.required, true);

      // Reviewer must receive 403 on /api/bridge/admin-key
      await fetch(`${baseUrl}/api/users`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          username: 'reviewer.check',
          displayName: 'Reviewer Check',
          password: 'password123',
          role: 'reviewer',
        }),
      });
      const revLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'reviewer.check', password: 'password123' }),
      });
      assert.equal(revLoginRes.status, 200);
      const revCookie = (revLoginRes.headers.get('set-cookie') ?? '').split(';')[0];
      const revKeyRes = await fetch(`${baseUrl}/api/bridge/admin-key`, {
        headers: { Cookie: revCookie },
      });
      assert.equal(revKeyRes.status, 403, 'Reviewer must not access admin bridgeApiKey');

      // Cookie-authenticated heartbeat works without X-Bridge-Key
      const cookieHbRes = await fetch(`${baseUrl}/api/bridge/heartbeat`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ platform: 'Meta Business Suite' }),
      });
      assert.equal(cookieHbRes.status, 200);

      const bridgeHeaders = {
        'Content-Type': 'application/json',
        'X-Bridge-Key': 'test_bridge_key_999',
      };

      const hbRes = await fetch(`${baseUrl}/api/bridge/heartbeat`, {
        method: 'POST',
        headers: bridgeHeaders,
        body: JSON.stringify({
          platform: 'Meta Business Suite',
          tabUrl: 'https://business.facebook.com/latest/inbox/all/?selected_item_id=100074725565183',
        }),
      });
      assert.equal(hbRes.status, 200);
      const hbJson = (await hbRes.json()) as { connected: boolean };
      assert.equal(hbJson.connected, true);

      const statusAfterHb = (await (
        await fetch(`${baseUrl}/api/status`, { headers: { 'X-Bridge-Key': 'test_bridge_key_999' } })
      ).json()) as {
        channels: { extension: { connected: boolean } };
      };
      assert.equal(statusAfterHb.channels.extension.connected, true);

      const incRes = await fetch(`${baseUrl}/api/bridge/incoming`, {
        method: 'POST',
        headers: bridgeHeaders,
        body: JSON.stringify({
          platform: 'messenger',
          threadId: '100074725565183',
          displayName: 'Chị Mai (Facebook)',
          threadUrl: 'https://business.facebook.com/latest/inbox/all/?selected_item_id=100074725565183',
          parentProfile: {
            parentName: 'Chị Mai (Facebook)',
            hometown: 'Hà Nội',
            profileUrl: 'https://www.facebook.com/100074725565183',
          },
          messages: [
            {
              externalMessageId: 'ext_msg_fb_1',
              role: 'parent',
              text: 'Chào shop, con mình 12 tuổi thi bảng nào ạ?',
            },
          ],
        }),
      });
      assert.equal(incRes.status, 200);
      const incJson = (await incRes.json()) as {
        ok: boolean;
        conversationId: number;
        ingestedCount: number;
        draft?: { id: number; status: string };
      };
      assert.equal(incJson.ok, true);
      assert.equal(incJson.ingestedCount, 1);
      assert.equal(incJson.draft?.status, 'pending');

      // Re-sending same message must deduplicate cleanly
      const incDupRes = await fetch(`${baseUrl}/api/bridge/incoming`, {
        method: 'POST',
        headers: bridgeHeaders,
        body: JSON.stringify({
          platform: 'messenger',
          threadId: '100074725565183',
          displayName: 'Chị Mai (Facebook)',
          messages: [
            {
              externalMessageId: 'ext_msg_fb_1',
              role: 'parent',
              text: 'Chào shop, con mình 12 tuổi thi bảng nào ạ?',
            },
          ],
        }),
      });
      const incDupJson = (await incDupRes.json()) as { ingestedCount: number; skippedCount: number };
      assert.equal(incDupJson.ingestedCount, 0);
      assert.equal(incDupJson.skippedCount, 1);

      // Approving draft from Dashboard must enqueue item in bridge_outbox
      const extApproveRes = await fetch(`${baseUrl}/api/drafts/${incJson.draft!.id}/approve`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ reviewerName: 'Dashboard Reviewer' }),
      });
      assert.equal(extApproveRes.status, 200);

      const outboxRes = await fetch(`${baseUrl}/api/bridge/outbox`, { headers: { 'X-Bridge-Key': 'test_bridge_key_999' } });
      assert.equal(outboxRes.status, 200);
      const outboxJson = (await outboxRes.json()) as {
        items: Array<{ id: number; externalUserId: string; status: string; threadUrl: string | null }>;
      };
      assert.equal(outboxJson.items.length, 1);
      assert.equal(outboxJson.items[0].externalUserId, '100074725565183');
      assert.equal(outboxJson.items[0].status, 'queued');
      assert.ok(outboxJson.items[0].threadUrl?.includes('100074725565183'));

      // Extension ACK marks outbox as sent & clears queued list
      const ackRes = await fetch(`${baseUrl}/api/bridge/outbox/${outboxJson.items[0].id}/ack`, {
        method: 'POST',
        headers: bridgeHeaders,
        body: JSON.stringify({ status: 'sent' }),
      });
      assert.equal(ackRes.status, 200);

      const outboxAfterAck = (await (
        await fetch(`${baseUrl}/api/bridge/outbox`, { headers: { 'X-Bridge-Key': 'test_bridge_key_999' } })
      ).json()) as {
        items: unknown[];
      };
      assert.equal(outboxAfterAck.items.length, 0);

      const convDetailAfterAck = (await (
        await fetch(`${baseUrl}/api/conversations/${incJson.conversationId}`, { headers: { Cookie: sessionCookie } })
      ).json()) as {
        conversation: {
          threadUrl: string | null;
          parentProfile?: { hometown?: string; childAge?: string; profileUrl?: string; age?: string } | null;
        };
        messages: Array<{ direction: string; metadata: { deliveryStatus?: string } | null }>;
      };
      assert.ok(convDetailAfterAck.conversation.threadUrl?.includes('100074725565183'));
      assert.equal(convDetailAfterAck.conversation.parentProfile?.hometown, 'Hà Nội');
      assert.equal(convDetailAfterAck.conversation.parentProfile?.childAge, '12 tuổi');
      assert.equal(
        convDetailAfterAck.conversation.parentProfile?.profileUrl,
        'https://www.facebook.com/100074725565183',
      );
      const lastOutbound = convDetailAfterAck.messages.find((m) => m.direction === 'outbound');
      assert.equal(lastOutbound?.metadata?.deliveryStatus, 'sent');

      // Manual profile update endpoint persists edited fields
      const profSaveRes = await fetch(`${baseUrl}/api/conversations/${incJson.conversationId}/profile`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          displayName: 'Nguyễn Thị Mai',
          parentProfile: {
            parentName: 'Nguyễn Thị Mai',
            age: '37 tuổi',
            hometown: 'Phú Thọ',
            childAge: '12 tuổi',
          },
        }),
      });
      assert.equal(profSaveRes.status, 200);
      const profSaveJson = (await profSaveRes.json()) as {
        conversation: { displayName: string; parentProfile?: { age?: string; hometown?: string } | null };
      };
      assert.equal(profSaveJson.conversation.displayName, 'Nguyễn Thị Mai');
      assert.equal(profSaveJson.conversation.parentProfile?.age, '37 tuổi');
      assert.equal(profSaveJson.conversation.parentProfile?.hometown, 'Phú Thọ');

      // 13. Media Library CRUD + AI suggestion + inbound parent image upload/serve + outbox mediaItems
      const tinyPngDataUrl =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

      const mediaCreateRes = await fetch(`${baseUrl}/api/media`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          name: 'Sơ đồ dây cắm robot Leanbot chuẩn',
          category: 'Robot Leanbot',
          tags: 'leanbot, so do day, robot, cam bien',
          description: 'Ảnh minh họa cách cắm dây động cơ và cảm biến robot Leanbot khi phụ huynh hỏi',
          dataUrl: tinyPngDataUrl,
        }),
      });
      assert.equal(mediaCreateRes.status, 201);
      const mediaCreateJson = (await mediaCreateRes.json()) as {
        ok: boolean;
        asset: { id: number; name: string; url: string };
      };
      assert.equal(mediaCreateJson.ok, true);
      assert.ok(mediaCreateJson.asset.id > 0);

      const mediaListRes = await fetch(`${baseUrl}/api/media?category=Robot%20Leanbot`, {
        headers: { Cookie: sessionCookie },
      });
      assert.equal(mediaListRes.status, 200);
      const mediaListJson = (await mediaListRes.json()) as { media: Array<{ id: number; name: string }> };
      assert.equal(mediaListJson.media.length, 1);

      const mediaRawRes = await fetch(`${baseUrl}${mediaCreateJson.asset.url}`, {
        headers: { Cookie: sessionCookie },
      });
      assert.equal(mediaRawRes.status, 200);
      assert.equal(mediaRawRes.headers.get('content-type'), 'image/png');

      // Incoming parent message with broken robot photo + request for diagram
      const imgIncRes = await fetch(`${baseUrl}/api/bridge/incoming`, {
        method: 'POST',
        headers: bridgeHeaders,
        body: JSON.stringify({
          platform: 'messenger',
          threadId: 'parent_img_test_99',
          displayName: 'Anh Tuấn',
          messages: [
            {
              externalMessageId: 'ext_img_parent_1',
              role: 'parent',
              text: 'Robot Leanbot của con bị lỗi dây, cho mình xin hình ảnh sơ đồ dây cắm chuẩn với ạ.',
              imageDataUrl: tinyPngDataUrl,
            },
          ],
        }),
      });
      assert.equal(imgIncRes.status, 200);
      const imgIncJson = (await imgIncRes.json()) as {
        conversationId: number;
        draft?: { id: number; suggestedMediaIds?: number[] };
      };
      assert.ok(
        imgIncJson.draft?.suggestedMediaIds?.includes(mediaCreateJson.asset.id),
        'AI/fallback should suggest matching image ID from media library',
      );

      // Conversation detail sanitizes base64 into lightweight URL and serves binary image
      const imgConvDetail = (await (
        await fetch(`${baseUrl}/api/conversations/${imgIncJson.conversationId}`, {
          headers: { Cookie: sessionCookie },
        })
      ).json()) as {
        messages: Array<{ id: number; direction: string; metadata?: { images?: Array<{ url: string }> } }>;
      };
      const inboundImgUrl = imgConvDetail.messages.find((m) => m.direction === 'inbound')?.metadata?.images?.[0]?.url;
      assert.ok(inboundImgUrl?.startsWith('/api/messages/'), 'Must expose URL for inbound image');

      const servedInboundImgRes = await fetch(`${baseUrl}${inboundImgUrl}`, {
        headers: { Cookie: sessionCookie },
      });
      assert.equal(servedInboundImgRes.status, 200);
      assert.equal(servedInboundImgRes.headers.get('content-type'), 'image/png');

      // Approve draft with selected mediaId -> outbox resolves mediaItems for Chrome Extension
      const approveImgRes = await fetch(`${baseUrl}/api/drafts/${imgIncJson.draft!.id}/approve`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          reviewerName: 'Tester Admin',
          mediaIds: [mediaCreateJson.asset.id],
        }),
      });
      assert.equal(approveImgRes.status, 200);

      const outboxMediaJson = (await (
        await fetch(`${baseUrl}/api/bridge/outbox`, { headers: { 'X-Bridge-Key': 'test_bridge_key_999' } })
      ).json()) as {
        items: Array<{ mediaIds?: number[]; mediaItems?: Array<{ id: number; url: string }> }>;
      };
      assert.equal(outboxMediaJson.items.length, 1);
      assert.equal(outboxMediaJson.items[0].mediaItems?.[0]?.id, mediaCreateJson.asset.id);

      const delMediaRes = await fetch(`${baseUrl}/api/media/${mediaCreateJson.asset.id}`, {
        method: 'DELETE',
        headers: { Cookie: sessionCookie },
      });
      assert.equal(delMediaRes.status, 200);

      // 14. Sync ordering, sidebar-to-snapshot reconciliation, scroll-up protection & Admin delete
      const sbSeedRes = await fetch(`${baseUrl}/api/bridge/incoming`, {
        method: 'POST',
        headers: bridgeHeaders,
        body: JSON.stringify({
          platform: 'messenger',
          threadId: 'order_test_1',
          displayName: 'Phụ huynh Order Test',
          syncMode: 'sidebar_preview',
          messages: [
            {
              externalMessageId: 'ext_sb_order_1',
              role: 'parent',
              text: 'Chào shop, cho mình hỏi về lịch thi...',
              timestampMs: Date.now() - 500,
            },
          ],
        }),
      });
      assert.equal(sbSeedRes.status, 200);
      const sbSeedJson = (await sbSeedRes.json()) as { conversationId: number; ingestedCount: number };
      assert.equal(sbSeedJson.ingestedCount, 1);

      const snapshotSyncRes = await fetch(`${baseUrl}/api/bridge/incoming`, {
        method: 'POST',
        headers: bridgeHeaders,
        body: JSON.stringify({
          platform: 'messenger',
          threadId: 'order_test_1',
          displayName: 'Phụ huynh Order Test',
          syncMode: 'thread_snapshot',
          isNearBottom: true,
          messages: [
            {
              externalMessageId: 'ext_messenger_order_test_1_old1',
              role: 'parent',
              text: 'Xin chào trung tâm.',
            },
            {
              externalMessageId: 'ext_messenger_order_test_1_old2',
              role: 'staff',
              text: 'Chào phụ huynh, bên em hỗ trợ ngay ạ.',
            },
            {
              externalMessageId: 'ext_messenger_order_test_1_latest',
              role: 'parent',
              text: 'Chào shop, cho mình hỏi về lịch thi AIROC 2026 chi tiết nhé!',
            },
          ],
        }),
      });
      assert.equal(snapshotSyncRes.status, 200);

      const orderConvDetail = (await (
        await fetch(`${baseUrl}/api/conversations/${sbSeedJson.conversationId}`, {
          headers: { Cookie: sessionCookie },
        })
      ).json()) as {
        conversation: { lastMessagePreview: string | null };
        messages: Array<{ text: string; direction: string }>;
      };
      assert.equal(orderConvDetail.messages.length, 3, 'Must reconcile sidebar preview with snapshot without duplicating newest msg');
      assert.equal(orderConvDetail.messages[0].text, 'Xin chào trung tâm.');
      assert.equal(orderConvDetail.messages[1].text, 'Chào phụ huynh, bên em hỗ trợ ngay ạ.');
      assert.equal(
        orderConvDetail.messages[2].text,
        'Chào shop, cho mình hỏi về lịch thi AIROC 2026 chi tiết nhé!',
      );
      assert.ok(
        orderConvDetail.conversation.lastMessagePreview?.includes('lịch thi AIROC 2026 chi tiết'),
        'lastMessagePreview must keep newest message, not old backfill',
      );

      // Sending scrolled-up old messages must NOT ingest or overwrite newest
      const scrolledUpRes = await fetch(`${baseUrl}/api/bridge/incoming`, {
        method: 'POST',
        headers: bridgeHeaders,
        body: JSON.stringify({
          platform: 'messenger',
          threadId: 'order_test_1',
          displayName: 'Phụ huynh Order Test',
          syncMode: 'thread_snapshot',
          isNearBottom: false,
          messages: [
            {
              externalMessageId: 'ext_messenger_order_test_1_ancient',
              role: 'parent',
              text: 'Tin nhắn từ tháng trước.',
            },
            {
              externalMessageId: 'ext_messenger_order_test_1_old1',
              role: 'parent',
              text: 'Xin chào trung tâm.',
            },
          ],
        }),
      });
      assert.equal(scrolledUpRes.status, 200);
      const scrolledUpJson = (await scrolledUpRes.json()) as { ingestedCount: number };
      assert.equal(scrolledUpJson.ingestedCount, 0, 'Scrolled-up older messages must not be appended after newest');

      // Sidebar older vs newer timestamp ordering check
      const nowOrder = Date.now();
      await fetch(`${baseUrl}/api/bridge/incoming`, {
        method: 'POST',
        headers: bridgeHeaders,
        body: JSON.stringify({
          platform: 'messenger',
          threadId: 'thread_older_ts',
          displayName: 'Phụ huynh Cũ',
          syncMode: 'sidebar_preview',
          messages: [
            {
              externalMessageId: 'ext_sb_older_1',
              role: 'parent',
              text: 'Tin cũ hơn',
              timestampMs: nowOrder + 5_000,
            },
          ],
        }),
      });
      await fetch(`${baseUrl}/api/bridge/incoming`, {
        method: 'POST',
        headers: bridgeHeaders,
        body: JSON.stringify({
          platform: 'messenger',
          threadId: 'thread_newer_ts',
          displayName: 'Phụ huynh Mới Nhất',
          syncMode: 'sidebar_preview',
          messages: [
            {
              externalMessageId: 'ext_sb_newer_1',
              role: 'parent',
              text: 'Tin mới nhất',
              timestampMs: nowOrder + 15_000,
            },
          ],
        }),
      });

      const listAfterOrder = (await (
        await fetch(`${baseUrl}/api/conversations`, { headers: { Cookie: sessionCookie } })
      ).json()) as {
        conversations: Array<{ externalUserId: string; id: number }>;
      };
      const idxNewer = listAfterOrder.conversations.findIndex((c) => c.externalUserId === 'thread_newer_ts');
      const idxOlder = listAfterOrder.conversations.findIndex((c) => c.externalUserId === 'thread_older_ts');
      assert.ok(idxNewer !== -1 && idxOlder !== -1 && idxNewer < idxOlder, 'Newer thread must rank above older thread');

      // Thread ending with staff reply must NOT generate pending AI draft
      const staffLastRes = await fetch(`${baseUrl}/api/bridge/incoming`, {
        method: 'POST',
        headers: bridgeHeaders,
        body: JSON.stringify({
          platform: 'messenger',
          threadId: 'thread_staff_last',
          displayName: 'Phụ huynh Đã Trả Lời',
          syncMode: 'thread_snapshot',
          isNearBottom: true,
          messages: [
            {
              externalMessageId: 'ext_staff_last_1',
              role: 'parent',
              text: 'Shop ơi hỗ trợ mình nhé.',
            },
            {
              externalMessageId: 'ext_staff_last_2',
              role: 'staff',
              text: 'Dạ bên em đã hỗ trợ xong rồi ạ.',
            },
          ],
        }),
      });
      assert.equal(staffLastRes.status, 200);
      const staffLastJson = (await staffLastRes.json()) as { conversationId: number; draft: unknown };
      assert.equal(staffLastJson.draft, null, 'Thread ending with staff message must not return a pending draft');
      const staffLastDetail = (await (
        await fetch(`${baseUrl}/api/conversations/${staffLastJson.conversationId}`, {
          headers: { Cookie: sessionCookie },
        })
      ).json()) as { drafts: Array<{ status: string }> };
      assert.equal(
        staffLastDetail.drafts.filter((d) => d.status === 'pending').length,
        0,
        'No pending draft should exist when staff replied last',
      );

      // Admin delete conversation works cleanly
      const delConvRes = await fetch(`${baseUrl}/api/conversations/${sbSeedJson.conversationId}`, {
        method: 'DELETE',
        headers: { Cookie: sessionCookie },
      });
      assert.equal(delConvRes.status, 200);
      const getDeletedConv = await fetch(`${baseUrl}/api/conversations/${sbSeedJson.conversationId}`, {
        headers: { Cookie: sessionCookie },
      });
      assert.equal(getDeletedConv.status, 404);

      // 15. Dynamic Web Knowledge Documents (DOCX ZIP parser + AI auto-update + toggle/delete), Manual Reply Media & Image Auto-Heal
      const buildMinimalDocxDataUrl = (paragraphText: string): string => {
        const xml = `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${paragraphText}</w:t></w:r></w:p></w:body></w:document>`;
        const nameBuf = Buffer.from('word/document.xml', 'utf8');
        const uncomp = Buffer.from(xml, 'utf8');
        const comp = zlib.deflateRawSync(uncomp);

        const localHeader = Buffer.alloc(30 + nameBuf.length);
        localHeader.writeUInt32LE(0x04034b50, 0);
        localHeader.writeUInt16LE(20, 4);
        localHeader.writeUInt16LE(8, 10 - 2); // compression method at offset 8
        localHeader.writeUInt32LE(comp.length, 18);
        localHeader.writeUInt32LE(uncomp.length, 22);
        localHeader.writeUInt16LE(nameBuf.length, 26);
        nameBuf.copy(localHeader, 30);

        const cdOffset = localHeader.length + comp.length;
        const cdHeader = Buffer.alloc(46 + nameBuf.length);
        cdHeader.writeUInt32LE(0x02014b50, 0);
        cdHeader.writeUInt16LE(20, 4);
        cdHeader.writeUInt16LE(20, 6);
        cdHeader.writeUInt16LE(8, 10);
        cdHeader.writeUInt32LE(comp.length, 20);
        cdHeader.writeUInt32LE(uncomp.length, 24);
        cdHeader.writeUInt16LE(nameBuf.length, 28);
        cdHeader.writeUInt32LE(0, 42);
        nameBuf.copy(cdHeader, 46);

        const eocd = Buffer.alloc(22);
        eocd.writeUInt32LE(0x06054b50, 0);
        eocd.writeUInt16LE(1, 8);
        eocd.writeUInt16LE(1, 10);
        eocd.writeUInt32LE(cdHeader.length, 12);
        eocd.writeUInt32LE(cdOffset, 16);

        const zipBuf = Buffer.concat([localHeader, comp, cdHeader, eocd]);
        return `data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,${zipBuf.toString('base64')}`;
      };

      const docxDataUrl = buildMinimalDocxDataUrl(
        'Vòng Quốc gia Việt Nam AIROC 2026 mở đăng ký đến 20/12/2026 tại Trung tâm Đổi mới sáng tạo Hà Nội, lệ phí 850.000 VNĐ mỗi đội.',
      );

      const uploadDocRes = await fetch(`${baseUrl}/api/knowledge/docs`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          title: 'Thông báo Vòng Quốc gia Việt Nam AIROC 2026',
          category: 'Lịch trình & Lệ phí',
          priority: 200,
          fileName: 'lich-thi-vn.docx',
          fileDataUrl: docxDataUrl,
        }),
      });
      assert.equal(uploadDocRes.status, 201);
      const uploadDocJson = (await uploadDocRes.json()) as {
        ok: boolean;
        doc: { id: number; content: string; isActive: boolean };
      };
      assert.equal(uploadDocJson.ok, true);
      assert.ok(uploadDocJson.doc.content.includes('850.000 VNĐ'), 'DOCX parser must extract Vietnamese text');

      // Send parent question asking about the newly uploaded info -> AI/fallback must use it automatically
      const dynAskRes = await fetch(`${baseUrl}/api/bridge/incoming`, {
        method: 'POST',
        headers: bridgeHeaders,
        body: JSON.stringify({
          platform: 'messenger',
          threadId: 'dyn_doc_test_1',
          displayName: 'Chị Lan Động',
          syncMode: 'thread_snapshot',
          isNearBottom: true,
          messages: [
            {
              externalMessageId: 'ext_dyn_doc_q1',
              role: 'parent',
              text: 'Cho hỏi lệ phí và địa điểm Vòng Quốc gia Việt Nam AIROC 2026 ạ?',
            },
          ],
        }),
      });
      assert.equal(dynAskRes.status, 200);
      const dynAskJson = (await dynAskRes.json()) as {
        conversationId: number;
        draft?: { draftText: string; citations: Array<{ source: string }> };
      };
      assert.ok(
        dynAskJson.draft?.draftText.includes('850.000') && dynAskJson.draft?.draftText.includes('20/12/2026'),
        'AI/fallback draft must automatically incorporate uploaded web knowledge document',
      );

      // Toggle document inactive & delete cleanly
      const toggleDocRes = await fetch(`${baseUrl}/api/knowledge/docs/${uploadDocJson.doc.id}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ isActive: false }),
      });
      assert.equal(toggleDocRes.status, 200);
      const toggleDocJson = (await toggleDocRes.json()) as { doc: { isActive: boolean } };
      assert.equal(toggleDocJson.doc.isActive, false);

      const delDocRes = await fetch(`${baseUrl}/api/knowledge/docs/${uploadDocJson.doc.id}`, {
        method: 'DELETE',
        headers: { Cookie: sessionCookie },
      });
      assert.equal(delDocRes.status, 200);

      // Manual reply with media attachment from Media Library
      const manualMediaAssetRes = await fetch(`${baseUrl}/api/media`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          name: 'Ảnh hướng dẫn đấu dây thủ công',
          category: 'Robot Leanbot',
          dataUrl: tinyPngDataUrl,
        }),
      });
      assert.equal(manualMediaAssetRes.status, 201);
      const manualMediaAsset = (await manualMediaAssetRes.json()) as { asset: { id: number } };

      const manualReplyRes = await fetch(`${baseUrl}/api/conversations/${dynAskJson.conversationId}/manual-reply`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          text: 'Em gửi anh/chị ảnh hướng dẫn nhé!',
          mediaIds: [manualMediaAsset.asset.id],
        }),
      });
      assert.equal(manualReplyRes.status, 200);
      const manualReplyJson = (await manualReplyRes.json()) as {
        message: { metadata?: { mediaIds?: number[] } };
      };
      assert.deepEqual(manualReplyJson.message.metadata?.mediaIds, [manualMediaAsset.asset.id]);

      // Auto-heal existing image-less message placeholder when snapshot re-sync arrives with imageDataUrl
      const healSeedRes = await fetch(`${baseUrl}/api/bridge/incoming`, {
        method: 'POST',
        headers: bridgeHeaders,
        body: JSON.stringify({
          platform: 'messenger',
          threadId: 'heal_img_thread_1',
          displayName: 'Anh Hải AutoHeal',
          syncMode: 'thread_snapshot',
          isNearBottom: true,
          messages: [
            {
              externalMessageId: 'ext_img_messenger_heal_1',
              role: 'parent',
              text: '[Phụ huynh gửi hình ảnh]',
            },
          ],
        }),
      });
      assert.equal(healSeedRes.status, 200);
      const healSeedJson = (await healSeedRes.json()) as { conversationId: number };

      const healFixRes = await fetch(`${baseUrl}/api/bridge/incoming`, {
        method: 'POST',
        headers: bridgeHeaders,
        body: JSON.stringify({
          platform: 'messenger',
          threadId: 'heal_img_thread_1',
          displayName: 'Anh Hải AutoHeal',
          syncMode: 'thread_snapshot',
          isNearBottom: true,
          messages: [
            {
              externalMessageId: 'ext_img_messenger_heal_1',
              role: 'parent',
              text: '[Phụ huynh gửi hình ảnh]',
              imageDataUrl: tinyPngDataUrl,
            },
          ],
        }),
      });
      assert.equal(healFixRes.status, 200);

      const healedConv = (await (
        await fetch(`${baseUrl}/api/conversations/${healSeedJson.conversationId}`, {
          headers: { Cookie: sessionCookie },
        })
      ).json()) as {
        messages: Array<{ metadata?: { images?: Array<{ url: string }> } }>;
      };
      const healedUrl = healedConv.messages[0]?.metadata?.images?.[0]?.url;
      assert.ok(healedUrl?.startsWith('/api/messages/'), 'Image auto-heal must attach image URL to existing placeholder message');
      const servedHealed = await fetch(`${baseUrl}${healedUrl}`, { headers: { Cookie: sessionCookie } });
      assert.equal(servedHealed.status, 200);
      assert.equal(servedHealed.headers.get('content-type'), 'image/png');

      (config as { bridgeApiKey: string }).bridgeApiKey = prevBridgeKey;
    } finally {
      server.close();
    }

    console.log('ALL SMOKE TESTS PASSED SUCCESSFULLY');
  } finally {
    clearAllDebounceTimers();
    await closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('SMOKE TEST FAILED:', err);
  process.exit(1);
});
