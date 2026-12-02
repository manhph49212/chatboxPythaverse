import { broadcastEvent } from './realtime.js';
import type { ConversationClaim, PublicUser } from '../types.js';

const CLAIM_TTL_MS = 60_000;

interface InternalClaim extends ConversationClaim {
  expiresAtMs: number;
}

const activeClaims = new Map<number, InternalClaim>();

function pruneExpired(now = Date.now()): void {
  for (const [convId, claim] of activeClaims.entries()) {
    if (claim.expiresAtMs <= now) {
      activeClaims.delete(convId);
    }
  }
}

export function getConversationClaim(conversationId: number): ConversationClaim | null {
  pruneExpired();
  const c = activeClaims.get(conversationId);
  if (!c) return null;
  return { userId: c.userId, displayName: c.displayName, claimedAt: c.claimedAt };
}

export function claimConversation(conversationId: number, user: Pick<PublicUser, 'id' | 'displayName'>): ConversationClaim {
  pruneExpired();
  const now = Date.now();
  const claim: InternalClaim = {
    userId: user.id,
    displayName: user.displayName,
    claimedAt: new Date(now).toISOString(),
    expiresAtMs: now + CLAIM_TTL_MS,
  };
  activeClaims.set(conversationId, claim);
  const pub: ConversationClaim = {
    userId: claim.userId,
    displayName: claim.displayName,
    claimedAt: claim.claimedAt,
  };
  broadcastEvent('presence_updated', { conversationId, claimedBy: pub });
  return pub;
}

export function releaseConversation(conversationId: number, userId?: number): void {
  const existing = activeClaims.get(conversationId);
  if (!existing) return;
  if (userId !== undefined && existing.userId !== userId) {
    return;
  }
  activeClaims.delete(conversationId);
  broadcastEvent('presence_updated', { conversationId, claimedBy: null });
}

export function clearAllClaims(): void {
  activeClaims.clear();
}
