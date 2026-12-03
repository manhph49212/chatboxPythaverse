export type ChannelType = 'messenger' | 'whatsapp' | 'telegram' | 'extension' | 'simulator';

export type PlatformType = 'messenger' | 'whatsapp' | 'telegram' | 'zalo';

export type DraftStatus =
  | 'pending'
  | 'approved'
  | 'edited_and_sent'
  | 'rejected'
  | 'outdated'
  | 'cancelled_by_native_reply';

export type MessageDirection = 'inbound' | 'outbound';

export type SenderType = 'parent' | 'bot_approved' | 'human_manual' | 'human_native';

export type ConfidenceLevel = 'high' | 'medium' | 'low';

export type BridgeOutboxStatus = 'queued' | 'filled' | 'sent' | 'failed';

export interface Citation {
  source: string;
  excerpt: string;
}

export interface ParentProfile {
  parentName?: string | null;
  age?: string | null;
  hometown?: string | null;
  childAge?: string | null;
  phone?: string | null;
  email?: string | null;
  profileUrl?: string | null;
  notes?: string | null;
}

export interface IncomingImagePayload {
  mimeType: string;
  dataBase64: string;
  caption?: string | null;
}

export interface MediaAssetRecord {
  id: number;
  name: string;
  category: string;
  tags: string;
  description: string;
  mimeType: string;
  sizeBytes: number;
  createdBy: string | null;
  createdAt: string;
  url: string;
}

export interface MediaAssetWithData extends MediaAssetRecord {
  dataBase64: string;
}

export interface NormalizedIncomingMessage {
  channel: ChannelType;
  externalUserId: string;
  displayName: string;
  text: string;
  externalMessageId: string;
  timestampMs: number;
  isEcho?: boolean;
  echoMetadata?: string;
  simulatedChannel?: PlatformType;
  threadUrl?: string | null;
  parentProfile?: ParentProfile | null;
  images?: IncomingImagePayload[];
  rawPayload?: unknown;
}

export type UserRole = 'admin' | 'reviewer';

export interface UserRecord {
  id: number;
  username: string;
  displayName: string;
  role: UserRole;
  passwordHash: string;
  active: boolean;
  createdAt: string;
}

export interface PublicUser {
  id: number;
  username: string;
  displayName: string;
  role: UserRole;
  active: boolean;
  createdAt: string;
}

export interface ConversationClaim {
  userId: number;
  displayName: string;
  claimedAt: string;
}

export interface ConversationRecord {
  id: number;
  channel: ChannelType;
  externalUserId: string;
  displayName: string;
  simulatedChannel: PlatformType | null;
  threadUrl: string | null;
  parentProfile?: ParentProfile | null;
  lastInboundAt: string | null;
  lastMessagePreview: string | null;
  unreadCount: number;
  createdAt: string;
  updatedAt: string;
  pendingDraftCount?: number;
  claimedBy?: ConversationClaim | null;
}

export interface BridgeOutboxItem {
  id: number;
  conversationId: number;
  draftId: number | null;
  platform: PlatformType;
  externalUserId: string;
  displayName: string;
  threadUrl: string | null;
  text: string;
  mediaIds?: number[];
  status: BridgeOutboxStatus;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  deliveredAt: string | null;
}

export interface MessageRecord {
  id: number;
  conversationId: number;
  direction: MessageDirection;
  senderType: SenderType;
  text: string;
  externalMessageId: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export interface DraftRecord {
  id: number;
  conversationId: number;
  triggerMessageId: number | null;
  draftText: string;
  finalText: string | null;
  citations: Citation[];
  suggestedMediaIds?: number[];
  confidence: ConfidenceLevel;
  needsHumanAttention: boolean;
  attentionReason: string | null;
  detectedLanguage: 'vi' | 'en';
  aiEngine: 'gemini' | 'local-fallback';
  status: DraftStatus;
  reviewerName: string | null;
  reviewerNote: string | null;
  createdAt: string;
  updatedAt: string;
  sentAt: string | null;
}

export interface ApprovedFaqRecord {
  id: number;
  question: string;
  answer: string;
  sourceDraftId: number | null;
  createdBy: string | null;
  createdAt: string;
}

export interface KnowledgeDocumentRecord {
  id: number;
  title: string;
  category: string;
  sourceFilename: string | null;
  content: string;
  charCount: number;
  priority: number;
  isActive: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AiDraftResult {
  draftReply: string;
  citations: Citation[];
  suggestedMediaIds?: number[];
  confidence: ConfidenceLevel;
  needsHumanAttention: boolean;
  attentionReason: string | null;
  detectedLanguage: 'vi' | 'en';
  aiEngine: 'gemini' | 'local-fallback';
}
