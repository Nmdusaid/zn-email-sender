import * as XLSX from 'xlsx';
import { cleanEmailCell, invalidReason, isValidEmail, normalizeEmail } from './email';
import type { ColumnMap, ImportIssue, ReportRow } from './types';

export interface ParsedSheet {
  name: string;
  headers: string[];
  rows: { rowNumber: number; cells: Record<string, string> }[];
}

export interface ParsedWorkbook {
  fileName: string;
  sheets: ParsedSheet[];
}

export type ImportStatus = 'valid' | 'invalid' | 'blank' | 'duplicate';

export interface ImportRow {
  key: string;
  rowNumber: number;
  name: string;
  email: string;
  fields: Record<string, string>;
  attachmentRef: string;
  status: ImportStatus;
  reason: string;
  selected: boolean;
}

export const ACCEPTED_EXTENSIONS = ['.xlsx', '.xls', '.csv'];
export const MAX_IMPORT_BYTES = 25 * 1024 * 1024;

/** Reads the file entirely in the browser with SheetJS; nothing is uploaded at this stage. */
export async function readWorkbook(file: File): Promise<ParsedWorkbook> {
  const lower = file.name.toLowerCase();
  if (!ACCEPTED_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    throw new Error('Please choose an Excel (.xlsx, .xls) or CSV (.csv) file.');
  }
  if (file.size > MAX_IMPORT_BYTES) throw new Error('This file is larger than 25 MB. Split it into smaller files.');
  const buf = await file.arrayBuffer();
  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(buf, { type: 'array', cellDates: true, dense: true });
  } catch {
    throw new Error('This file could not be read. Make sure it is a valid Excel or CSV file and not password-protected.');
  }
  const sheets: ParsedSheet[] = [];
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    const aoa = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '', raw: false, blankrows: false });
    // Header row = first row that has at least one non-empty cell.
    const headerIdx = aoa.findIndex((r) => r.some((c) => String(c ?? '').trim() !== ''));
    if (headerIdx < 0) continue;
    const used = new Map<string, number>();
    const headers = aoa[headerIdx].map((h, i) => {
      let label = String(h ?? '').replace(/\s+/g, ' ').trim() || `Column ${i + 1}`;
      const count = used.get(label.toLowerCase()) ?? 0;
      used.set(label.toLowerCase(), count + 1);
      if (count) label = `${label} (${count + 1})`;
      return label;
    });
    const width = Math.max(headers.length, ...aoa.slice(headerIdx + 1).map((r) => r.length));
    for (let i = headers.length; i < width; i++) headers.push(`Column ${i + 1}`);
    const rows = aoa.slice(headerIdx + 1).map((r, i) => {
      const cells: Record<string, string> = {};
      headers.forEach((h, ci) => {
        const v = r[ci];
        cells[h] = v instanceof Date ? v.toLocaleDateString() : String(v ?? '').trim();
      });
      return { rowNumber: headerIdx + i + 2, cells };
    }).filter((r) => Object.values(r.cells).some((v) => v !== ''));
    sheets.push({ name, headers, rows });
  }
  if (!sheets.length) throw new Error('The file does not contain any data.');
  return { fileName: file.name, sheets };
}

const EMAIL_HEADER = /e-?mail|email\s*id|mail\s*id|e\s*mail\s*address/i;
const NAME_HEADERS: RegExp[] = [/company\s*name/i, /^company$/i, /organi[sz]ation/i, /business/i, /firm/i, /client|customer|party/i, /^name$/i, /contact\s*name|full\s*name|recipient/i, /name/i];
const ATTACH_HEADER = /attach|pdf|file|document|quote\s*file/i;

