import {
  ArrowLeft, CircleAlert, CircleCheck, Clock3, FileText, Mail, PenLine, Search, Send, ShieldCheck, Trash2, TriangleAlert, Users, X,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { CampaignShell } from '../components/CampaignShell';
import { EmailPreview } from '../components/EmailPreview';
import { Alert, Badge, Button, Card, CardHeader, Checkbox, IconButton, Input, LoadingBlock, Modal, Pagination, Table, Td, Th } from '../components/ui';
import { api, qs } from '../lib/api';
import { formatBytes, formatDuration, plural } from '../lib/format';
import { navigate } from '../lib/router';
import { useGmail } from '../lib/session';
import { useToast } from '../lib/toast';
import type { CampaignDetail, CampaignPreview, RecipientPage } from '../lib/types';

export function PreviewSendPage({ id }: { id: number }) {
  return (
    <CampaignShell id={id} step="preview">
      {(c, reload) => <PreviewBody campaign={c} reload={reload} />}
    </CampaignShell>
  );
}

function PreviewBody({ campaign, reload }: { campaign: CampaignDetail; reload: () => Promise<CampaignDetail | null> }) {
  const toast = useToast();
  const { refresh: refreshGmail } = useGmail();
  const [preview, setPreview] = useState<CampaignPreview | null>(null);
  const [list, setList] = useState<RecipientPage | null>(null);
  const [offset, setOffset] = useState(0);
  const [search, setSearch] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [ack, setAck] = useState(false);
  const [sending, setSending] = useState(false);
  const [previewKey, setPreviewKey] = useState(0);
  const locked = campaign.status !== 'draft';

  const load = useCallback(async () => {
    try {
      const [p, l] = await Promise.all([
        api.get<CampaignPreview>(`/api/campaigns/${campaign.id}/preview`),
        api.get<RecipientPage>(`/api/campaigns/${campaign.id}/recipients${qs({ selectedOnly: 1, limit: 50, offset, search: search.trim() })}`),
      ]);
      setPreview(p);
      setList(l);
    } catch (e) {
      toast('error', 'Could not load the preview', (e as Error).message);
    }
  }, [campaign.id, offset, search, toast]);
  useEffect(() => {
    const t = setTimeout(() => void load(), search ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, search]);

  const deselect = async (rid: number) => {
    try {
      await api.post(`/api/campaigns/${campaign.id}/recipients/selection`, { ids: [rid], selected: false });
      await load();
      setPreviewKey((k) => k + 1);
    } catch (e) {
      toast('error', 'Could not remove recipient', (e as Error).message);
    }
  };

  const removeAttachment = async (aid: number) => {
    try {
      await api.del(`/api/campaigns/${campaign.id}/attachments/${aid}`);
      await Promise.all([load(), reload()]);
      setPreviewKey((k) => k + 1);
    } catch (e) {
      toast('error', 'Could not remove attachment', (e as Error).message);
    }
  };

  const send = async () => {
    if (!preview) return;
    setSending(true);
    try {
      await api.post(`/api/campaigns/${campaign.id}/send`, { confirm: true, expectedCount: preview.selectedCount });
      toast('success', 'Sending started', `${plural(preview.selectedCount, 'individual email')} queued.`);
      await reload();
      navigate(`/campaigns/${campaign.id}/progress`);
    } catch (e) {
      toast('error', 'Sending did not start', (e as Error).message);
      await load();
      void refreshGmail();
    } finally {
      setSending(false);
      setConfirmOpen(false);
    }
  };

  if (!preview || !list) return <LoadingBlock label="Checking your campaign…" />;
  const errors = preview.issues.filter((i) => i.level === 'error');
  const warnings = preview.issues.filter((i) => i.level === 'warning');
  const confirmWord = 'SEND';

  return (
    <div className="space-y-6">
      {!locked && (
        errors.length > 0 ? (
          <Alert tone="error" icon={CircleAlert} title="Fix these before sending">
            <ul className="mt-1 list-disc space-y-0.5 pl-4">{errors.map((i) => <li key={i.code}>{i.message}</li>)}</ul>
          </Alert>
        ) : (
          <Alert tone="success" icon={CircleCheck} title="Ready to send">All checks passed. Review the details and the email preview, then confirm.</Alert>
        )
      )}
      {warnings.map((w) => <Alert key={w.code} tone="warning" icon={TriangleAlert}>{w.message}</Alert>)}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
        <Card className="lg:col-span-2">
          <CardHeader title="Campaign summary" icon={ShieldCheck} />
          <dl className="space-y-4 text-sm">
            <div>
              <dt className="flex items-center justify-between gap-2 text-neutral-500">From (connected Gmail){!locked && <button className="text-xs underline-offset-2 hover:underline" onClick={() => navigate(`/campaigns/${campaign.id}/compose`)}>Change sender</button>}</dt>
              <dd className="mt-0.5 flex items-center gap-2 font-medium"><Mail className="size-4 text-neutral-400" />{preview.sender ? `${preview.sender.name} <${preview.sender.email}>` : <span className="text-red-600">Not connected</span>}</dd>
            </div>
            <div>
              <dt className="text-neutral-500">Subject</dt>
              <dd className="mt-0.5 font-medium break-words">{campaign.subject || <span className="text-red-600">Empty</span>}</dd>
            </div>
            <div>
              <dt className="text-neutral-500">CC members</dt>
              <dd className="mt-0.5 font-medium break-words">{(campaign.ccEmails ?? []).length ? campaign.ccEmails.join(', ') : 'None'}</dd>
            </div>
            <div>
              <dt className="text-neutral-500">Recipients</dt>
              <dd className="mt-0.5 flex items-center gap-2 font-medium"><Users className="size-4 text-neutral-400" />{plural(preview.selectedCount, 'individual email')}</dd>
            </div>
            <div>
              <dt className="text-neutral-500">Attachments</dt>
              <dd className="mt-1.5 space-y-1.5">
                {preview.attachments.length === 0 && <span className="text-neutral-500">None</span>}
                {preview.attachments.map((a) => (
                  <div key={a.id} className="flex items-center gap-2">
                    <FileText className="size-4 shrink-0 text-red-500" />
                    <span className="min-w-0 flex-1 truncate">{a.name}</span>
                    {a.kind === 'mapped' && <Badge tone="blue">per-recipient</Badge>}
                    <span className="text-xs text-neutral-500 tabular-nums">{formatBytes(a.size)}</span>
                    {!locked && <IconButton icon={X} label={`Remove ${a.name}`} onClick={() => removeAttachment(a.id)} />}
                  </div>
                ))}
              </dd>
            </div>
            <div className="grid grid-cols-2 gap-3 border-t border-neutral-200 pt-4 dark:border-neutral-800">
              <div><dt className="text-neutral-500">Total size / email</dt><dd className="mt-0.5 font-medium tabular-nums">{formatBytes(preview.maxAttachmentBytesPerEmail || preview.commonAttachmentBytes)}</dd></div>
              <div><dt className="text-neutral-500">Estimated time</dt><dd className="mt-0.5 flex items-center gap-1.5 font-medium"><Clock3 className="size-3.5" />~{formatDuration(preview.estimatedDurationSec)}</dd></div>
              <div><dt className="text-neutral-500">Used today</dt><dd className="mt-0.5 font-medium tabular-nums">{preview.quota.usedLast24h} / {preview.quota.dailyLimit}</dd></div>
              <div><dt className="text-neutral-500">Variables</dt><dd className="mt-0.5 font-medium">{preview.variablesUsed.length ? preview.variablesUsed.map((v) => `{{${v}}}`).join(', ') : 'None'}</dd></div>
            </div>
          </dl>
          {!locked && (
            <div className="mt-6 grid grid-cols-2 gap-2">
              <Button variant="outline" icon={PenLine} onClick={() => navigate(`/campaigns/${campaign.id}/compose`)}>Edit campaign</Button>
              <Button variant="outline" icon={ArrowLeft} onClick={() => navigate(`/campaigns/${campaign.id}/recipients`)}>Back to recipients</Button>
            </div>
          )}
        </Card>

        <Card className="lg:col-span-3">
          <CardHeader title="What each recipient receives" description="Step through recipients to check variables and per-recipient attachments." />
          <EmailPreview key={previewKey} campaignId={campaign.id} />
        </Card>
      </div>

      <Card>
        <CardHeader
          title="Recipient list"
          description="Removing someone here deselects them; they stay in the imported list but will not be emailed."
          action={
            <div className="relative w-64">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-neutral-400" />
              <Input className="h-9 pl-9" placeholder="Search" value={search} onChange={(e) => { setSearch(e.target.value); setOffset(0); }} aria-label="Search recipients" />
            </div>
          }
        />
        <Table>
          <thead><tr><Th>#</Th><Th>Name</Th><Th>Email</Th><Th className="w-10" /></tr></thead>
          <tbody>
            {list.items.map((r, i) => (
              <tr key={r.id}>
                <Td className="text-neutral-500 tabular-nums">{offset + i + 1}</Td>
                <Td className="max-w-[260px] truncate">{r.name || '—'}</Td>
                <Td className="font-mono text-[13px]">{r.email}</Td>
                <Td>{!locked && <IconButton icon={Trash2} label={`Remove ${r.email}`} onClick={() => deselect(r.id)} />}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
        <Pagination total={list.total} limit={50} offset={offset} onChange={setOffset} />
      </Card>

      {!locked && (
        <div className="sticky bottom-4 z-10 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-neutral-200 bg-white/95 p-4 shadow-lg backdrop-blur dark:border-neutral-800 dark:bg-neutral-900/95">
          <p className="text-sm">Nothing is sent until you confirm. <span className="text-neutral-500">Each recipient gets one separate email.</span></p>
          <Button size="lg" icon={Send} disabled={!preview.canSend} onClick={() => { setTyped(''); setAck(false); setConfirmOpen(true); }}>Confirm and send</Button>
        </div>
      )}

      <Modal
        open={confirmOpen}
        onClose={() => !sending && setConfirmOpen(false)}
        title="Confirm sending"
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirmOpen(false)} disabled={sending}>Cancel</Button>
            <Button icon={Send} loading={sending} disabled={typed.trim().toUpperCase() !== confirmWord || !ack} onClick={send}>Send {preview.selectedCount.toLocaleString()} emails</Button>
          </>
        }
      >
        <div className="space-y-4 text-sm">
          <p>
            You are about to send <b>{plural(preview.selectedCount, 'separate email')}</b> from <b>{preview.sender?.email}</b> (this sender is locked for the campaign once sending starts) with {(campaign.ccEmails ?? []).length ? `${campaign.ccEmails.length} CC member(s)` : 'no CC'} and the subject
            <b> “{campaign.subject}”</b>{preview.attachments.length ? <> and {plural(preview.attachments.length, 'attachment')}</> : ' and no attachments'}.
          </p>
          <label className="flex items-start gap-2.5">
            <Checkbox checked={ack} onChange={setAck} label="I have reviewed the preview" />
            <span>I have reviewed the content, the recipient list and the attachments.</span>
          </label>
          <div>
            <p className="mb-1.5">Type <b>{confirmWord}</b> to confirm:</p>
            <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus aria-label="Type SEND to confirm" onKeyDown={(e) => e.key === 'Enter' && typed.trim().toUpperCase() === confirmWord && ack && void send()} />
          </div>
          <p className="text-xs text-neutral-500">You can pause, resume or cancel pending emails at any time from the progress page.</p>
        </div>
      </Modal>
    </div>
  );
}
