import { ArrowLeft, ArrowRight, Check, CloudOff, Eye, Info, LoaderCircle, Mail } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CampaignShell } from '../components/CampaignShell';
import { EmailPreview } from '../components/EmailPreview';
import { isEditorEmpty, RichTextEditor } from '../components/RichTextEditor';
import { Alert, Button, Card, Input, Label, Modal, Select } from '../components/ui';
import { api } from '../lib/api';
import { plural } from '../lib/format';
import { Link, navigate } from '../lib/router';
import { useGmail } from '../lib/session';
import { useToast } from '../lib/toast';
import type { CampaignDetail, RecipientPage } from '../lib/types';

export function ComposerPage({ id }: { id: number }) {
  return (
    <CampaignShell id={id} step="compose">
      {(c, _reload, setCampaign) => <Composer campaign={c} onSaved={setCampaign} />}
    </CampaignShell>
  );
}

type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

function Composer({ campaign, onSaved }: { campaign: CampaignDetail; onSaved: (c: CampaignDetail) => void }) {
  const { gmail } = useGmail();
  const toast = useToast();
  const locked = campaign.status !== 'draft';
  const [changingSender, setChangingSender] = useState(false);

  const changeSender = async (value: string) => {
    setChangingSender(true);
    try {
      onSaved(await api.patch<CampaignDetail>(`/api/campaigns/${campaign.id}`, { senderAccountId: value ? Number(value) : null }));
    } catch (e) {
      toast('error', 'Could not change the sender', (e as Error).message);
    } finally {
      setChangingSender(false);
    }
  };
  const accounts = gmail?.accounts ?? [];
  const [subject, setSubject] = useState(campaign.subject);
  const [ccText, setCcText] = useState((campaign.ccEmails ?? []).join(', '));
  const [ccError, setCcError] = useState('');
  const [body, setBody] = useState(campaign.bodyHtml);
  const [state, setState] = useState<SaveState>('idle');
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<RecipientPage | null>(null);
  const [preview, setPreview] = useState(false);
  const pending = useRef<{ subject?: string; bodyHtml?: string }>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    api.get<RecipientPage>(`/api/campaigns/${campaign.id}/recipients?limit=5&selectedOnly=1`).then(setSelected).catch(() => {});
  }, [campaign.id]);

  const flush = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    const payload = pending.current;
    if (!Object.keys(payload).length) return true;
    pending.current = {};
    setState('saving');
    try {
      const c = await api.patch<CampaignDetail>(`/api/campaigns/${campaign.id}`, payload);
      onSaved(c);
      setState(Object.keys(pending.current).length ? 'dirty' : 'saved');
      setError('');
      return true;
    } catch (e) {
      pending.current = { ...payload, ...pending.current };
      setState('error');
      setError((e as Error).message);
      return false;
    }
  }, [campaign.id, onSaved]);

  const queue = (patch: { subject?: string; bodyHtml?: string; ccEmails?: string[] }) => {
    if (locked) return;
    pending.current = { ...pending.current, ...patch };
    setState('dirty');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 900);
  };

  // Save before leaving the page or closing the tab.
  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => {
      if (Object.keys(pending.current).length) {
        void flush();
        e.preventDefault();
      }
    };
    window.addEventListener('beforeunload', before);
    return () => {
      window.removeEventListener('beforeunload', before);
      if (Object.keys(pending.current).length) void flush();
    };
  }, [flush]);

  const go = async (to: string) => {
    if (await flush()) navigate(to);
  };

  const openPreview = async () => {
    if (await flush()) setPreview(true);
  };

  const firstRecipient = selected?.items[0];
  const saveBadge = {
    idle: null,
    dirty: <span className="flex items-center gap-1.5 text-neutral-500"><span className="size-1.5 rounded-full bg-amber-500" />Unsaved changes</span>,
    saving: <span className="flex items-center gap-1.5 text-neutral-500"><LoaderCircle className="size-3.5 animate-spin" />Saving…</span>,
    saved: <span className="flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400"><Check className="size-3.5" />All changes saved</span>,
    error: <span className="flex items-center gap-1.5 text-red-600"><CloudOff className="size-3.5" />Not saved</span>,
  }[state];

  return (
    <div className="space-y-6">
      {state === 'error' && <Alert tone="error" title="Your latest changes are not saved yet" action={<Button size="sm" variant="outline" onClick={() => void flush()}>Retry</Button>}>{error}</Alert>}
      <Card padded={false}>
        <div className="divide-y divide-neutral-200 dark:divide-neutral-800">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3.5 sm:px-6">
            <span className="w-16 text-sm text-neutral-500">From</span>
            {locked ? (
              <span className="flex items-center gap-2 text-sm font-medium"><Mail className="size-4 text-neutral-400" />{campaign.senderEmail ?? campaign.sender?.email}</span>
            ) : accounts.length === 0 ? (
              <span className="text-sm text-amber-600">No Gmail account connected · <Link to="/settings" className="underline">connect one in Settings</Link> before sending</span>
            ) : (
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                <Select
                  aria-label="Send from"
                  className="h-9 max-w-md font-medium"
                  value={campaign.senderAccountId ? String(campaign.senderAccountId) : ''}
                  disabled={changingSender}
                  onChange={(e) => void changeSender(e.target.value)}
                >
                  <option value="">Default sender{campaign.senderAccountId ? '' : campaign.sender ? ` (${campaign.sender.email})` : ''}</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>{a.email}{a.isDefault ? ' · default' : ''}{a.connected ? '' : ' · needs reconnect'}</option>
                  ))}
                </Select>
                {campaign.sender && !campaign.sender.connected && <span className="text-xs text-amber-600">This account needs to be reconnected in Settings.</span>}
                <Link to="/settings" className="text-xs text-neutral-500 underline-offset-2 hover:underline">Manage accounts</Link>
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3.5 sm:px-6">
            <span className="w-16 text-sm text-neutral-500">To</span>
            <div className="min-w-0 flex-1 text-sm">
              <span className="font-medium">{plural(selected?.total ?? 0, 'selected recipient')}</span>
              <span className="text-neutral-500"> · each receives a separate individual email</span>
              {selected && selected.items.length > 0 && (
                <div className="mt-1 truncate font-mono text-xs text-neutral-500">{selected.items.map((r) => r.email).join(', ')}{selected.total > selected.items.length ? ', …' : ''}</div>
              )}
            </div>
            {!locked && <Button size="sm" variant="ghost" onClick={() => void go(`/campaigns/${campaign.id}/recipients`)}>Change</Button>}
          </div>
          <div className="px-5 py-4 sm:px-6">
            <Label htmlFor="ccEmails" hint={`${ccText.split(/[,;]+/).map((v) => v.trim()).filter(Boolean).length}/10`}>CC (optional · up to 10 members)</Label>
            <Input
              id="ccEmails"
              value={ccText}
              disabled={locked}
              placeholder="manager@znsynergies.com, accounts@znsynergies.com"
              onChange={(e) => {
                const raw = e.target.value;
                setCcText(raw);
                const emails = [...new Set(raw.split(/[,;]+/).map((v) => v.trim().toLowerCase()).filter(Boolean))];
                if (emails.length > 10) { setCcError('Maximum 10 CC addresses allowed.'); return; }
                const invalid = emails.filter((v) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v));
                if (invalid.length) { setCcError(`Check email address: ${invalid[0]}`); return; }
                setCcError('');
                queue({ ccEmails: emails });
              }}
              className="mt-1"
            />
            <p className="mt-1 text-xs text-neutral-500">Separate addresses with commas or semicolons. Every CC member is copied on each individual email.</p>
            {ccError && <p className="mt-1 text-xs text-red-600">{ccError}</p>}
          </div>
          <div className="px-5 py-4 sm:px-6">
            <Label htmlFor="subject" hint={`${subject.length}/900`}>Subject</Label>
            <Input
              id="subject"
              value={subject}
              maxLength={900}
              disabled={locked}
              placeholder="Write your subject line"
              onChange={(e) => {
                setSubject(e.target.value);
                queue({ subject: e.target.value });
              }}
              className="h-11 text-[15px] font-medium"
            />
          </div>
        </div>
      </Card>

      <div>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <Label>Email body</Label>
          <div className="text-xs">{saveBadge}</div>
        </div>
        <RichTextEditor
          value={campaign.bodyHtml}
          resetKey={campaign.id}
          fieldNames={campaign.fieldNames}
          disabled={locked}
          onChange={(html) => {
            setBody(html);
            queue({ bodyHtml: html });
          }}
        />
        <div className="mt-3 flex items-start gap-2 text-xs text-neutral-500 dark:text-neutral-400">
          <Info className="mt-0.5 size-3.5 shrink-0" />
          <p>
            Write exactly what you want to send. Nothing is added automatically: no greeting, no company name, no template.
            Variables such as <code className="rounded bg-neutral-100 px-1 dark:bg-neutral-800">{'{{Company Name}}'}</code> are optional and only filled in where you type them.
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button variant="outline" icon={ArrowLeft} onClick={() => void go(`/campaigns/${campaign.id}/recipients`)}>Recipients</Button>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" icon={Eye} onClick={openPreview} disabled={!firstRecipient || (isEditorEmpty(body) && !subject)}>Preview</Button>
          <Button icon={ArrowRight} onClick={() => void go(`/campaigns/${campaign.id}/attachments`)}>Continue to attachments</Button>
        </div>
      </div>

      <Modal open={preview} onClose={() => setPreview(false)} title="Email preview" size="xl">
        {firstRecipient && <EmailPreview campaignId={campaign.id} initialRecipientId={firstRecipient.id} />}
      </Modal>
    </div>
  );
}
