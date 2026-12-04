export type CampaignStatus = 'draft' | 'sending' | 'paused' | 'completed' | 'completed_with_errors' | 'cancelled';

export type RecipientStatus = 'pending' | 'sending' | 'submitted' | 'failed' | 'retry_scheduled' | 'cancelled' | 'excluded';

export interface CampaignRow {
  id: number;
  name: string;
  subject: string;
  cc_emails_json: string;
  body_html: string;
  status: CampaignStatus;
  sender_email: string | null;
  sender_account_id: number | null;
  source_file_name: string | null;
  column_map_json: string | null;
  import_issues_json: string | null;
  pause_reason: string | null;
  cloned_from: number | null;
  created_at: number;
  updated_at: number;
  started_at: number | null;
  completed_at: number | null;
}

export interface RecipientRow {
  id: number;
  campaign_id: number;
  row_number: number | null;
  name: string;
  email: string;
  email_normalized: string;
  fields_json: string;
  attachment_ref: string | null;
  selected: number;
  status: RecipientStatus;
  attempts: number;
  next_attempt_at: number | null;
  idempotency_key: string;
  gmail_message_id: string | null;
  gmail_thread_id: string | null;
  error: string | null;
  outcome_unknown: number;
  sent_at: number | null;
  updated_at: number;
}

export interface AttachmentRow {
  id: number;
  campaign_id: number;
  kind: 'common' | 'mapped';
  original_name: string;
  stored_name: string;
  size: number;
  mime: string;
  sha256: string;
  file_purged: number;
  created_at: number;
}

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
