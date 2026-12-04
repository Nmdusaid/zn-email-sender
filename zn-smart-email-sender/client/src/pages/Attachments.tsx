import { ArrowLeft, ArrowRight, Download, ExternalLink, FileText, FolderInput, Paperclip, RefreshCw, Trash2, TriangleAlert, Upload } from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { CampaignShell } from '../components/CampaignShell';
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, cx, EmptyState, IconButton, ProgressBar } from '../components/ui';
import { api } from '../lib/api';
import { formatBytes, plural } from '../lib/format';
import { navigate } from '../lib/router';
import { useToast } from '../lib/toast';
import type { Attachment, CampaignDetail, CampaignPreview } from '../lib/types';

export function AttachmentsPage({ id }: { id: number }) {
  return (
    <CampaignShell id={id} step="attachments">
      {(c, reload) => <AttachmentsBody campaign={c} reload={reload} />}
    </CampaignShell>
  );
}

const fileUrl = (cid: number, a: Attachment, download = false) => `/api/campaigns/${cid}/attachments/${a.id}/file${download ? '?download=1' : ''}`;

function PdfDrop({ onFiles, busy, label, compact }: { onFiles: (f: File[]) => void; busy: boolean; label: string; compact?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    onFiles(Array.from(e.dataTransfer.files));
  };
  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={drop}
      className={cx('flex flex-col items-center justify-center rounded-2xl border-2 border-dashed text-center transition-colors', compact ? 'px-4 py-6' : 'px-6 py-10', over ? 'border-neutral-900 bg-neutral-50 dark:border-white dark:bg-neutral-800/40' : 'border-neutral-300 dark:border-neutral-700')}
    >
      <p className="text-sm font-medium">{label}</p>
      <p className="mt-1 text-xs text-neutral-500">PDF only · drag files here or</p>
      <Button className="mt-3" size="sm" variant="outline" icon={Upload} loading={busy} onClick={() => input.current?.click()}>Choose PDFs</Button>
      <input ref={input} type="file" accept="application/pdf,.pdf" multiple className="hidden" onChange={(e) => { onFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
    </div>
  );
}

function AttachmentRow({ campaignId, a, locked, onReplace, onRemove }: { campaignId: number; a: Attachment; locked: boolean; onReplace: (a: Attachment, f: File) => void; onRemove: (a: Attachment) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <li className="flex flex-wrap items-center gap-3 py-3">
      <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-red-50 text-red-600 dark:bg-red-950/40 dark:text-red-400"><FileText className="size-5" /></div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{a.name}</p>
        <p className="text-xs text-neutral-500">{formatBytes(a.size)}{a.purged && ' · file removed by retention cleanup'}</p>
      </div>
      <div className="flex items-center gap-0.5">
        {!a.purged && <IconButton icon={ExternalLink} label="Preview PDF" onClick={() => window.open(fileUrl(campaignId, a), '_blank', 'noopener')} />}
        {!a.purged && <a href={fileUrl(campaignId, a, true)} className="inline-flex size-8 items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 dark:hover:bg-neutral-800 dark:hover:text-white" title="Download" aria-label="Download"><Download className="size-4" /></a>}
        {!locked && (
          <>
            <IconButton icon={RefreshCw} label="Replace with another PDF" onClick={() => input.current?.click()} />
            <IconButton icon={Trash2} label="Remove attachment" onClick={() => onRemove(a)} className="hover:text-red-600" />
            <input ref={input} type="file" accept="application/pdf,.pdf" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) onReplace(a, f); e.target.value = ''; }} />
          </>
        )}
      </div>
    </li>
  );
}

