import {
  ArrowRight, SquareCheck, Download, FileSpreadsheet, RefreshCw, Search, Square, Trash2, TriangleAlert, Upload, Users, X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { CampaignShell } from '../components/CampaignShell';
import {
  Alert, Badge, Button, Card, CardHeader, Checkbox, ConfirmDialog, cx, EmptyState, IconButton, Input, Label, LoadingBlock, Pagination, Select, Table, Tabs, Td, Th,
} from '../components/ui';
import { api, qs } from '../lib/api';
import {
  ACCEPTED_EXTENSIONS, buildImportRows, detectColumns, downloadInvalidReport, readWorkbook, type ImportRow, type ImportStatus, type ParsedWorkbook,
} from '../lib/excel';
import { plural } from '../lib/format';
import { navigate } from '../lib/router';
import { useToast } from '../lib/toast';
import type { CampaignDetail, ColumnMap, ImportIssue, RecipientPage } from '../lib/types';

export function RecipientsPage({ id }: { id: number }) {
  return (
    <CampaignShell id={id} step="recipients">
      {(c, reload) => <RecipientsBody campaign={c} reload={reload} />}
    </CampaignShell>
  );
}

function RecipientsBody({ campaign, reload }: { campaign: CampaignDetail; reload: () => Promise<CampaignDetail | null> }) {
  const [importing, setImporting] = useState(campaign.recipientCount === 0 && campaign.status === 'draft');
  if (importing) {
    return <ImportPanel campaign={campaign} hasExisting={campaign.recipientCount > 0} onCancel={() => setImporting(false)} onSaved={async () => { await reload(); setImporting(false); }} />;
  }
  return <SavedRecipients campaign={campaign} reload={reload} onReplace={() => setImporting(true)} />;
}

// ---------------------------------------------------------------- import (local, before saving)

function Dropzone({ onFile, busy }: { onFile: (f: File) => void; busy: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    const f = e.dataTransfer.files[0];
    if (f) onFile(f);
  };
  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
      className={cx('flex flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-14 text-center transition-colors', over ? 'border-neutral-900 bg-neutral-50 dark:border-white dark:bg-neutral-800/40' : 'border-neutral-300 dark:border-neutral-700')}
    >
      <div className="mb-4 flex size-14 items-center justify-center rounded-2xl bg-neutral-100 dark:bg-neutral-800">
        <FileSpreadsheet className="size-6" />
      </div>
      <p className="text-base font-medium">Drag and drop your Excel file here</p>
      <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">.xlsx, .xls or .csv · read on your computer, nothing is sent until you save</p>
      <Button className="mt-5" icon={Upload} loading={busy} onClick={() => input.current?.click()}>Browse files</Button>
      <input
        ref={input}
        type="file"
        accept={`${ACCEPTED_EXTENSIONS.join(',')},application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv`}
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onFile(f);
          e.target.value = '';
        }}
      />
    </div>
  );
}

const PAGE = 100;

