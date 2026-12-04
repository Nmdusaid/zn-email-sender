import { Ban, CircleCheck, Clock3, Download, Info, LoaderCircle, Pause, Play, RotateCcw, Search, Send, CircleX } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CampaignShell } from '../components/CampaignShell';
import {
  Alert, Button, Card, CardHeader, CampaignStatusBadge, Checkbox, ConfirmDialog, IconButton, Input, LoadingBlock, Pagination, ProgressBar, RecipientStatusBadge, StatCard, Table, Tabs, Td, Th,
} from '../components/ui';
import { api, qs } from '../lib/api';
import { downloadCampaignReport } from '../lib/excel';
import { formatDateTime, plural } from '../lib/format';
import { navigate } from '../lib/router';
import { useToast } from '../lib/toast';
import type { CampaignDetail, Progress, RecipientPage, ReportRow } from '../lib/types';

export function ProgressPage({ id }: { id: number }) {
  return (
    <CampaignShell id={id} step="progress">
      {(c, reload) => <ProgressBody campaign={c} reload={reload} />}
    </CampaignShell>
  );
}

export async function exportReport(campaignId: number, toast: ReturnType<typeof useToast>) {
  try {
    const r = await api.get<{ campaign: { name: string }; rows: ReportRow[] }>(`/api/campaigns/${campaignId}/report`);
    downloadCampaignReport(r.campaign.name, r.rows);
  } catch (e) {
    toast('error', 'Could not create the report', (e as Error).message);
  }
}

type Filter = 'all' | 'active' | 'submitted' | 'failed' | 'retry_scheduled' | 'cancelled';