/** Guesses the email, name and attachment columns; the user can change all three. */
export function detectColumns(sheet: ParsedSheet): Omit<ColumnMap, 'sheet'> {
  const sample = sheet.rows.slice(0, 200);
  const emailScore = (h: string) => sample.filter((r) => isValidEmail(cleanEmailCell(r.cells[h]))).length;
  let emailColumn = sheet.headers.find((h) => EMAIL_HEADER.test(h) && emailScore(h) > 0) ?? '';
  if (!emailColumn) {
    let best = 0;
    for (const h of sheet.headers) {
      const s = emailScore(h);
      if (s > best) {
        best = s;
        emailColumn = h;
      }
    }
  }
  if (!emailColumn) emailColumn = sheet.headers.find((h) => EMAIL_HEADER.test(h)) ?? sheet.headers[0];
  let nameColumn: string | null = null;
  for (const re of NAME_HEADERS) {
    const hit = sheet.headers.find((h) => h !== emailColumn && re.test(h) && !EMAIL_HEADER.test(h));
    if (hit) {
      nameColumn = hit;
      break;
    }
  }
  const attachmentColumn = sheet.headers.find((h) => h !== emailColumn && h !== nameColumn && ATTACH_HEADER.test(h)) ?? null;
  return { emailColumn, nameColumn, attachmentColumn };
}

/** Applies a column mapping and classifies every row. Nothing invalid or duplicated is ever marked as sendable. */
export function buildImportRows(sheet: ParsedSheet, map: ColumnMap): ImportRow[] {
  const seen = new Map<string, number>();
  return sheet.rows.map((r) => {
    const rawEmail = r.cells[map.emailColumn] ?? '';
    const email = cleanEmailCell(rawEmail);
    const name = map.nameColumn ? r.cells[map.nameColumn] ?? '' : '';
    const base = {
      key: `${sheet.name}:${r.rowNumber}`,
      rowNumber: r.rowNumber,
      name,
      email,
      fields: r.cells,
      attachmentRef: map.attachmentColumn ? r.cells[map.attachmentColumn] ?? '' : '',
    };
    if (!email) return { ...base, status: 'blank' as const, reason: 'Blank email', selected: false };
    if (!isValidEmail(email)) return { ...base, status: 'invalid' as const, reason: invalidReason(email), selected: false };
    const norm = normalizeEmail(email);
    const first = seen.get(norm);
    if (first !== undefined) return { ...base, status: 'duplicate' as const, reason: `Duplicate of row ${first}`, selected: false };
    seen.set(norm, r.rowNumber);
    return { ...base, status: 'valid' as const, reason: '', selected: true };
  });
}

function download(wb: XLSX.WorkBook, fileName: string) {
  XLSX.writeFile(wb, fileName, { compression: true });
}

function sheetWithWidths(aoa: unknown[][], widths: number[]) {
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = widths.map((wch) => ({ wch }));
  return ws;
}

const safeName = (s: string) => s.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'campaign';

export function downloadInvalidReport(issues: ImportIssue[], baseName: string) {
  const aoa: unknown[][] = [['Excel Row', 'Name', 'Email (as written)', 'Problem']];
  for (const i of issues) aoa.push([i.rowNumber, i.name, i.email, i.reason]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheetWithWidths(aoa, [10, 32, 38, 34]), 'Invalid records');
  download(wb, `${safeName(baseName)}-invalid-records.xlsx`);
}

export function downloadCampaignReport(campaignName: string, rows: ReportRow[]) {
  const aoa: unknown[][] = [[
    'Serial Number', 'Recipient Name', 'Recipient Email', 'Email Subject', 'Sending Status',
    'Gmail Message ID', 'Error Message', 'Sending Date', 'Attachment Names',
  ]];
  for (const r of rows) {
    aoa.push([r.serial, r.name, r.email, r.subject, r.status, r.gmailMessageId, r.error, r.sentAt ? new Date(r.sentAt) : '', r.attachments]);
  }
  const ws = sheetWithWidths(aoa, [8, 30, 34, 44, 20, 22, 50, 22, 40]);
  // Format the date column.
  for (let i = 1; i < aoa.length; i++) {
    const cell = ws[XLSX.utils.encode_cell({ r: i, c: 7 })];
    // aoa_to_sheet stores Date values as serial numbers ('n') unless cellDates is set; format both cases.
    if (cell && (cell.t === 'n' || cell.t === 'd')) cell.z = 'dd-mmm-yyyy hh:mm';
  }
  ws['!autofilter'] = { ref: `A1:I${aoa.length}` };
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Sending report');
  const stamp = new Date().toISOString().slice(0, 10);
  download(wb, `${safeName(campaignName)}-report-${stamp}.xlsx`);
}
