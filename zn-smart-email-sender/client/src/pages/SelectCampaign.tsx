import { FolderOpen, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, Card, CampaignStatusBadge, EmptyState, LoadingBlock, PageHeader } from '../components/ui';
import { api } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { navigate } from '../lib/router';
import type { CampaignSummary } from '../lib/types';

const LABELS: Record<string, string> = {
  recipients: 'Recipients', compose: 'Email Composer', attachments: 'Attachments', preview: 'Preview & Send', progress: 'Sending Progress',
};

export function SelectCampaignPage({ step }: { step: string }) {
  const [items, setItems] = useState<CampaignSummary[] | null>(null);
  useEffect(() => {
    api.get<{ items: CampaignSummary[] }>('/api/campaigns?limit=50').then((r) => setItems(r.items)).catch(() => setItems([]));
  }, []);
  const safeStep = LABELS[step] ? step : 'recipients';
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title={LABELS[safeStep]} description="Choose which campaign to open, or create a new one." actions={<Button icon={Plus} onClick={() => navigate('/campaigns/new')}>New campaign</Button>} />
      <Card>
        {!items ? <LoadingBlock /> : items.length === 0 ? (
          <EmptyState icon={FolderOpen} title="No campaigns yet" action={<Button icon={Plus} onClick={() => navigate('/campaigns/new')}>Create your first campaign</Button>} />
        ) : (
          <ul className="-my-2 divide-y divide-neutral-100 dark:divide-neutral-800">
            {items.map((c) => (
              <li key={c.id}>
                <button className="flex w-full items-center justify-between gap-3 py-3 text-left" onClick={() => navigate(`/campaigns/${c.id}/${c.status === 'draft' || safeStep === 'progress' ? safeStep : 'progress'}`)}>
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{c.name}</span>
                    <span className="block text-xs text-neutral-500">{formatDateTime(c.createdAt)} · {c.counts.total.toLocaleString()} recipients</span>
                  </span>
                  <CampaignStatusBadge status={c.status} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