function ProgressBody({ campaign, reload }: { campaign: CampaignDetail; reload: () => Promise<CampaignDetail | null> }) {
  const toast = useToast();
  const [p, setP] = useState<Progress | null>(null);
  const [list, setList] = useState<RecipientPage | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [offset, setOffset] = useState(0);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [retryOpen, setRetryOpen] = useState(false);
  const [includeUnknown, setIncludeUnknown] = useState(false);
  const lastStatus = useRef(campaign.status);

  const load = useCallback(async () => {
    try {
      const [prog, page] = await Promise.all([
        api.get<Progress>(`/api/campaigns/${campaign.id}/progress`),
        api.get<RecipientPage>(`/api/campaigns/${campaign.id}/recipients${qs({ selectedOnly: 1, limit: 50, offset, status: filter === 'all' ? '' : filter, search: search.trim() })}`),
      ]);
      setP(prog);
      setList(page);
      if (prog.status !== lastStatus.current) {
        lastStatus.current = prog.status;
        void reload();
        if (prog.status === 'completed') toast('success', 'Campaign complete', `${plural(prog.counts.submitted, 'email')} submitted to Gmail.`);
        if (prog.status === 'completed_with_errors') toast('warning', 'Campaign finished with errors', `${plural(prog.counts.failed, 'email')} failed. You can retry them.`);
      }
    } catch (e) {
      toast('error', 'Could not refresh progress', (e as Error).message);
    }
  }, [campaign.id, offset, filter, search, reload, toast]);

  useEffect(() => {
    void load();
    const live = p?.status === 'sending' || p?.status === 'paused' || campaign.status === 'sending';
    const t = setInterval(() => void load(), live ? 1500 : 10_000);
    return () => clearInterval(t);
  }, [load, p?.status, campaign.status]);

  const act = async (action: 'pause' | 'resume' | 'cancel' | 'retry-failed', body?: object) => {
    setBusy(action);
    try {
      const r = await api.post<{ requeued?: number }>(`/api/campaigns/${campaign.id}/${action}`, body);
      if (action === 'retry-failed') toast(r.requeued ? 'success' : 'info', r.requeued ? `${plural(r.requeued, 'email')} queued again` : 'Nothing to retry');
      await load();
    } catch (e) {
      toast('error', 'Action failed', (e as Error).message);
    } finally {
      setBusy('');
      setConfirmCancel(false);
      setRetryOpen(false);
    }
  };

  const cancelOne = async (rid: number) => {
    try {
      await api.post(`/api/campaigns/${campaign.id}/recipients/${rid}/cancel`);
      await load();
    } catch (e) {
      toast('error', 'Could not cancel', (e as Error).message);
    }
  };

  if (campaign.status === 'draft') {
    return (
      <Alert tone="info" icon={Info} title="This campaign has not been sent yet" action={<Button size="sm" onClick={() => navigate(`/campaigns/${campaign.id}/preview`)}>Go to Preview & Send</Button>}>
        Progress appears here after you confirm sending.
      </Alert>
    );
  }
  if (!p || !list) return <LoadingBlock />;

  const c = p.counts;
  const pendingAll = c.pending + c.sending + c.retry_scheduled;
  const stateLine =
    p.status === 'sending'
      ? p.pauseReason ?? (p.currentRecipient ? `Submitting to ${p.currentRecipient.email}…` : c.retry_scheduled && !c.pending ? `Waiting to retry ${plural(c.retry_scheduled, 'email')}${p.nextRetryAt ? ` at ${formatDateTime(p.nextRetryAt)}` : ''}` : 'Sending…')
      : p.status === 'paused'
        ? p.pauseReason ?? 'Paused.'
        : p.status === 'cancelled'
          ? 'Cancelled. Emails already submitted were not affected.'
          : `Finished ${formatDateTime(p.completedAt)}.`;

  return (
    <div className="space-y-6">
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <CampaignStatusBadge status={p.status} />
              <span className="text-sm text-neutral-500">from {p.senderEmail}</span>
            </div>
            <p className="mt-2 flex items-center gap-2 text-sm">
              {p.status === 'sending' && <LoaderCircle className="size-4 animate-spin text-neutral-400" />}
              <span className={p.status === 'paused' ? 'text-amber-700 dark:text-amber-400' : ''}>{stateLine}</span>
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {p.status === 'sending' && <Button variant="outline" icon={Pause} loading={busy === 'pause'} onClick={() => act('pause')}>Pause</Button>}
            {p.status === 'paused' && <Button icon={Play} loading={busy === 'resume'} onClick={() => act('resume')}>Resume</Button>}
            {(p.status === 'sending' || p.status === 'paused') && <Button variant="outline" icon={Ban} onClick={() => setConfirmCancel(true)}>Cancel pending</Button>}
            {c.failed > 0 && p.status !== 'cancelled' && <Button variant="outline" icon={RotateCcw} onClick={() => setRetryOpen(true)}>Retry failed</Button>}
            <Button variant={['completed', 'completed_with_errors', 'cancelled'].includes(p.status) ? 'primary' : 'outline'} icon={Download} onClick={() => exportReport(campaign.id, toast)}>Download Excel report</Button>
          </div>
        </div>
        <div className="mt-6">
          <div className="mb-2 flex items-baseline justify-between">
            <span className="text-3xl font-semibold tabular-nums">{p.percent.toFixed(p.percent % 1 ? 1 : 0)}%</span>
            <span className="text-sm text-neutral-500 tabular-nums">{(c.submitted + c.failed + c.cancelled).toLocaleString()} of {c.total.toLocaleString()} processed</span>
          </div>
          <ProgressBar value={p.percent} active={p.status === 'sending'} className="h-3" />
        </div>
      </Card>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-5">
        <StatCard label="Total recipients" value={c.total.toLocaleString()} icon={Send} />
        <StatCard label="Successfully submitted" value={c.submitted.toLocaleString()} icon={CircleCheck} tone="good" />
        <StatCard label="Failed" value={c.failed.toLocaleString()} icon={CircleX} tone={c.failed ? 'bad' : 'neutral'} hint={c.unknown ? `${c.unknown} with unknown outcome` : undefined} />
        <StatCard label="Pending" value={pendingAll.toLocaleString()} icon={Clock3} tone={pendingAll ? 'warn' : 'neutral'} hint={c.retry_scheduled ? `${c.retry_scheduled} retry scheduled` : undefined} />
        <StatCard label="Cancelled" value={c.cancelled.toLocaleString()} icon={Ban} />
      </div>

      <div className="flex items-start gap-2 text-xs text-neutral-500 dark:text-neutral-400">
        <Info className="mt-0.5 size-3.5 shrink-0" />
        <p>“Submitted” means Gmail accepted the message and returned a message ID. It does not confirm delivery to the recipient's inbox; bounces arrive in your Gmail inbox as separate messages.</p>
      </div>

      <Card>
        <CardHeader
          title="Recipient status"
          action={
            <div className="relative w-64">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-neutral-400" />
              <Input className="h-9 pl-9" placeholder="Search" value={search} onChange={(e) => { setSearch(e.target.value); setOffset(0); }} aria-label="Search recipients" />
            </div>
          }
        />
        <div className="mb-4">
          <Tabs
            value={filter}
            onChange={(v) => { setFilter(v); setOffset(0); }}
            items={[
              { value: 'all', label: 'All', count: c.total },
              { value: 'active', label: 'Pending', count: pendingAll },
              { value: 'submitted', label: 'Submitted', count: c.submitted },
              { value: 'failed', label: 'Failed', count: c.failed },
              { value: 'retry_scheduled', label: 'Retry scheduled', count: c.retry_scheduled },
              { value: 'cancelled', label: 'Cancelled', count: c.cancelled },
            ]}
          />
        </div>
        <Table>
          <thead><tr><Th>Recipient</Th><Th>Status</Th><Th>Gmail message ID</Th><Th>Sent</Th><Th>Details</Th><Th className="w-10" /></tr></thead>
          <tbody>
            {list.items.map((r) => (
              <tr key={r.id}>
                <Td><div className="max-w-[240px] truncate font-medium">{r.name || r.email}</div>{r.name && <div className="max-w-[240px] truncate font-mono text-xs text-neutral-500">{r.email}</div>}</Td>
                <Td><RecipientStatusBadge status={r.status} unknown={r.outcomeUnknown} /></Td>
                <Td className="font-mono text-xs text-neutral-500">{r.gmailMessageId ?? '—'}</Td>
                <Td className="whitespace-nowrap text-neutral-500">{formatDateTime(r.sentAt)}</Td>
                <Td className="max-w-[320px] text-xs text-neutral-500">
                  {r.error ?? (r.attempts > 1 ? `${r.attempts} attempts` : '')}
                  {r.status === 'retry_scheduled' && r.nextAttemptAt ? ` · next try ${formatDateTime(r.nextAttemptAt)}` : ''}
                </Td>
                <Td>{['pending', 'retry_scheduled'].includes(r.status) && <IconButton icon={Ban} label="Cancel this email" onClick={() => cancelOne(r.id)} />}</Td>
              </tr>
            ))}
            {list.items.length === 0 && <tr><Td colSpan={6} className="py-10 text-center text-neutral-500">No recipients in this view.</Td></tr>}
          </tbody>
        </Table>
        <Pagination total={list.total} limit={50} offset={offset} onChange={setOffset} />
      </Card>

      <ConfirmDialog
        open={confirmCancel}
        onClose={() => setConfirmCancel(false)}
        onConfirm={() => act('cancel')}
        loading={busy === 'cancel'}
        danger
        title="Cancel all pending emails?"
        confirmLabel="Cancel pending emails"
        message={<>{plural(pendingAll, 'email')} that have not been sent yet will be cancelled. Emails already submitted to Gmail cannot be recalled.</>}
      />
      <ConfirmDialog
        open={retryOpen}
        onClose={() => setRetryOpen(false)}
        onConfirm={() => act('retry-failed', { includeUnknown })}
        loading={busy === 'retry-failed'}
        title="Retry failed emails?"
        confirmLabel="Retry"
        message={
          <div className="space-y-3">
            <p>{plural(c.failed - c.unknown, 'failed email')} will be queued again. Emails that were already submitted are never re-sent.</p>
            {c.unknown > 0 && (
              <label className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3 dark:border-amber-900/60 dark:bg-amber-950/40">
                <Checkbox checked={includeUnknown} onChange={setIncludeUnknown} label="Include unknown outcome" />
                <span>
                  Also retry {plural(c.unknown, 'email')} whose outcome is unknown (the connection dropped mid-send).
                  Check your Gmail <b>Sent</b> folder first: these may already have been delivered, and retrying could send a second copy.
                </span>
              </label>
            )}
          </div>
        }
      />
    </div>
  );
}
