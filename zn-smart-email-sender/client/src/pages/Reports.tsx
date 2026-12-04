import { ArrowLeft, ChartColumn, CircleCheck, Download, Search, Send, CircleX } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  Alert, Button, Card, CardHeader, CampaignStatusBadge, EmptyState, Input, LoadingBlock, PageHeader, Pagination, RecipientStatusBadge, StatCard, Table, Tabs, Td, Th,
} from '../components/ui';
import { api } from '../lib/api';
import { downloadCampaignReport } from '../lib/excel';
import { formatDateTime } from '../lib/format';
import { navigate } from '../lib/router';
import { useToast } from '../lib/toast';
import type { CampaignSummary, ReportRow } from '../lib/types';
import { CampaignFilters, useCampaignList } from './History';
import { exportReport } from './Progress';

export function ReportsPage() {
  const f = useCampaignList(25, 'started');
  const toast = useToast();
  const items = f.data?.items ?? null;
  return (
    <div>
      <PageHeader title="Reports" description="Per-recipient sending reports. Download any campaign as an Excel file." />
      <Card>
        <CampaignFilters f={f} statusOptions={false} />
        {!items ? <LoadingBlock /> : items.length === 0 ? (
          <EmptyState icon={ChartColumn} title="No reports yet" description="Reports appear here once a campaign has started sending." />
        ) : (
          <Table>
            <thead><tr><Th>Campaign</Th><Th>Sent</Th><Th className="text-right">Recipients</Th><Th className="text-right">Submitted</Th><Th className="text-right">Failed</Th><Th>Status</Th><Th className="text-right">Report</Th></tr></thead>
            <tbody>
              {items.map((c) => (
                <tr key={c.id} className="cursor-pointer hover:bg-neutral-50 dark:hover:bg-neutral-800/40" onClick={() => navigate(`/reports/${c.id}`)}>
                  <Td><div className="max-w-[260px] truncate font-medium">{c.name}</div><div className="max-w-[260px] truncate text-xs text-neutral-500">{c.subject}</div></Td>
                  <Td className="whitespace-nowrap text-neutral-500">{formatDateTime(c.startedAt)}</Td>
                  <Td className="text-right tabular-nums">{c.counts.total.toLocaleString()}</Td>
                  <Td className="text-right tabular-nums">{c.counts.submitted.toLocaleString()}</Td>
                  <Td className="text-right tabular-nums">{c.counts.failed.toLocaleString()}</Td>
                  <Td><CampaignStatusBadge status={c.status} /></Td>
                  <Td className="text-right">
                    <Button size="sm" variant="outline" icon={Download} onClick={(e) => { e.stopPropagation(); void exportReport(c.id, toast); }}>Excel</Button>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {f.data && <Pagination total={f.data.total} limit={f.limit} offset={f.offset} onChange={f.setOffset} />}
      </Card>
    </div>
  );
}

export function ReportDetailPage({ id }: { id: number }) {
  const [data, setData] = useState<{ campaign: CampaignSummary; rows: ReportRow[] } | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'all' | 'submitted' | 'failed' | 'other'>('all');
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);

  useEffect(() => {
    api.get<{ campaign: CampaignSummary; rows: ReportRow[] }>(`/api/campaigns/${id}/report`).then(setData).catch((e: Error) => setError(e.message));
  }, [id]);

  const rows = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.rows.filter((r) => {
      if (tab === 'submitted' && r.statusCode !== 'submitted') return false;
      if (tab === 'failed' && r.statusCode !== 'failed') return false;
      if (tab === 'other' && ['submitted', 'failed'].includes(r.statusCode)) return false;
      return !q || r.email.toLowerCase().includes(q) || r.name.toLowerCase().includes(q);
    });
  }, [data, tab, search]);

  if (error) return <Alert tone="error" title="Could not load the report">{error}</Alert>;
  if (!data) return <LoadingBlock />;
  const c = data.campaign;
  const n = (code: string) => data.rows.filter((r) => r.statusCode === code).length;

  return (
    <div>
      <button onClick={() => navigate('/reports')} className="mb-3 inline-flex items-center gap-1.5 text-sm text-neutral-500 hover:text-neutral-900 dark:hover:text-white"><ArrowLeft className="size-4" />All reports</button>
      <PageHeader
        title={c.name}
        description={<>Subject “{c.subject}” · sent from {c.senderEmail} · started {formatDateTime(c.startedAt)}</>}
        actions={
          <>
            <Button variant="outline" onClick={() => navigate(`/campaigns/${c.id}/progress`)}>Open progress</Button>
            <Button icon={Download} onClick={() => downloadCampaignReport(c.name, data.rows)}>Download Excel report</Button>
          </>
        }
      />
      <div className="mb-6 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard label="Recipients" value={data.rows.length.toLocaleString()} icon={Send} />
        <StatCard label="Submitted" value={n('submitted').toLocaleString()} icon={CircleCheck} tone="good" />
        <StatCard label="Failed" value={n('failed').toLocaleString()} icon={CircleX} tone={n('failed') ? 'bad' : 'neutral'} />
        <Card className="flex flex-col justify-center gap-2"><span className="text-sm text-neutral-500">Status</span><CampaignStatusBadge status={c.status} /></Card>
      </div>
      <Card>
        <CardHeader
          title="Recipient results"
          action={
            <div className="relative w-64">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-neutral-400" />
              <Input className="h-9 pl-9" placeholder="Search" value={search} onChange={(e) => { setSearch(e.target.value); setOffset(0); }} aria-label="Search report" />
            </div>
          }
        />
        <div className="mb-4">
          <Tabs value={tab} onChange={(v) => { setTab(v); setOffset(0); }} items={[
            { value: 'all', label: 'All', count: data.rows.length },
            { value: 'submitted', label: 'Submitted', count: n('submitted') },
            { value: 'failed', label: 'Failed', count: n('failed') },
            { value: 'other', label: 'Other', count: data.rows.length - n('submitted') - n('failed') },
          ]} />
        </div>
        <Table>
          <thead><tr><Th>#</Th><Th>Name</Th><Th>Email</Th><Th>Status</Th><Th>Gmail message ID</Th><Th>Date</Th><Th>Error</Th><Th>Attachments</Th></tr></thead>
          <tbody>
            {rows.slice(offset, offset + 100).map((r) => (
              <tr key={r.serial}>
                <Td className="text-neutral-500 tabular-nums">{r.serial}</Td>
                <Td className="max-w-[200px] truncate">{r.name || '—'}</Td>
                <Td className="font-mono text-[13px]">{r.email}</Td>
                <Td><RecipientStatusBadge status={r.statusCode} /></Td>
                <Td className="font-mono text-xs text-neutral-500">{r.gmailMessageId || '—'}</Td>
                <Td className="whitespace-nowrap text-neutral-500">{formatDateTime(r.sentAt)}</Td>
                <Td className="max-w-[260px] text-xs text-red-600 dark:text-red-400">{r.error}</Td>
                <Td className="max-w-[200px] truncate text-xs text-neutral-500">{r.attachments || '—'}</Td>
              </tr>
            ))}
            {rows.length === 0 && <tr><Td colSpan={8} className="py-10 text-center text-neutral-500">No rows.</Td></tr>}
          </tbody>
        </Table>
        <Pagination total={rows.length} limit={100} offset={offset} onChange={setOffset} />
      </Card>
    </div>
  );
}
