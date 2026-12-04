import { Check, Eye, Lock, Paperclip, PenLine, Send, Users, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError } from '../lib/api';
import { Link, navigate } from '../lib/router';
import { setCurrentCampaign } from '../lib/session';
import { useToast } from '../lib/toast';
import type { CampaignDetail } from '../lib/types';
import { Alert, Button, CampaignStatusBadge, cx, LoadingBlock } from './ui';

export type Step = 'recipients' | 'compose' | 'attachments' | 'preview' | 'progress';

const STEPS: { key: Step; label: string; icon: LucideIcon }[] = [
  { key: 'recipients', label: 'Recipients', icon: Users },
  { key: 'compose', label: 'Compose', icon: PenLine },
  { key: 'attachments', label: 'Attachments', icon: Paperclip },
  { key: 'preview', label: 'Preview & Send', icon: Eye },
  { key: 'progress', label: 'Progress', icon: Send },
];

export function useCampaign(id: number) {
  const [campaign, setCampaign] = useState<CampaignDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      const c = await api.get<CampaignDetail>(`/api/campaigns/${id}`);
      setCampaign(c);
      setError(null);
      return c;
    } catch (e) {
      setError((e as Error).message);
      if (e instanceof ApiError && e.status === 404) setCurrentCampaign(null);
      return null;
    }
  }, [id]);
  useEffect(() => {
    setCampaign(null);
    void reload();
  }, [reload]);
  return { campaign, setCampaign, error, reload };
}

function stepDone(c: CampaignDetail, s: Step) {
  if (c.status !== 'draft') return s !== 'progress';
  if (s === 'recipients') return c.recipientCount > 0;
  if (s === 'compose') return Boolean(c.subject.trim() && c.bodyHtml.replace(/<[^>]+>/g, '').trim());
  if (s === 'attachments') return c.attachments.length > 0;
  return false;
}

export function CampaignShell({ id, step, children }: { id: number; step: Step; children: (c: CampaignDetail, reload: () => Promise<CampaignDetail | null>, setCampaign: (c: CampaignDetail) => void) => ReactNode }) {
  const { campaign, setCampaign, error, reload } = useCampaign(id);
  const toast = useToast();
  const [editingName, setEditingName] = useState(false);
  const [name, setName] = useState('');

  useEffect(() => setCurrentCampaign(id), [id]);
  useEffect(() => {
    if (campaign) setName(campaign.name);
  }, [campaign]);

  if (error && !campaign) {
    return (
      <Alert tone="error" title="Could not open this campaign" action={<Button variant="outline" size="sm" onClick={() => navigate('/history')}>Campaign history</Button>}>
        {error}
      </Alert>
    );
  }
  if (!campaign) return <LoadingBlock label="Opening campaign…" />;

  const saveName = async () => {
    setEditingName(false);
    if (!name.trim() || name === campaign.name) return setName(campaign.name);
    try {
      setCampaign(await api.patch<CampaignDetail>(`/api/campaigns/${id}`, { name }));
    } catch (e) {
      toast('error', 'Could not rename', (e as Error).message);
      setName(campaign.name);
    }
  };

  const locked = campaign.status !== 'draft';
  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="mb-1 text-xs font-medium tracking-wide text-neutral-500 uppercase">Campaign #{campaign.id}</div>
          <div className="flex flex-wrap items-center gap-3">
            {editingName ? (
              <input
                autoFocus
                value={name}
                maxLength={150}
                onChange={(e) => setName(e.target.value)}
                onBlur={saveName}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void saveName();
                  if (e.key === 'Escape') {
                    setName(campaign.name);
                    setEditingName(false);
                  }
                }}
                className="min-w-0 rounded-md border border-neutral-300 bg-transparent px-2 py-0.5 text-2xl font-semibold tracking-tight outline-none dark:border-neutral-700"
              />
            ) : (
              <button onClick={() => setEditingName(true)} className="group flex min-w-0 items-center gap-2 text-left" title="Rename campaign">
                <h1 className="truncate text-2xl font-semibold tracking-tight sm:text-[28px]">{campaign.name}</h1>
                <PenLine className="size-4 shrink-0 text-neutral-400 opacity-0 transition-opacity group-hover:opacity-100" />
              </button>
            )}
            <CampaignStatusBadge status={campaign.status} />
          </div>
        </div>
      </div>

      <nav aria-label="Campaign steps" className="zn-scroll mb-6 overflow-x-auto">
        <ol className="flex min-w-max items-center gap-1 rounded-2xl border border-neutral-200 bg-white p-1.5 dark:border-neutral-800 dark:bg-neutral-900">
          {STEPS.map((s, i) => {
            const active = s.key === step;
            const done = stepDone(campaign, s.key);
            return (
              <li key={s.key} className="flex items-center">
                <Link
                  to={`/campaigns/${id}/${s.key}`}
                  className={cx(
                    'flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-medium transition-colors',
                    active ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-900' : 'text-neutral-600 hover:bg-neutral-100 dark:text-neutral-400 dark:hover:bg-neutral-800',
                  )}
                >
                  <span className={cx('flex size-5 items-center justify-center rounded-full text-[11px]', active ? 'bg-white/20 dark:bg-neutral-900/15' : done ? 'bg-emerald-500 text-white' : 'bg-neutral-200 dark:bg-neutral-800')}>
                    {done && !active ? <Check className="size-3" /> : i + 1}
                  </span>
                  {s.label}
                </Link>
                {i < STEPS.length - 1 && <span className="mx-0.5 h-px w-4 bg-neutral-200 dark:bg-neutral-800" />}
              </li>
            );
          })}
        </ol>
      </nav>

      {locked && step !== 'progress' && (
        <div className="mb-6">
          <Alert tone="info" icon={Lock} title="Sending has started, so this campaign is locked" action={<Button size="sm" onClick={() => navigate(`/campaigns/${id}/progress`)}>View progress</Button>}>
            To send different content, create a new campaign. You can copy this one's subject, body or attachments when you create it.
          </Alert>
        </div>
      )}
      {children(campaign, reload, setCampaign)}
    </div>
  );
}