function ImportPanel({ campaign, hasExisting, onCancel, onSaved }: { campaign: CampaignDetail; hasExisting: boolean; onCancel: () => void; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const [wb, setWb] = useState<ParsedWorkbook | null>(null);
  const [sheetName, setSheetName] = useState('');
  const [map, setMap] = useState<ColumnMap | null>(null);
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [tab, setTab] = useState<'all' | ImportStatus>('all');
  const [offset, setOffset] = useState(0);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [removed, setRemoved] = useState<Set<string>>(new Set());

  const sheet = wb?.sheets.find((s) => s.name === sheetName) ?? null;

  const onFile = async (f: File) => {
    setReading(true);
    try {
      const parsed = await readWorkbook(f);
      setWb(parsed);
      const first = parsed.sheets[0];
      setSheetName(first.name);
      setMap({ sheet: first.name, ...detectColumns(first) });
      setRemoved(new Set());
      setTab('all');
      setOffset(0);
    } catch (e) {
      toast('error', 'Could not read the file', (e as Error).message);
    } finally {
      setReading(false);
    }
  };

  // Re-classify rows whenever the sheet or mapping changes.
  useEffect(() => {
    if (!sheet || !map) return;
    setRows(buildImportRows(sheet, map));
    setOffset(0);
  }, [sheet, map]);

  const visibleRows = useMemo(() => rows.filter((r) => !removed.has(r.key)), [rows, removed]);
  const counts = useMemo(() => {
    const c = { all: visibleRows.length, valid: 0, invalid: 0, duplicate: 0, blank: 0, selected: 0 };
    for (const r of visibleRows) {
      c[r.status] += 1;
      if (r.status === 'valid' && r.selected) c.selected += 1;
    }
    return c;
  }, [visibleRows]);
  const filtered = tab === 'all' ? visibleRows : visibleRows.filter((r) => r.status === tab);
  const issues: ImportIssue[] = visibleRows.filter((r) => r.status !== 'valid').map((r) => ({ rowNumber: r.rowNumber, name: r.name, email: r.email, reason: r.reason }));

  const toggle = (key: string, v: boolean) => setRows((rs) => rs.map((r) => (r.key === key && r.status === 'valid' ? { ...r, selected: v } : r)));
  const setAll = (v: boolean) => setRows((rs) => rs.map((r) => (r.status === 'valid' && !removed.has(r.key) ? { ...r, selected: v } : r)));

  const save = async () => {
    if (!map || !wb) return;
    setSaving(true);
    try {
      const valid = visibleRows.filter((r) => r.status === 'valid');
      const res = await api.put<{ accepted: number; rejected: { rowNumber: number; email: string; reason: string }[] }>(`/api/campaigns/${campaign.id}/recipients`, {
        sourceFileName: wb.fileName,
        columnMap: map,
        importIssues: issues,
        recipients: valid.map((r) => ({ rowNumber: r.rowNumber, name: r.name, email: r.email, fields: r.fields, attachmentRef: r.attachmentRef || undefined, selected: r.selected })),
      });
      if (res.rejected.length) toast('warning', `${res.rejected.length} rows were rejected by the server`, res.rejected.slice(0, 3).map((x) => `${x.email}: ${x.reason}`).join('; '));
      toast('success', `${plural(res.accepted, 'recipient')} saved`, 'Next: write your email.');
      await onSaved();
    } catch (e) {
      toast('error', 'Could not save recipients', (e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  if (!wb) {
    return (
      <Card>
        <CardHeader
          icon={Users}
          title={hasExisting ? 'Upload a replacement list' : 'Upload your recipient list'}
          description="Your file can have any columns in any order. You'll confirm which column holds the email address."
          action={hasExisting && <Button variant="outline" icon={X} onClick={onCancel}>Keep current list</Button>}
        />
        <Dropzone onFile={onFile} busy={reading} />
        <div className="mt-5 overflow-hidden rounded-xl border border-neutral-200 text-sm dark:border-neutral-800">
          <div className="border-b border-neutral-200 bg-neutral-50 px-4 py-2 text-xs font-medium text-neutral-500 dark:border-neutral-800 dark:bg-neutral-900">Example layout</div>
          <table className="w-full">
            <thead><tr className="text-left text-xs text-neutral-500"><th className="px-4 py-2 font-medium">Company Name</th><th className="px-4 py-2 font-medium">Email</th></tr></thead>
            <tbody className="font-mono text-[13px]">
              <tr><td className="px-4 py-1.5">ABC Logistics</td><td className="px-4 py-1.5">abc@gmail.com</td></tr>
              <tr><td className="px-4 py-1.5">XYZ Exports</td><td className="px-4 py-1.5">xyz@gmail.com</td></tr>
            </tbody>
          </table>
        </div>
      </Card>
    );
  }

  const columnOptions = sheet?.headers ?? [];
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader
          icon={FileSpreadsheet}
          title={wb.fileName}
          description={`${plural(sheet?.rows.length ?? 0, 'data row')} found${wb.sheets.length > 1 ? ` in sheet “${sheetName}”` : ''}. Check the column mapping below.`}
          action={
            <>
              <Button variant="outline" icon={RefreshCw} onClick={() => setWb(null)}>Choose another file</Button>
              {hasExisting && <Button variant="ghost" onClick={onCancel}>Cancel</Button>}
            </>
          }
        />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {wb.sheets.length > 1 && (
            <div>
              <Label htmlFor="sheet">Sheet</Label>
              <Select id="sheet" value={sheetName} onChange={(e) => {
                const s = wb.sheets.find((x) => x.name === e.target.value)!;
                setSheetName(s.name);
                setMap({ sheet: s.name, ...detectColumns(s) });
                setRemoved(new Set());
              }}>
                {wb.sheets.map((s) => <option key={s.name} value={s.name}>{s.name} ({s.rows.length})</option>)}
              </Select>
            </div>
          )}
          <div>
            <Label htmlFor="emailCol" hint="Required">Email column</Label>
            <Select id="emailCol" value={map?.emailColumn ?? ''} onChange={(e) => setMap((m) => m && { ...m, emailColumn: e.target.value })}>
              {columnOptions.map((h) => <option key={h} value={h}>{h}</option>)}
            </Select>
          </div>
          <div>
            <Label htmlFor="nameCol" hint="Optional">Name column</Label>
            <Select id="nameCol" value={map?.nameColumn ?? ''} onChange={(e) => setMap((m) => m && { ...m, nameColumn: e.target.value || null })}>
              <option value="">— None —</option>
              {columnOptions.filter((h) => h !== map?.emailColumn).map((h) => <option key={h} value={h}>{h}</option>)}
            </Select>
          </div>
          <div>
            <Label htmlFor="attCol" hint="Optional · advanced">Per-recipient PDF column</Label>
            <Select id="attCol" value={map?.attachmentColumn ?? ''} onChange={(e) => setMap((m) => m && { ...m, attachmentColumn: e.target.value || null })}>
              <option value="">— None —</option>
              {columnOptions.filter((h) => h !== map?.emailColumn).map((h) => <option key={h} value={h}>{h}</option>)}
            </Select>
          </div>
        </div>
        <p className="mt-3 text-xs text-neutral-500 dark:text-neutral-400">
          The name is only used where you type a variable such as {'{{'}{map?.nameColumn ?? 'Company Name'}{'}}'} in your email. It is never inserted automatically.
        </p>

        <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-5">
          {([
            ['Total rows', counts.all, ''],
            ['Valid', counts.valid, 'text-emerald-600 dark:text-emerald-400'],
            ['Invalid', counts.invalid, counts.invalid ? 'text-red-600 dark:text-red-400' : ''],
            ['Duplicates', counts.duplicate, counts.duplicate ? 'text-amber-600 dark:text-amber-400' : ''],
            ['Blank email', counts.blank, counts.blank ? 'text-amber-600 dark:text-amber-400' : ''],
          ] as const).map(([label, n, tone]) => (
            <div key={label} className="rounded-xl border border-neutral-200 p-3 dark:border-neutral-800">
              <div className="text-xs text-neutral-500">{label}</div>
              <div className={cx('mt-1 text-xl font-semibold tabular-nums', tone)}>{n.toLocaleString()}</div>
            </div>
          ))}
        </div>
        {counts.invalid + counts.duplicate + counts.blank > 0 && (
          <div className="mt-4">
            <Alert
              tone="warning"
              icon={TriangleAlert}
              title={`${plural(counts.invalid + counts.duplicate + counts.blank, 'row')} will not be sent`}
              action={<Button size="sm" variant="outline" icon={Download} onClick={() => downloadInvalidReport(issues, `${campaign.name}`)}>Download invalid records</Button>}
            >
              Invalid, duplicate and blank addresses are excluded automatically and never sent. Fix them in Excel and upload again if needed.
            </Alert>
          </div>
        )}
      </Card>

      <Card>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <Tabs
            value={tab}
            onChange={(v) => { setTab(v); setOffset(0); }}
            items={[
              { value: 'all', label: 'All', count: counts.all },
              { value: 'valid', label: 'Valid', count: counts.valid },
              { value: 'invalid', label: 'Invalid', count: counts.invalid },
              { value: 'duplicate', label: 'Duplicates', count: counts.duplicate },
              { value: 'blank', label: 'Blank', count: counts.blank },
            ]}
          />
          <div className="flex gap-2">
            <Button variant="outline" size="sm" icon={SquareCheck} onClick={() => setAll(true)}>Select all valid</Button>
            <Button variant="outline" size="sm" icon={Square} onClick={() => setAll(false)}>Deselect all</Button>
          </div>
        </div>
        <Table>
          <thead>
            <tr><Th className="w-10" /><Th>Row</Th><Th>Name</Th><Th>Email</Th>{map?.attachmentColumn && <Th>PDF</Th>}<Th>Check</Th><Th className="w-10" /></tr>
          </thead>
          <tbody>
            {filtered.slice(offset, offset + PAGE).map((r) => (
              <tr key={r.key} className={cx(r.status !== 'valid' && 'bg-neutral-50/70 dark:bg-neutral-900/40')}>
                <Td><Checkbox checked={r.status === 'valid' && r.selected} disabled={r.status !== 'valid'} onChange={(v) => toggle(r.key, v)} label={`Select ${r.email}`} /></Td>
                <Td className="text-neutral-500 tabular-nums">{r.rowNumber}</Td>
                <Td className="max-w-[220px] truncate">{r.name || <span className="text-neutral-400">—</span>}</Td>
                <Td className="max-w-[280px] truncate font-mono text-[13px]">{r.email || <span className="text-neutral-400">(blank)</span>}</Td>
                {map?.attachmentColumn && <Td className="max-w-[180px] truncate text-xs">{r.attachmentRef || '—'}</Td>}
                <Td>
                  {r.status === 'valid' ? <Badge tone="green">Valid</Badge> : <Badge tone={r.status === 'invalid' ? 'red' : 'amber'}>{r.reason}</Badge>}
                </Td>
                <Td><IconButton icon={X} label="Remove row" onClick={() => setRemoved((s) => new Set(s).add(r.key))} /></Td>
              </tr>
            ))}
            {filtered.length === 0 && <tr><Td colSpan={7} className="py-10 text-center text-neutral-500">No rows in this view.</Td></tr>}
          </tbody>
        </Table>
        <Pagination total={filtered.length} limit={PAGE} offset={offset} onChange={setOffset} />
      </Card>

      <div className="sticky bottom-4 z-10 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-neutral-200 bg-white/95 p-4 shadow-lg backdrop-blur dark:border-neutral-800 dark:bg-neutral-900/95">
        <p className="text-sm"><b className="tabular-nums">{counts.selected.toLocaleString()}</b> of {counts.valid.toLocaleString()} valid recipients selected{hasExisting && ' · saving replaces the current list'}</p>
        <Button size="lg" icon={ArrowRight} loading={saving} disabled={counts.valid === 0} onClick={save}>Save recipients</Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- saved list (server)

function SavedRecipients({ campaign, reload, onReplace }: { campaign: CampaignDetail; reload: () => Promise<CampaignDetail | null>; onReplace: () => void }) {
  const toast = useToast();
  const locked = campaign.status !== 'draft';
  const [page, setPage] = useState<RecipientPage | null>(null);
  const [offset, setOffset] = useState(0);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<{ id: number; email: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setPage(await api.get<RecipientPage>(`/api/campaigns/${campaign.id}/recipients${qs({ limit: PAGE, offset, search: query })}`));
    } catch (e) {
      toast('error', 'Could not load recipients', (e as Error).message);
    }
  }, [campaign.id, offset, query, toast]);
  useEffect(() => void load(), [load]);
  useEffect(() => {
    const t = setTimeout(() => { setQuery(search.trim()); setOffset(0); }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const select = async (body: object) => {
    setBusy(true);
    try {
      await api.post(`/api/campaigns/${campaign.id}/recipients/selection`, body);
      await load();
    } catch (e) {
      toast('error', 'Could not update selection', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!confirmDelete) return;
    try {
      await api.del(`/api/campaigns/${campaign.id}/recipients/${confirmDelete.id}`);
      setConfirmDelete(null);
      await Promise.all([load(), reload()]);
    } catch (e) {
      toast('error', 'Could not remove recipient', (e as Error).message);
    }
  };

  const issues = campaign.importIssues ?? [];
  if (!page) return <LoadingBlock />;
  const pageAllSelected = page.items.length > 0 && page.items.every((r) => r.selected);

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader
          icon={Users}
          title={`${plural(page.selectedTotal, 'recipient')} selected`}
          description={<>{plural(campaign.recipientCount, 'valid address', 'valid addresses')} imported{campaign.sourceFileName ? <> from <b>{campaign.sourceFileName}</b></> : null}. Each selected recipient gets their own separate email.</>}
          action={
            !locked && (
              <>
                {issues.length > 0 && <Button variant="outline" icon={Download} onClick={() => downloadInvalidReport(issues, campaign.name)}>Invalid records ({issues.length})</Button>}
                <Button variant="outline" icon={Upload} onClick={onReplace}>Upload another file</Button>
              </>
            )
          }
        />
        {campaign.columnMap && (
          <div className="flex flex-wrap gap-2 text-xs">
            <Badge>Email: {campaign.columnMap.emailColumn}</Badge>
            <Badge>Name: {campaign.columnMap.nameColumn ?? 'none'}</Badge>
            {campaign.columnMap.attachmentColumn && <Badge tone="blue">PDF column: {campaign.columnMap.attachmentColumn}</Badge>}
          </div>
        )}
      </Card>

      <Card>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="relative w-full max-w-xs">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-neutral-400" />
            <Input className="pl-9" placeholder="Search name or email" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search recipients" />
          </div>
          {!locked && (
            <div className="flex gap-2">
              <Button variant="outline" size="sm" icon={SquareCheck} disabled={busy} onClick={() => select({ all: true, selected: true })}>Select all</Button>
              <Button variant="outline" size="sm" icon={Square} disabled={busy} onClick={() => select({ all: true, selected: false })}>Deselect all</Button>
            </div>
          )}
        </div>
        {page.total === 0 ? (
          <EmptyState icon={Users} title={query ? 'No matches' : 'No recipients'} />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th className="w-10">
                  {!locked && <Checkbox checked={pageAllSelected} indeterminate={!pageAllSelected && page.items.some((r) => r.selected)} onChange={(v) => select({ ids: page.items.map((r) => r.id), selected: v })} label="Select page" />}
                </Th>
                <Th>Row</Th><Th>Name</Th><Th>Email</Th>{campaign.columnMap?.attachmentColumn && <Th>PDF</Th>}<Th className="w-10" />
              </tr>
            </thead>
            <tbody>
              {page.items.map((r) => (
                <tr key={r.id} className={cx(!r.selected && 'opacity-55')}>
                  <Td><Checkbox checked={r.selected} disabled={locked || busy} onChange={(v) => select({ ids: [r.id], selected: v })} label={`Select ${r.email}`} /></Td>
                  <Td className="text-neutral-500 tabular-nums">{r.rowNumber ?? '—'}</Td>
                  <Td className="max-w-[240px] truncate">{r.name || <span className="text-neutral-400">—</span>}</Td>
                  <Td className="max-w-[300px] truncate font-mono text-[13px]">{r.email}</Td>
                  {campaign.columnMap?.attachmentColumn && <Td className="max-w-[180px] truncate text-xs">{r.attachmentRef ?? '—'}</Td>}
                  <Td>{!locked && <IconButton icon={Trash2} label="Remove recipient" onClick={() => setConfirmDelete({ id: r.id, email: r.email })} />}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        <Pagination total={page.total} limit={PAGE} offset={offset} onChange={setOffset} />
      </Card>

      {!locked && (
        <div className="flex justify-end">
          <Button size="lg" icon={ArrowRight} disabled={page.selectedTotal === 0} onClick={() => navigate(`/campaigns/${campaign.id}/compose`)}>Continue to email</Button>
        </div>
      )}
      <ConfirmDialog
        open={Boolean(confirmDelete)}
        onClose={() => setConfirmDelete(null)}
        onConfirm={remove}
        danger
        title="Remove recipient?"
        confirmLabel="Remove"
        message={<>Remove <b>{confirmDelete?.email}</b> from this campaign? To only skip them, untick the checkbox instead.</>}
      />
    </div>
  );
}
