import { ChevronLeft, ChevronRight, FileText, Monitor, Search, Smartphone, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, qs } from '../lib/api';
import { formatBytes } from '../lib/format';
import type { RecipientPage, RecipientPreview } from '../lib/types';
import { Alert, Badge, cx, IconButton, Input, LoadingBlock } from './ui';

/** Renders exactly what one recipient will receive. The iframe is sandboxed: no scripts can run. */
export function EmailFrame({ html, mobile }: { html: string; mobile?: boolean }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(360);
  const resize = () => {
    const doc = ref.current?.contentDocument;
    if (doc?.body) setHeight(Math.max(240, Math.min(4000, doc.documentElement.scrollHeight + 8)));
  };
  return (
    <div className={cx('mx-auto overflow-hidden rounded-xl border border-neutral-200 bg-white transition-[max-width] duration-200 dark:border-neutral-700', mobile ? 'max-w-[390px]' : 'max-w-full')}>
      <iframe
        ref={ref}
        title="Email preview"
        sandbox="allow-same-origin allow-popups"
        srcDoc={html.replace('<head>', '<head><base target="_blank"><style>body{margin:16px 20px;}</style>')}
        onLoad={resize}
        style={{ height }}
        className="block w-full bg-white"
      />
    </div>
  );
}

export function EmailPreview({ campaignId, initialRecipientId }: { campaignId: number; initialRecipientId?: number }) {
  const [index, setIndex] = useState(0);
  const [total, setTotal] = useState(0);
  const [recipientId, setRecipientId] = useState<number | undefined>(initialRecipientId);
  const [data, setData] = useState<RecipientPreview | null>(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [mobile, setMobile] = useState(false);

  // Resolve the recipient at the current index among selected recipients (or the search result).
  useEffect(() => {
    let alive = true;
    api
      .get<RecipientPage>(`/api/campaigns/${campaignId}/recipients${qs({ selectedOnly: 1, limit: 1, offset: index, search: search.trim() })}`)
      .then((p) => {
        if (!alive) return;
        setTotal(p.total);
        setRecipientId(p.items[0]?.id);
        if (!p.items[0]) setData(null);
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [campaignId, index, search]);

  useEffect(() => {
    if (!recipientId) return;
    let alive = true;
    api
      .get<RecipientPreview>(`/api/campaigns/${campaignId}/preview/${recipientId}`)
      .then((d) => alive && (setData(d), setError('')))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [campaignId, recipientId]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-neutral-400" />
          <Input className="h-9 pl-9" placeholder="Find a recipient" value={search} onChange={(e) => { setSearch(e.target.value); setIndex(0); }} aria-label="Find recipient to preview" />
        </div>
        <div className="flex items-center gap-1">
          <IconButton icon={Monitor} label="Desktop width" onClick={() => setMobile(false)} className={cx(!mobile && 'bg-neutral-100 dark:bg-neutral-800')} />
          <IconButton icon={Smartphone} label="Phone width" onClick={() => setMobile(true)} className={cx(mobile && 'bg-neutral-100 dark:bg-neutral-800')} />
          <span className="mx-2 text-sm text-neutral-500 tabular-nums">{total ? `${index + 1} / ${total.toLocaleString()}` : '0 / 0'}</span>
          <IconButton icon={ChevronLeft} label="Previous recipient" disabled={index <= 0} onClick={() => setIndex((i) => Math.max(0, i - 1))} />
          <IconButton icon={ChevronRight} label="Next recipient" disabled={index >= total - 1} onClick={() => setIndex((i) => i + 1)} />
        </div>
      </div>
      {error && <Alert tone="error">{error}</Alert>}
      {!data ? (
        total === 0 && !error ? <p className="py-10 text-center text-sm text-neutral-500">No matching selected recipients.</p> : <LoadingBlock label="Rendering preview…" />
      ) : (
        <div className="space-y-4">
          <dl className="grid gap-x-4 gap-y-1.5 rounded-xl border border-neutral-200 p-4 text-sm sm:grid-cols-[80px_1fr] dark:border-neutral-800">
            <dt className="text-neutral-500">From</dt><dd className="truncate">{data.from ?? <span className="text-amber-600">Gmail not connected</span>}</dd>
            <dt className="text-neutral-500">To</dt><dd className="truncate font-medium">{data.to}</dd>
            <dt className="text-neutral-500">Subject</dt><dd className="font-medium break-words">{data.subject || <span className="text-red-600">(empty subject)</span>}</dd>
            <dt className="text-neutral-500">Attachments</dt>
            <dd className="flex flex-wrap gap-1.5">
              {data.attachments.length === 0 && data.missingAttachments.length === 0 && <span className="text-neutral-500">None</span>}
              {data.attachments.map((a) => <Badge key={a.id}><FileText className="size-3" />{a.name} · {formatBytes(a.size)}</Badge>)}
              {data.missingAttachments.map((m) => <Badge key={m} tone="red"><TriangleAlert className="size-3" />{m} (not uploaded)</Badge>)}
            </dd>
          </dl>
          <EmailFrame html={data.html} mobile={mobile} />
        </div>
      )}
    </div>
  );
}
