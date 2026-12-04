import { ArrowRight, CircleCheck, Clock3, Layers, MailCheck, Plus, Send, CircleX } from 'lucide-react';
import { useEffect, useState } from 'react';
import { GmailConnectionPanel } from '../components/GmailConnect';
import { Alert, Button, Card, CardHeader, CampaignStatusBadge, EmptyState, LoadingBlock, PageHeader, ProgressBar, StatCard, Table, Td, Th } from '../components/ui';
import { api } from '../lib/api';
import { formatDateTime, plural } from '../lib/format';
import { Link, navigate } from '../lib/router';
import type { CampaignSummary, Dashboard } from '../lib/types';

export function campaignLink(c: CampaignSummary) {
  return c.status === 'draft' ? `/campaigns/${c.id}/recipients` : `/campaigns/${c.id}/progress`;
}

export function DashboardPage() {
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    const load = () =>
      api.get<Dashboard>('/api/dashboard').then((d) => alive && setData(d)).catch((e: Error) => alive && setError(e.message));
    void load();
    const t = setInterval(load, 5000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  if (error && !data) return <Alert tone="error" title="Could not load the dashboard">{error}</Alert>;
  if (!data) return <LoadingBlock />;

  const quotaPct = data.quota.dailyLimit ? (data.quota.usedLast24h / data.quota.dailyLimit) * 100 : 0;
  return (
    <div>
      <PageHeader
        title="Dashboard"
        description="Overview of your campaigns and the connected Gmail account."
        actions={<Button icon={Plus} size="lg" onClick={() => navigate('/campaigns/new')}>New campaign</Button>}
      />

      <Card className="mb-6"><GmailConnectionPanel compact /></Card>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 xl:grid-cols-5">
        <StatCard label="Total campaigns" value={data.totalCampaigns.toLocaleString()} icon={Layers} />
        <StatCard label="Total emails sent" value={data.totalEmailsSent.toLocaleString()} icon={Send} hint="Submitted + failed attempts" />
        <StatCard label="Successful submissions" value={data.successfulSubmissions.toLocaleString()} icon={CircleCheck} tone="good" hint="Accepted by Gmail" />
        <StatCard label="Failed emails" value={data.failedEmails.toLocaleString()} icon={CircleX} tone={data.failedEmails ? 'bad' : 'neutral'} />
        <StatCard label="Pending emails" value={data.pendingEmails.toLocaleString()} icon={Clock3} tone={data.pendingEmails ? 'warn' : 'neutral'} hint="In active campaigns" />
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader
            title="Recent campaigns"
            action={<Link to="/history" className="inline-flex items-center gap-1 text-sm font-medium text-neutral-600 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-white">View all <ArrowRight className="size-3.5" /></Link>}
          />
          {data.recentCampaigns.length === 0 ? (
            <EmptyState icon={MailCheck} title="No campaigns yet" description="Create your first campaign: upload an Excel list, write your email and send." action={<Button icon={Plus} onClick={() => navigate('/campaigns/new')}>New campaign</Button>} />
          ) : (
            <Table>
              <thead>
                <tr><Th>Campaign</Th><Th>Status</Th><Th className="text-right">Recipients</Th><Th className="text-right">Submitted</Th><Th className="text-right">Failed</Th><Th>Created</Th></tr>
              </thead>
              <tbody>
                {data.recentCampaigns.map((c) => (
                  <tr key={c.id} className="cursor-pointer hover:bg-neutral-50 dark:hover:bg-neutral-800/40" onClick={() => navigate(campaignLink(c))}>
                    <Td><div className="max-w-[260px] truncate font-medium">{c.name}</div><div className="max-w-[260px] truncate text-xs text-neutral-500">{c.subject || 'No subject yet'}</div></Td>
                    <Td><CampaignStatusBadge status={c.status} /></Td>
                    <Td className="text-right tabular-nums">{c.counts.total.toLocaleString()}</Td>
                    <Td className="text-right tabular-nums">{c.counts.submitted.toLocaleString()}</Td>
                    <Td className="text-right tabular-nums">{c.counts.failed.toLocaleString()}</Td>
                    <Td className="whitespace-nowrap text-neutral-500">{formatDateTime(c.createdAt)}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader title="Sending allowance" description="Rolling 24-hour window, per Gmail account" />
            {data.accountQuotas.length <= 1 ? (
              <>
                <div className="flex items-baseline justify-between">
                  <span className="text-3xl font-semibold tabular-nums">{data.quota.usedLast24h.toLocaleString()}</span>
                  <span className="text-sm text-neutral-500">of {data.quota.dailyLimit.toLocaleString()} / day</span>
                </div>
                <ProgressBar className="mt-3" value={quotaPct} />
              </>
            ) : (
              <ul className="space-y-3">
                {data.accountQuotas.map((q) => (
                  <li key={q.accountId}>
                    <div className="mb-1.5 flex items-baseline justify-between gap-2 text-sm">
                      <span className="truncate">{q.email}</span>
                      <span className="shrink-0 text-neutral-500 tabular-nums">{q.usedLast24h} / {q.dailyLimit}</span>
                    </div>
                    <ProgressBar value={q.dailyLimit ? (q.usedLast24h / q.dailyLimit) * 100 : 0} />
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-3 text-xs text-neutral-500 dark:text-neutral-400">
              Gmail limits how many emails one account can send per day (about 500 for free Gmail, about 2,000 for Google Workspace). Change the limit in Settings.
            </p>
          </Card>
          <Card>
            <CardHeader title="Active campaigns" />
            {data.activeCampaigns.length === 0 ? (
              <p className="text-sm text-neutral-500">Nothing is sending right now.</p>
            ) : (
              <ul className="space-y-4">
                {data.activeCampaigns.map((c) => {
                  const done = c.counts.submitted + c.counts.failed + c.counts.cancelled;
                  return (
                    <li key={c.id}>
                      <Link to={`/campaigns/${c.id}/progress`} className="block rounded-xl p-2 -m-2 hover:bg-neutral-50 dark:hover:bg-neutral-800/40">
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-medium">{c.name}</span>
                          <CampaignStatusBadge status={c.status} />
                        </div>
                        <ProgressBar value={c.counts.total ? (done / c.counts.total) * 100 : 0} active={c.status === 'sending'} />
                        <p className="mt-1.5 text-xs text-neutral-500">{plural(done, 'email')} of {c.counts.total.toLocaleString()} processed</p>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
