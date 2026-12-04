export type CampaignStatus = 'draft' | 'sending' | 'paused' | 'completed' | 'completed_with_errors' | 'cancelled';
export type RecipientStatus = 'pending' | 'sending' | 'submitted' | 'failed' | 'retry_scheduled' | 'cancelled' | 'excluded';

export interface Counts {
  total: number;
  pending: number;
  sending: number;
  submitted: number;
  failed: number;
  retry_scheduled: number;
  cancelled: number;
  unknown: number;
}

export interface GmailAccount {
  id: number;
  email: string;
  status: 'connected' | 'needs_reconnect';
  connected: boolean;
  isDefault: boolean;
  connectedAt: number;
  lastVerifiedAt: number | null;
  lastError: string | null;
}

export interface GmailStatus {
  configured: boolean;
  connected: boolean;
  status: 'connected' | 'needs_reconnect' | 'not_connected';
  email: string | null;
  connectedAt: number | null;
  lastVerifiedAt: number | null;
  lastError: string | null;
  scopes: string[];
  redirectUri: string;
  accounts: GmailAccount[];
  connectedCount: number;
}

export interface CampaignSummary {
  id: number;
  senderAccountId: number | null;
  sender: { id: number; email: string; connected: boolean; isDefault: boolean } | null;
  name: string;
  subject: string;
  ccEmails: string[];
  status: CampaignStatus;
  senderEmail: string | null;
  sourceFileName: string | null;
  pauseReason: string | null;
  clonedFrom: number | null;
  createdAt: number;
  updatedAt: number;
  startedAt: number | null;
  completedAt: number | null;
  counts: Counts;
  attachmentNames: string[];
}

export interface Attachment {
  id: number;
  kind: 'common' | 'mapped';
  name: string;
  size: number;
  mime: string;
  purged: boolean;
  createdAt: number;
}

export interface ImportIssue {
  rowNumber: number;
  name: string;
  email: string;
  reason: string;
}

export interface CampaignDetail extends CampaignSummary {
  bodyHtml: string;
  columnMap: ColumnMap | null;
  importIssues: ImportIssue[] | null;
  attachments: Attachment[];
  recipientCount: number;
  fieldNames: string[];
}

export interface ColumnMap {
  sheet: string;
  nameColumn: string | null;
  emailColumn: string;
  attachmentColumn: string | null;
}

export interface Recipient {
  id: number;
  rowNumber: number | null;
  name: string;
  email: string;
  fields: Record<string, string>;
  attachmentRef: string | null;
  selected: boolean;
  status: RecipientStatus;
  attempts: number;
  nextAttemptAt: number | null;
  gmailMessageId: string | null;
  error: string | null;
  outcomeUnknown: boolean;
  sentAt: number | null;
}

export interface RecipientPage {
  total: number;
  selectedTotal: number;
  items: Recipient[];
}

export interface PreviewIssue {
  level: 'error' | 'warning';
  code: string;
  message: string;
  recipientIds?: number[];
}

export interface CampaignPreview {
  campaign: CampaignDetail;
  sender: { id: number; email: string; name: string; status: string } | null;
  selectedCount: number;
  variablesUsed: string[];
  attachments: Attachment[];
  commonAttachmentBytes: number;
  maxAttachmentBytesPerEmail: number;
  attachmentLimitBytes: number;
  estimatedDurationSec: number;
  quota: { usedLast24h: number; dailyLimit: number; remaining: number };
  issues: PreviewIssue[];
  canSend: boolean;
}

export interface RecipientPreview {
  recipient: { id: number; name: string; email: string; status: RecipientStatus };
  from: string | null;
  to: string;
  subject: string;
  html: string;
  text: string;
  attachments: Attachment[];
  missingAttachments: string[];
}

export interface Progress {
  id: number;
  name: string;
  subject: string;
  ccEmails: string[];
  status: CampaignStatus;
  pauseReason: string | null;
  senderEmail: string | null;
  startedAt: number | null;
  completedAt: number | null;
  counts: Counts;
  percent: number;
  currentRecipient: { id: number; email: string } | null;
  nextRetryAt: number | null;
  quota: { usedLast24h: number; dailyLimit: number };
}

export interface Dashboard {
  totalCampaigns: number;
  totalEmailsSent: number;
  successfulSubmissions: number;
  failedEmails: number;
  pendingEmails: number;
  quota: { usedLast24h: number; dailyLimit: number };
  accountQuotas: { accountId: number; email: string; usedLast24h: number; dailyLimit: number; remaining: number }[];
  gmail: GmailStatus;
  recentCampaigns: CampaignSummary[];
  activeCampaigns: CampaignSummary[];
}

export interface Settings {
  senderName: string;
  sendIntervalMs: number;
  dailyLimit: number;
  attachmentRetentionDays: number;
}

export interface ReportRow {
  serial: number;
  name: string;
  email: string;
  subject: string;
  status: string;
  statusCode: RecipientStatus;
  gmailMessageId: string;
  error: string;
  sentAt: number | null;
  attachments: string;
}