function AttachmentsBody({ campaign, reload }: { campaign: CampaignDetail; reload: () => Promise<CampaignDetail | null> }) {
  const toast = useToast();
  const locked = campaign.status !== 'draft';
  const [busy, setBusy] = useState<'' | 'common' | 'mapped'>('');
  const [removing, setRemoving] = useState<Attachment | null>(null);
  const [preview, setPreview] = useState<CampaignPreview | null>(null);

  const common = campaign.attachments.filter((a) => a.kind === 'common');
  const mapped = campaign.attachments.filter((a) => a.kind === 'mapped');
  const commonBytes = common.reduce((s, a) => s + a.size, 0);
  const hasMapColumn = Boolean(campaign.columnMap?.attachmentColumn);

  useEffect(() => {
    api.get<CampaignPreview>(`/api/campaigns/${campaign.id}/preview`).then(setPreview).catch(() => {});
  }, [campaign.id, campaign.attachments.length, campaign.updatedAt]);
  const limit = preview?.attachmentLimitBytes ?? 18 * 1024 * 1024;
  const mappedIssue = preview?.issues.find((i) => i.code === 'mapped_missing');

  const upload = async (kind: 'common' | 'mapped', files: File[]) => {
    if (!files.length) return;
    const bad = files.filter((f) => !/\.pdf$/i.test(f.name));
    if (bad.length) {
      toast('error', 'Only PDF files can be attached', bad.map((f) => f.name).join(', '));
      return;
    }
    setBusy(kind);
    try {
      const fd = new FormData();
      fd.append('kind', kind);
      for (const f of files) fd.append('files', f, f.name);
      await api.upload(`/api/campaigns/${campaign.id}/attachments`, fd);
      toast('success', `${plural(files.length, 'file')} attached`);
      await reload();
    } catch (e) {
      toast('error', 'Upload failed', (e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const replace = async (a: Attachment, f: File) => {
    setBusy(a.kind);
    try {
      const fd = new FormData();
      fd.append('files', f, f.name);
      await api.upload(`/api/campaigns/${campaign.id}/attachments/${a.id}/replace`, fd);
      toast('success', 'Attachment replaced', `${a.name} → ${f.name}`);
      await reload();
    } catch (e) {
      toast('error', 'Could not replace the file', (e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const remove = async () => {
    if (!removing) return;
    try {
      await api.del(`/api/campaigns/${campaign.id}/attachments/${removing.id}`);
      toast('success', 'Attachment removed', removing.name);
      setRemoving(null);
      await reload();
    } catch (e) {
      toast('error', 'Could not remove the file', (e as Error).message);
    }
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader
          icon={Paperclip}
          title="Attach to every email"
          description="Optional. The same PDFs go to every selected recipient. Leave this empty to send without attachments."
          action={common.length > 0 && <Badge>{plural(common.length, 'file')} · {formatBytes(commonBytes)}</Badge>}
        />
        {common.length === 0 ? (
          locked ? <EmptyState icon={Paperclip} title="No attachments" description="This campaign was sent without common attachments." /> : <PdfDrop label="Add PDFs for all recipients" busy={busy === 'common'} onFiles={(f) => upload('common', f)} />
        ) : (
          <>
            <ul className="divide-y divide-neutral-100 dark:divide-neutral-800">
              {common.map((a) => <AttachmentRow key={a.id} campaignId={campaign.id} a={a} locked={locked} onReplace={replace} onRemove={setRemoving} />)}
            </ul>
            <div className="mt-4">
              <div className="mb-1.5 flex justify-between text-xs text-neutral-500">
                <span>Total attachment size per email</span>
                <span className="tabular-nums">{formatBytes(commonBytes)} of {formatBytes(limit)}</span>
              </div>
              <ProgressBar value={(commonBytes / limit) * 100} />
            </div>
            {!locked && <div className="mt-4"><PdfDrop compact label="Add more PDFs" busy={busy === 'common'} onFiles={(f) => upload('common', f)} /></div>}
          </>
        )}
      </Card>

      <Card>
        <CardHeader
          icon={FolderInput}
          title="Per-recipient PDFs (advanced, optional)"
          description={hasMapColumn
            ? <>Your Excel column <b>{campaign.columnMap?.attachmentColumn}</b> names a PDF for each recipient. Upload those files here; each recipient only gets the file(s) named in their row.</>
            : <>To send a different PDF to each recipient, add a column to your Excel file with the PDF file name for each row, then choose it as the “Per-recipient PDF column” on the Recipients step.</>}
          action={mapped.length > 0 && <Badge tone="blue">{plural(mapped.length, 'file')}</Badge>}
        />
        {hasMapColumn ? (
          <>
            {mappedIssue && <div className="mb-4"><Alert tone="warning" icon={TriangleAlert}>{mappedIssue.message}</Alert></div>}
            {mapped.length > 0 && (
              <ul className="mb-4 divide-y divide-neutral-100 dark:divide-neutral-800">
                {mapped.map((a) => <AttachmentRow key={a.id} campaignId={campaign.id} a={a} locked={locked} onReplace={replace} onRemove={setRemoving} />)}
              </ul>
            )}
            {!locked && <PdfDrop compact label="Upload per-recipient PDFs (you can select many at once)" busy={busy === 'mapped'} onFiles={(f) => upload('mapped', f)} />}
          </>
        ) : (
          <p className="text-sm text-neutral-500">Not in use for this campaign.</p>
        )}
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button variant="outline" icon={ArrowLeft} onClick={() => navigate(`/campaigns/${campaign.id}/compose`)}>Email composer</Button>
        <Button icon={ArrowRight} size="lg" onClick={() => navigate(`/campaigns/${campaign.id}/preview`)}>Preview & send</Button>
      </div>

      <ConfirmDialog
        open={Boolean(removing)}
        onClose={() => setRemoving(null)}
        onConfirm={remove}
        danger
        title="Remove attachment?"
        confirmLabel="Remove"
        message={<><b>{removing?.name}</b> will no longer be attached to this campaign's emails.</>}
      />
    </div>
  );
}
