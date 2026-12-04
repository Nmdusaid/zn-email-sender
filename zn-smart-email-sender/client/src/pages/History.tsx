import { Copy, Download, FolderOpen, History as HistoryIcon, Plus, Search, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button, Card, CampaignStatusBadge, ConfirmDialog, EmptyState, IconButton, Input, Label, LoadingBlock, PageHeader, Pagination, Select, Table, Td, Th } from '../components/ui';
import { api, qs } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { navigate } from '../lib/router';
import { useToast } from '../lib/toast';
import type { CampaignSummary } from '../lib/types';
import { campaignLink } from './Dashboard';
import { exportReport } from './Progress';

export function useCampaignList(limit = 25, initialStatus = '') {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [status, setStatus] = useState(initialStatus);
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<{ total: number; items: CampaignSummary[] } | null>(null);

  useEffect(() => {
    const t = setTimeout(() => { setQuery(search.trim()); setOffset(0); }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const load = useCallback(async () => {
    const fromMs = from ? new Date(`${from}T00:00:00`).getTime() : undefined;
    const toMs = to ? new Date(`${to}T23:59:59.999`).getTime() : undefined;
    setData(await api.get(`/api/campaigns${qs({ search: query, from: fromMs, to: toMs, status, limit, offset })}`));
  }, [query, from, to, status, limit, offset]);
  useEffect(() => void load().catch(() => setData({ total: 0, items: [] })), [load]);
  return { search, setSearch, from, setFrom, to, setTo, status, setStatus, offset, setOffset, data, load, limit };
}

export function CampaignFilters({ f, statusOptions = true }: { f: ReturnType<typeof useCampaignList>; statusOptions?: boolean }) {
  return (
    <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <div>
        <Label htmlFor="hs">Search</Label>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-neutral-400" />
          <Input id="hs" className="pl-9" placeholder="Name, subject or sender" value={f.search} onChange={(e) => f.setSearch(e.target.value)} />
        </div>
      </div>
      <div><Label htmlFor="hf">From date</Label><Input id="hf" type="date" value={f.from} onChange={(e) => { f.setFrom(e.target.value); f.setOffset(0); }} /></div>
      <div><Label htmlFor="ht">To date</Label><Input id="ht" type="date" value={f.to} onChange={(e) => { f.setTo(e.target.value); f.setOffset(0); }} /></div>
      {statusOptions && (
        <div>
          <Label htmlFor="hst">Status</Label>
          <Select id="hst" value={f.status} onChange={(e) => { f.setStatus(e.target.value); f.setOffset(0); }}>
            <option value="">All statuses</option>
            <option value="draft">Draft</option>
            <option value="sending">Sending</option>
            <option value="paused">Paused</option>
            <option value="completed">Completed</option>
            <option value="completed_with_errors">Completed with errors</option>
            <option value="cancelled">Cancelled</option>
          </Select>
        </div>
      )}
    </div>
  );
}

export function HistoryPage() {
  const f = useCampaignList();
  const toast = useToast();
  const [deleting, setDeleting] = useState<CampaignSummary | null>(null);

  const remove = async () => {
    if (!deleting) return;
    try {
      await api.del(`/api/campaigns/${deleting.id}`);
      toast('success', 'Campaign deleted', deleting.name);
      setDeleting(null);
      await f.load();
    } catch (e) {
      toast('error', 'Could not delete', (e as Error).message);
    }
  };

  return (
    <div>
      <PageHeader title="Campaign history" description="Every campaign you have created, with its results." actions={<Button icon={Plus} onClick={() => navigate('/campaigns/new')}>New campaign</Button>} />
      <Card>
        <CampaignFilters f={f} />
        {!f.data ? <LoadingBlock /> : f.data.items.length === 0 ? (
          <EmptyState icon={HistoryIcon} title="No campaigns found" description="Try a different search or date range." />
        ) : (
          <Table>
            <thead>
              <tr><Th>Campaign</Th><Th>Date</Th><Th>Sender</Th><Th className="text-right">Recipients</Th><Th className="text-right">Submitted</Th><Th className="text-right">Failed</Th><Th>Attachments</Th><Th>Status</Th><Th className="text-right">Actions</Th></tr>
            </thead>
            <tbody>
              {f.data.items.map((c) => (
                <tr key={c.id} className="hover:bg-neutral-50 dark:hover:bg-neutral-800/40">
                  <Td>
                    <button className="max-w-[240px] text-left" onClick={() => navigate(campaignLink(c))}>
                      <div className="truncate font-medium hover:underline">{c.name}</div>
                      <div className="truncate text-xs text-neutral-500">{c.subject || 'No subject'}</div>
                    </button>
                  </Td>
                  <Td className="whitespace-nowrap text-neutral-500">{formatDateTime(c.startedAt ?? c.createdAt)}</Td>
                  <Td className="max-w-[180px] truncate text-neutral-500">{c.senderEmail ?? c.sender?.email ?? '—'}</Td>
                  <Td className="text-right tabular-nums">{c.counts.total.toLocaleString()}</Td>
                  <Td className="text-right tabular-nums">{c.counts.submitted.toLocaleString()}</Td>
                  <Td className="text-right tabular-nums">{c.counts.failed.toLocaleString()}</Td>
                  <Td className="max-w-[200px] truncate text-xs text-neutral-500" >{c.attachmentNames.join(', ') || '—'}</Td>
                  <Td><CampaignStatusBadge status={c.status} /></Td>
                  <Td>
                    <div className="flex justify-end gap-0.5">
                      <IconButton icon={FolderOpen} label="Open report" onClick={() => navigate(c.status === 'draft' ? campaignLink(c) : `/reports/${c.id}`)} />
                      {c.status !== 'draft' && <IconButton icon={Download} label="Download Excel report" onClick={() => exportReport(c.id, toast)} />}
                      <IconButton icon={Copy} label="New campaign from this one" onClick={() => navigate(`/campaigns/new?from=${c.id}`)} />
                      {!['sending', 'paused'].includes(c.status) && <IconButton icon={Trash2} label="Delete campaign" onClick={() => setDeleting(c)} />}
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {f.data && <Pagination total={f.data.total} limit={f.limit} offset={f.offset} onChange={f.setOffset} />}
      </Card>
      <ConfirmDialog
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        onConfirm={remove}
        danger
        title="Delete campaign?"
        confirmLabel="Delete permanently"
        message={<>“{deleting?.name}”, its recipient statuses and its stored attachments will be permanently deleted. Download the report first if you need a record.</>}
      />
    </div>
  );
}
