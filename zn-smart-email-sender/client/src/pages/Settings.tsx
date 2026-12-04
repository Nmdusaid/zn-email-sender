import { Archive, Copy, Database, Gauge, Mail, Moon, Palette, Save, Sun } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { GmailConnectionPanel } from '../components/GmailConnect';
import { Alert, Button, Card, CardHeader, cx, Input, Label, LoadingBlock, PageHeader } from '../components/ui';
import { api } from '../lib/api';
import { formatBytes, formatDateTime, formatDuration } from '../lib/format';
import { navigate, useLocation } from '../lib/router';
import { useGmail } from '../lib/session';
import { useTheme } from '../lib/theme';
import { useToast } from '../lib/toast';
import type { GmailStatus, Settings } from '../lib/types';

interface SettingsResponse {
  settings: Settings;
  limits: { hardDailyCap: number; maxTotalAttachmentBytes: number; maxRecipients: number; maxAttempts: number };
  backups: { name: string; size: number; createdAt: number }[];
  gmail: GmailStatus;
}

let handledOAuthResult = '';

export function SettingsPage() {
  const toast = useToast();
  const { search } = useLocation();
  const { refresh } = useGmail();
  const { theme, setTheme } = useTheme();
  const [data, setData] = useState<SettingsResponse | null>(null);
  const [form, setForm] = useState<Settings | null>(null);
  const [saving, setSaving] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [oauthResult, setOauthResult] = useState<{ ok: boolean; message: string } | null>(null);

  // Result of the Google OAuth redirect (handled once, even under React StrictMode).
  useEffect(() => {
    const p = new URLSearchParams(search);
    const g = p.get('gmail');
    if (!g || handledOAuthResult === search) return;
    handledOAuthResult = search;
    const message = p.get('message') ?? '';
    const added = p.get('added') === '1';
    setOauthResult({ ok: g === 'connected', message });
    if (g === 'connected') toast('success', added ? 'Gmail account added' : 'Gmail account reconnected', message);
    else toast('error', 'Gmail was not connected', message);
    void refresh();
    navigate('/settings', { replace: true });
  }, [search, refresh, toast]);

  useEffect(() => {
    api.get<SettingsResponse>('/api/settings').then((d) => { setData(d); setForm(d.settings); }).catch((e: Error) => toast('error', 'Could not load settings', e.message));
  }, [toast]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!form) return;
    setSaving(true);
    try {
      const r = await api.put<{ settings: Settings }>('/api/settings', form);
      setForm(r.settings);
      toast('success', 'Settings saved');
    } catch (err) {
      toast('error', 'Could not save settings', (err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const backup = async () => {
    setBackingUp(true);
    try {
      const r = await api.post<{ backups: SettingsResponse['backups'] }>('/api/settings/backup');
      setData((d) => d && { ...d, backups: r.backups });
      toast('success', 'Backup created');
    } catch (e) {
      toast('error', 'Backup failed', (e as Error).message);
    } finally {
      setBackingUp(false);
    }
  };

  if (!data || !form) return <LoadingBlock />;
  const perHour = Math.floor(3600_000 / form.sendIntervalMs);

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title="Settings" description="Gmail connection, sending pace, storage and appearance." />

      {oauthResult && (
        <Alert tone={oauthResult.ok ? 'success' : 'error'} title={oauthResult.ok ? 'Gmail connected' : 'Gmail connection failed'}>
          {oauthResult.ok ? `Google confirmed authorization for ${oauthResult.message}.` : oauthResult.message}
        </Alert>
      )}

      <Card>
        <CardHeader icon={Mail} title="Gmail sender accounts" description="Connect one or more Gmail / Google Workspace accounts. The default sender is used for new campaigns; you can pick another per campaign in the composer. Only the gmail.send permission is requested; passwords are never seen or stored." />
        <GmailConnectionPanel />
        <div className="mt-5 rounded-xl bg-neutral-50 p-4 text-xs text-neutral-600 dark:bg-neutral-800/50 dark:text-neutral-400">
          <p className="font-medium text-neutral-800 dark:text-neutral-200">Authorized redirect URI for Google Cloud Console</p>
          <div className="mt-1.5 flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-md bg-white px-2 py-1 font-mono dark:bg-neutral-900">{data.gmail.redirectUri}</code>
            <Button size="sm" variant="outline" icon={Copy} onClick={() => { void navigator.clipboard?.writeText(data.gmail.redirectUri); toast('success', 'Copied'); }}>Copy</Button>
          </div>
        </div>
      </Card>

      <form onSubmit={save}>
        <Card>
          <CardHeader icon={Gauge} title="Sending" description="The sending queue sends one email at a time at this pace and never exceeds the daily limit." />
          <div className="grid gap-5 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Label htmlFor="sn" hint="Shown before your address in the From field">Sender display name</Label>
              <Input id="sn" value={form.senderName} maxLength={100} onChange={(e) => setForm({ ...form, senderName: e.target.value })} />
            </div>
            <div>
              <Label htmlFor="iv" hint={`≈ ${perHour.toLocaleString()} emails / hour`}>Delay between emails (ms)</Label>
              <Input id="iv" type="number" min={500} max={60000} step={100} value={form.sendIntervalMs} onChange={(e) => setForm({ ...form, sendIntervalMs: Number(e.target.value) })} />
            </div>
            <div>
              <Label htmlFor="dl" hint={`Max ${data.limits.hardDailyCap.toLocaleString()}`}>Daily sending limit (rolling 24 h)</Label>
              <Input id="dl" type="number" min={1} max={data.limits.hardDailyCap} value={form.dailyLimit} onChange={(e) => setForm({ ...form, dailyLimit: Number(e.target.value) })} />
            </div>
          </div>
          <p className="mt-4 text-xs text-neutral-500 dark:text-neutral-400">
            The daily limit applies to each connected Gmail account separately. Google's limits: about 500 emails per day for a free Gmail account and about 2,000 for Google Workspace. Keep this below your accounts' real limit; if Gmail reports its limit is reached, sending waits and resumes automatically.
            At the current pace, 500 emails take about {formatDuration(Math.round((500 * form.sendIntervalMs) / 1000))}.
            Temporary errors are retried up to {data.limits.maxAttempts} times with exponential backoff.
          </p>
        </Card>

        <Card className="mt-6">
          <CardHeader icon={Archive} title="Storage" />
          <div className="grid gap-5 sm:grid-cols-2">
            <div>
              <Label htmlFor="rt" hint="0 = keep forever">Delete stored PDFs after (days)</Label>
              <Input id="rt" type="number" min={0} max={3650} value={form.attachmentRetentionDays} onChange={(e) => setForm({ ...form, attachmentRetentionDays: Number(e.target.value) })} />
              <p className="mt-1.5 text-xs text-neutral-500">Applies to finished campaigns. File names stay in history and reports.</p>
            </div>
            <div className="text-sm text-neutral-600 dark:text-neutral-400">
              <p>Per-email attachment limit: <b>{formatBytes(data.limits.maxTotalAttachmentBytes)}</b></p>
              <p className="mt-1">Max recipients per campaign: <b>{data.limits.maxRecipients.toLocaleString()}</b></p>
            </div>
          </div>
          <div className="mt-6 flex justify-end">
            <Button type="submit" icon={Save} loading={saving}>Save settings</Button>
          </div>
        </Card>
      </form>

      <Card>
        <CardHeader icon={Database} title="Database backups" description="Automatic backups run on the schedule set in the server's .env file." action={<Button variant="outline" icon={Database} loading={backingUp} onClick={backup}>Back up now</Button>} />
        {data.backups.length === 0 ? <p className="text-sm text-neutral-500">No backups yet.</p> : (
          <ul className="divide-y divide-neutral-100 text-sm dark:divide-neutral-800">
            {data.backups.map((b) => (
              <li key={b.name} className="flex flex-wrap justify-between gap-2 py-2.5">
                <span className="min-w-0 truncate font-mono text-xs">{b.name}</span>
                <span className="text-xs text-neutral-500">{formatBytes(b.size)} · {formatDateTime(b.createdAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <CardHeader icon={Palette} title="Appearance" />
        <div className="grid max-w-md grid-cols-2 gap-3">
          {(['light', 'dark'] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTheme(t)}
              className={cx('flex items-center gap-3 rounded-xl border p-4 text-left text-sm font-medium transition-colors', theme === t ? 'border-neutral-900 ring-1 ring-neutral-900 dark:border-white dark:ring-white' : 'border-neutral-200 hover:border-neutral-400 dark:border-neutral-800')}
            >
              {t === 'light' ? <Sun className="size-4" /> : <Moon className="size-4" />}
              {t === 'light' ? 'Light' : 'Dark'}
            </button>
          ))}
        </div>
      </Card>
    </div>
  );
}
