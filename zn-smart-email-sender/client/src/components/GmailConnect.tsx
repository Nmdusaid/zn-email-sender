import { CircleAlert, CircleCheck, Mail, Plus, RefreshCw, Star, Unplug } from 'lucide-react';
import { useState } from 'react';
import { api } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { useGmail } from '../lib/session';
import { useToast } from '../lib/toast';
import type { GmailAccount, GmailStatus } from '../lib/types';
import { Alert, Badge, Button, ConfirmDialog, cx } from './ui';

/** Opens Google's sign-in. Google shows its account chooser, so any Gmail address can be added. */
export async function startGmailConnect(toast: ReturnType<typeof useToast>, loginHint?: string) {
  try {
    const { url } = await api.post<{ url: string }>('/api/gmail/connect', loginHint ? { loginHint } : {});
    window.location.assign(url);
  } catch (e) {
    toast('error', 'Could not start Gmail connection', (e as Error).message);
  }
}

function AccountRow({ a, compact, busy, onVerify, onReconnect, onDefault, onDisconnect }: {
  a: GmailAccount; compact?: boolean; busy: string;
  onVerify: () => void; onReconnect: () => void; onDefault: () => void; onDisconnect: () => void;
}) {
  return (
    <li className="flex flex-wrap items-center gap-3 py-3">
      <div className={cx('flex size-10 shrink-0 items-center justify-center rounded-xl', a.connected ? 'bg-emerald-50 text-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-400' : 'bg-amber-50 text-amber-600 dark:bg-amber-950/50 dark:text-amber-400')}>
        <Mail className="size-4.5" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate font-medium">{a.email}</span>
          {a.isDefault && <Badge tone="dark"><Star className="size-3" />Default sender</Badge>}
          {a.connected ? <Badge tone="green"><CircleCheck className="size-3" />Connected</Badge> : <Badge tone="amber"><CircleAlert className="size-3" />Needs reconnect</Badge>}
        </div>
        {!compact && (
          <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
            {a.connected ? `Authorized ${formatDateTime(a.connectedAt)} · last confirmed by Google ${formatDateTime(a.lastVerifiedAt)}` : (a.lastError ?? 'Google no longer accepts the saved authorization.')}
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {a.connected ? (
          <Button variant="outline" size="sm" icon={RefreshCw} loading={busy === `verify-${a.id}`} onClick={onVerify}>Verify</Button>
        ) : (
          <Button size="sm" icon={RefreshCw} loading={busy === `reconnect-${a.id}`} onClick={onReconnect}>Reconnect</Button>
        )}
        {!compact && a.connected && <Button variant="outline" size="sm" icon={RefreshCw} loading={busy === `reconnect-${a.id}`} onClick={onReconnect}>Reconnect</Button>}
        {!compact && !a.isDefault && <Button variant="outline" size="sm" icon={Star} loading={busy === `default-${a.id}`} onClick={onDefault}>Make default</Button>}
        {!compact && <Button variant="ghost" size="sm" icon={Unplug} onClick={onDisconnect}>Disconnect</Button>}
      </div>
    </li>
  );
}

export function GmailConnectionPanel({ compact }: { compact?: boolean }) {
  const { gmail, refresh } = useGmail();
  const toast = useToast();
  const [busy, setBusy] = useState('');
  const [removing, setRemoving] = useState<GmailAccount | null>(null);

  if (!gmail) return null;

  const connect = async (hint?: string, key = 'add') => {
    setBusy(key);
    await startGmailConnect(toast, hint);
    setBusy('');
  };
  const verify = async (a: GmailAccount) => {
    setBusy(`verify-${a.id}`);
    try {
      const r = await api.post<{ ok: boolean; error?: string; status: GmailStatus }>(`/api/gmail/accounts/${a.id}/verify`);
      if (r.ok) toast('success', 'Gmail connection verified', `Google confirmed access for ${a.email}.`);
      else toast('error', 'Gmail connection problem', r.error);
      await refresh();
    } catch (e) {
      toast('error', 'Verification failed', (e as Error).message);
    } finally {
      setBusy('');
    }
  };
  const makeDefault = async (a: GmailAccount) => {
    setBusy(`default-${a.id}`);
    try {
      await api.post(`/api/gmail/accounts/${a.id}/default`);
      toast('success', 'Default sender changed', `New campaigns will send from ${a.email}. Campaigns already started keep their sender.`);
      await refresh();
    } catch (e) {
      toast('error', 'Could not change the default', (e as Error).message);
    } finally {
      setBusy('');
    }
  };
  const disconnect = async () => {
    if (!removing) return;
    setBusy('disconnect');
    try {
      await api.post(`/api/gmail/accounts/${removing.id}/disconnect`);
      toast('success', 'Gmail disconnected', `${removing.email}: the authorization was revoked and deleted.`);
      await refresh();
      setRemoving(null);
    } catch (e) {
      toast('error', 'Could not disconnect', (e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const accounts = gmail.accounts ?? [];
  return (
    <div className="space-y-3">
      {accounts.length === 0 ? (
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex size-12 items-center justify-center rounded-2xl bg-neutral-100 text-neutral-500 dark:bg-neutral-800"><Mail className="size-5" /></div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2"><span className="font-medium">No Gmail account connected</span><Badge>Not connected</Badge></div>
            <p className="mt-0.5 text-sm text-neutral-500 dark:text-neutral-400">Connect the Gmail account(s) you want to send from. Only the “send email” permission is requested.</p>
          </div>
          <Button icon={Mail} size={compact ? 'sm' : 'md'} loading={busy === 'add'} onClick={() => connect()} disabled={!gmail.configured}>Connect Gmail</Button>
        </div>
      ) : (
        <>
          <ul className="-my-3 divide-y divide-neutral-100 dark:divide-neutral-800">
            {accounts.map((a) => (
              <AccountRow
                key={a.id}
                a={a}
                compact={compact}
                busy={busy}
                onVerify={() => verify(a)}
                onReconnect={() => connect(a.email, `reconnect-${a.id}`)}
                onDefault={() => makeDefault(a)}
                onDisconnect={() => setRemoving(a)}
              />
            ))}
          </ul>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-neutral-100 pt-3 dark:border-neutral-800">
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              {accounts.length > 1 ? 'Choose which account sends each campaign in the Email Composer. ' : ''}
              Add more Gmail or Google Workspace addresses to send from; Google will ask you to pick the account.
            </p>
            <Button variant="outline" size="sm" icon={Plus} loading={busy === 'add'} onClick={() => connect()} disabled={!gmail.configured}>Add another Gmail account</Button>
          </div>
        </>
      )}
      {!gmail.configured && (
        <Alert tone="warning" icon={CircleAlert} title="Google OAuth is not configured on the server">
          Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URI in the server's .env file, then restart it. See the README for the Google Cloud Console steps.
        </Alert>
      )}
      <ConfirmDialog
        open={Boolean(removing)}
        onClose={() => setRemoving(null)}
        onConfirm={disconnect}
        loading={busy === 'disconnect'}
        danger
        title="Disconnect this Gmail account?"
        confirmLabel="Disconnect"
        message={<>The authorization for <b>{removing?.email}</b> will be revoked at Google and deleted from this server. Campaign history is kept. Draft campaigns that used it will switch to the default sender. You can connect it again at any time.</>}
      />
    </div>
  );
}
