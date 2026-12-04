import { ArrowRight, Copy, FilePlus2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Alert, Button, Card, CardHeader, Checkbox, cx, Input, Label, PageHeader, Select } from '../components/ui';
import { api } from '../lib/api';
import { formatDate } from '../lib/format';
import { navigate, useLocation } from '../lib/router';
import { setCurrentCampaign, useGmail } from '../lib/session';
import { useToast } from '../lib/toast';
import type { CampaignDetail, CampaignSummary } from '../lib/types';

export function NewCampaignPage() {
  const { search } = useLocation();
  const preset = new URLSearchParams(search).get('from');
  const [name, setName] = useState('');
  const [mode, setMode] = useState<'blank' | 'copy'>(preset ? 'copy' : 'blank');
  const [previous, setPrevious] = useState<CampaignSummary[]>([]);
  const [source, setSource] = useState(preset ?? '');
  const [copy, setCopy] = useState({ subject: false, body: false, attachments: false });
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const { gmail } = useGmail();

  useEffect(() => {
    api.get<{ items: CampaignSummary[] }>('/api/campaigns?limit=200').then((r) => setPrevious(r.items)).catch(() => {});
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const body: Record<string, unknown> = { name };
      if (mode === 'copy' && source) {
        Object.assign(body, { cloneFrom: Number(source), copySubject: copy.subject, copyBody: copy.body, copyAttachments: copy.attachments });
      }
      const c = await api.post<CampaignDetail>('/api/campaigns', body);
      setCurrentCampaign(c.id);
      toast('success', 'Campaign created', 'Next, upload your recipient list.');
      navigate(`/campaigns/${c.id}/recipients`);
    } catch (err) {
      toast('error', 'Could not create the campaign', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const choice = (value: 'blank' | 'copy', title: string, text: string, Icon: typeof Copy) => (
    <button
      type="button"
      onClick={() => setMode(value)}
      className={cx(
        'flex items-start gap-3 rounded-xl border p-4 text-left transition-colors',
        mode === value ? 'border-neutral-900 bg-neutral-50 ring-1 ring-neutral-900 dark:border-white dark:bg-neutral-800/50 dark:ring-white' : 'border-neutral-200 hover:border-neutral-400 dark:border-neutral-800 dark:hover:border-neutral-600',
      )}
    >
      <Icon className="mt-0.5 size-5 shrink-0" />
      <span>
        <span className="block font-medium">{title}</span>
        <span className="mt-0.5 block text-sm text-neutral-500 dark:text-neutral-400">{text}</span>
      </span>
    </button>
  );

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="New campaign" description="Every campaign starts empty: no recipients, no fixed template and no attachments unless you choose them." />
      {gmail && !gmail.connected && (
        <div className="mb-6">
          <Alert tone="warning" title="Gmail is not connected yet">You can prepare the campaign now; connect Gmail in Settings before sending.</Alert>
        </div>
      )}
      <form onSubmit={submit}>
        <Card>
          <CardHeader title="Campaign details" />
          <div className="space-y-6">
            <div>
              <Label htmlFor="name" hint="Only you see this">Campaign name</Label>
              <Input id="name" placeholder="e.g. Price Quotation – November" value={name} onChange={(e) => setName(e.target.value)} maxLength={150} required autoFocus />
            </div>
            <div>
              <Label>Starting point</Label>
              <div className="grid gap-3 sm:grid-cols-2">
                {choice('blank', 'Start from scratch', 'Blank subject, blank body, no attachments.', FilePlus2)}
                {choice('copy', 'Reuse a previous campaign', 'Copy only the parts you tick below.', Copy)}
              </div>
            </div>
            {mode === 'copy' && (
              <div className="space-y-4 rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
                <div>
                  <Label htmlFor="source">Previous campaign</Label>
                  <Select id="source" value={source} onChange={(e) => setSource(e.target.value)} required>
                    <option value="">Choose a campaign…</option>
                    {previous.map((c) => (
                      <option key={c.id} value={c.id}>{c.name} · {formatDate(c.createdAt)}</option>
                    ))}
                  </Select>
                </div>
                <div className="space-y-2.5">
                  <p className="text-sm font-medium">Copy into the new campaign</p>
                  {([
                    ['subject', 'Email subject'],
                    ['body', 'Email body'],
                    ['attachments', 'PDF attachments'],
                  ] as const).map(([k, label]) => (
                    <label key={k} className="flex items-center gap-2.5 text-sm">
                      <Checkbox checked={copy[k]} onChange={(v) => setCopy((c) => ({ ...c, [k]: v }))} label={label} />
                      {label}
                    </label>
                  ))}
                  <p className="text-xs text-neutral-500">Recipients are never copied: you upload a fresh Excel list for every campaign.</p>
                </div>
              </div>
            )}
          </div>
          <div className="mt-8 flex justify-end">
            <Button type="submit" size="lg" loading={busy} icon={ArrowRight} disabled={mode === 'copy' && !source}>Create and add recipients</Button>
          </div>
        </Card>
      </form>
    </div>
  );
}
