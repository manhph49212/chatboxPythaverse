import { repository } from '../db/repository.js';
import { broadcastEvent } from './realtime.js';
import type { ConversationClaim, PublicUser } from '../types.js';

const CLAIM_TTL_MS = 60_000;
const CLAIM_PREFIX = 'claim:';

function claimKey(conversationId: number): string {
  return `${CLAIM_PREFIX}${conversationId}`;
}

export async function getConversationClaim(conversationId: number): Promise<ConversationClaim | null> {
  try {
    const claim = await repository.getKv<ConversationClaim>(claimKey(conversationId));
    return claim ?? null;
  } catch {
    return null;
  }
}

export async function listActiveClaims(): Promise<Map<number, ConversationClaim>> {
  const map = new Map<number, ConversationClaim>();
  try {
    const rows = await repository.listKvByPrefix<ConversationClaim>(CLAIM_PREFIX);
    for (const row of rows) {
      const convId = Number.parseInt(row.key.slice(CLAIM_PREFIX.length), 10);
      if (Number.isFinite(convId) && convId > 0) {
        map.set(convId, row.value);
      }
    }
  } catch {
    // return empty map if KV unavailable
  }
  return map;
}

export async function claimConversation(
  conversationId: number,
  user: Pick<PublicUser, 'id' | 'displayName'>,
): Promise<ConversationClaim> {
  const claim: ConversationClaim = {
    userId: user.id,
    displayName: user.displayName,
    claimedAt: new Date().toISOString(),
  };
  await repository.setKv(claimKey(conversationId), claim, CLAIM_TTL_MS);
  broadcastEvent('presence_updated', { conversationId, claimedBy: claim });
  return claim;
}

export async function releaseConversation(conversationId: number, userId?: number): Promise<void> {
  const existing = await getConversationClaim(conversationId);
  if (!existing) return;
  if (userId !== undefined && existing.userId !== userId) {
    return;
  }
  await repository.deleteKv(claimKey(conversationId));
  broadcastEvent('presence_updated', { conversationId, claimedBy: null });
}

export async function clearAllClaims(): Promise<void> {
  const rows = await repository.listKvByPrefix<ConversationClaim>(CLAIM_PREFIX);
  for (const row of rows) {
    await repository.deleteKv(row.key);
  }
}
