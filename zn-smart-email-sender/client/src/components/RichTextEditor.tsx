import {
  AlignCenter, AlignLeft, AlignRight, Bold, Braces, CodeXml, Eraser, Italic, Link2, List, ListOrdered, Minus, Quote, Redo2,
  RemoveFormatting, Strikethrough, Underline, Undo2, Unlink, type LucideIcon,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { Button, ConfirmDialog, cx, Input, Label, Modal } from './ui';

const ALLOWED = new Set(['P', 'BR', 'DIV', 'SPAN', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'DEL', 'SUB', 'SUP', 'UL', 'OL', 'LI', 'A', 'H1', 'H2', 'H3', 'H4', 'BLOCKQUOTE', 'HR', 'PRE', 'CODE', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TD', 'TH', 'IMG', 'FONT']);
const DROP = new Set(['SCRIPT', 'STYLE', 'META', 'LINK', 'TITLE', 'HEAD', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'XML', 'TEMPLATE', 'NOSCRIPT', 'FORM', 'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA']);
const KEEP_STYLE = /^(color|background-color|font-weight|font-style|text-decoration|text-align)$/i;

/** Cleans pasted HTML (Word, Google Docs, websites). The server sanitizes again before saving. */
export function cleanPastedHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const walk = (node: Element) => {
    for (const child of Array.from(node.children)) {
      const tag = child.tagName.toUpperCase();
      if (DROP.has(tag) || tag.includes(':')) {
        child.remove();
        continue;
      }
      walk(child);
      if (!ALLOWED.has(tag)) {
        child.replaceWith(...Array.from(child.childNodes));
        continue;
      }
      for (const attr of Array.from(child.attributes)) {
        const n = attr.name.toLowerCase();
        if (n === 'href' && tag === 'A') {
          if (!/^(https?:|mailto:|tel:)/i.test(attr.value.trim())) child.removeAttribute('href');
        } else if (n === 'src' && tag === 'IMG') {
          if (!/^https:/i.test(attr.value.trim())) child.remove();
        } else if (n === 'style') {
          const kept = attr.value.split(';').map((d) => d.trim()).filter((d) => KEEP_STYLE.test(d.split(':')[0]?.trim() ?? '') && !/url\(|expression/i.test(d));
          if (kept.length) child.setAttribute('style', kept.join('; '));
          else child.removeAttribute('style');
        } else if (!['colspan', 'rowspan', 'alt', 'width', 'height'].includes(n)) {
          child.removeAttribute(attr.name);
        }
      }
    }
  };
  walk(doc.body);
  return doc.body.innerHTML.replace(/<!--[\s\S]*?-->/g, '');
}

function escapeHtml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function textToHtml(text: string) {
  return text
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

export function isEditorEmpty(html: string) {
  return !html.replace(/<br\s*\/?>/gi, '').replace(/<(p|div)>\s*<\/\1>/gi, '').replace(/&nbsp;/g, '').replace(/<[^>]+>/g, '').trim() && !/<img/i.test(html);
}

interface Props {
  value: string;
  onChange: (html: string) => void;
  fieldNames: string[];
  disabled?: boolean;
  resetKey?: unknown;
}

export function RichTextEditor({ value, onChange, fieldNames, disabled, resetKey }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const savedRange = useRef<Range | null>(null);
  const [active, setActive] = useState<Record<string, boolean>>({});
  const [block, setBlock] = useState('p');
  const [sourceMode, setSourceMode] = useState(false);
  const [source, setSource] = useState('');
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const [linkText, setLinkText] = useState('');
  const [varsOpen, setVarsOpen] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [plainPaste, setPlainPaste] = useState(false);

  // Uncontrolled content: only written into the DOM on mount or when resetKey changes.
  useEffect(() => {
    if (ref.current) ref.current.innerHTML = value;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey]);

  const emit = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    let html = el.innerHTML;
    if (isEditorEmpty(html)) {
      html = '';
      if (el.innerHTML !== '') el.innerHTML = '';
    }
    onChange(html);
  }, [onChange]);

  const refreshState = useCallback(() => {
    const sel = document.getSelection();
    if (!ref.current || !sel || !sel.anchorNode || !ref.current.contains(sel.anchorNode)) return;
    const q = (c: string) => {
      try {
        return document.queryCommandState(c);
      } catch {
        return false;
      }
    };
    setActive({
      bold: q('bold'), italic: q('italic'), underline: q('underline'), strikeThrough: q('strikeThrough'),
      insertUnorderedList: q('insertUnorderedList'), insertOrderedList: q('insertOrderedList'),
      justifyCenter: q('justifyCenter'), justifyRight: q('justifyRight'),
    });
    try {
      setBlock(String(document.queryCommandValue('formatBlock') || 'p').toLowerCase().replace(/[<>]/g, '') || 'p');
    } catch {
      setBlock('p');
    }
  }, []);

  useEffect(() => {
    document.addEventListener('selectionchange', refreshState);
    return () => document.removeEventListener('selectionchange', refreshState);
  }, [refreshState]);

  const focus = () => ref.current?.focus();
  const exec = (cmd: string, arg?: string) => {
    if (disabled) return;
    focus();
    restoreSelection();
    document.execCommand(cmd, false, arg);
    emit();
    refreshState();
  };

  const saveSelection = () => {
    const sel = document.getSelection();
    if (sel && sel.rangeCount && ref.current?.contains(sel.anchorNode)) savedRange.current = sel.getRangeAt(0).cloneRange();
  };
  const restoreSelection = () => {
    const r = savedRange.current;
    if (!r) return;
    const sel = document.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(r);
    savedRange.current = null;
  };

  const openLink = () => {
    saveSelection();
    const sel = document.getSelection();
    const anchor = sel?.anchorNode?.parentElement?.closest('a');
    setLinkUrl(anchor?.getAttribute('href') ?? 'https://');
    setLinkText(sel?.toString() ?? '');
    setLinkOpen(true);
  };

  const applyLink = () => {
    let url = linkUrl.trim();
    if (!url || url === 'https://') return setLinkOpen(false);
    if (!/^(https?:|mailto:|tel:)/i.test(url)) url = url.includes('@') && !url.includes('/') ? `mailto:${url}` : `https://${url}`;
    setLinkOpen(false);
    focus();
    restoreSelection();
    const sel = document.getSelection();
    if (sel && !sel.isCollapsed) {
      document.execCommand('createLink', false, url);
    } else {
      const label = escapeHtml(linkText.trim() || url);
      document.execCommand('insertHTML', false, `<a href="${escapeHtml(url).replace(/"/g, '&quot;')}">${label}</a>&nbsp;`);
    }
    emit();
  };

  const insertVariable = (name: string) => {
    setVarsOpen(false);
    focus();
    restoreSelection();
    document.execCommand('insertText', false, `{{${name}}}`);
    emit();
  };

  const onPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const html = e.clipboardData.getData('text/html');
    const text = e.clipboardData.getData('text/plain');
    e.preventDefault();
    if (html && !plainPaste) document.execCommand('insertHTML', false, cleanPastedHtml(html));
    else document.execCommand('insertHTML', false, textToHtml(text));
    emit();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openLink();
    }
  };

  const toggleSource = () => {
    if (!sourceMode) {
      setSource(ref.current?.innerHTML ?? '');
      setSourceMode(true);
    } else {
      setSourceMode(false);
      requestAnimationFrame(() => {
        if (ref.current) ref.current.innerHTML = source;
        onChange(isEditorEmpty(source) ? '' : source);
      });
    }
  };

  const clearAll = () => {
    setClearOpen(false);
    setSource('');
    if (sourceMode) setSourceMode(false);
    const el = ref.current;
    if (el) {
      el.focus();
      // selectAll + delete keeps the browser's undo history, so Ctrl+Z can bring the text back.
      document.execCommand('selectAll');
      document.execCommand('delete');
      if (!isEditorEmpty(el.innerHTML)) el.innerHTML = '';
    }
    onChange('');
  };

  const Tool = ({ icon: Icon, label, cmd, arg, on, onClick }: { icon: LucideIcon; label: string; cmd?: string; arg?: string; on?: boolean; onClick?: () => void }) => (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={on}
      disabled={disabled || (sourceMode && cmd !== undefined)}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => (onClick ? onClick() : cmd && exec(cmd, arg))}
      className={cx(
        'inline-flex size-8 items-center justify-center rounded-md transition-colors disabled:opacity-40',
        on ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-900' : 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900 dark:text-neutral-300 dark:hover:bg-neutral-800 dark:hover:text-white',
      )}
    >
      <Icon className="size-4" />
    </button>
  );
  const Sep = () => <span className="mx-1 h-5 w-px bg-neutral-200 dark:bg-neutral-700" />;

  return (
    <div className={cx('overflow-hidden rounded-xl border border-neutral-300 bg-white focus-within:border-neutral-900 focus-within:ring-2 focus-within:ring-neutral-900/10 dark:border-neutral-700 dark:bg-neutral-950 dark:focus-within:border-neutral-300', disabled && 'opacity-70')}>
      <div className="sticky top-14 z-10 flex flex-wrap items-center gap-0.5 border-b border-neutral-200 bg-neutral-50/95 px-2 py-1.5 backdrop-blur lg:top-0 dark:border-neutral-800 dark:bg-neutral-900/95">
        <Tool icon={Undo2} label="Undo (Ctrl+Z)" cmd="undo" />
        <Tool icon={Redo2} label="Redo (Ctrl+Y)" cmd="redo" />
        <Sep />
        <select
          aria-label="Paragraph style"
          disabled={disabled || sourceMode}
          value={['h2', 'h3', 'blockquote'].includes(block) ? block : 'p'}
          onMouseDown={saveSelection}
          onChange={(e) => exec('formatBlock', e.target.value === 'p' ? 'P' : e.target.value.toUpperCase())}
          className="h-8 rounded-md border-0 bg-transparent px-2 text-sm text-neutral-700 hover:bg-neutral-100 focus:ring-0 dark:text-neutral-200 dark:hover:bg-neutral-800"
        >
          <option value="p">Paragraph</option>
          <option value="h2">Heading</option>
          <option value="h3">Subheading</option>
          <option value="blockquote">Quote</option>
        </select>
        <Sep />
        <Tool icon={Bold} label="Bold (Ctrl+B)" cmd="bold" on={active.bold} />
        <Tool icon={Italic} label="Italic (Ctrl+I)" cmd="italic" on={active.italic} />
        <Tool icon={Underline} label="Underline (Ctrl+U)" cmd="underline" on={active.underline} />
        <Tool icon={Strikethrough} label="Strikethrough" cmd="strikeThrough" on={active.strikeThrough} />
        <Sep />
        <Tool icon={List} label="Bullet list" cmd="insertUnorderedList" on={active.insertUnorderedList} />
        <Tool icon={ListOrdered} label="Numbered list" cmd="insertOrderedList" on={active.insertOrderedList} />
        <Tool icon={Quote} label="Quote" cmd="formatBlock" arg="BLOCKQUOTE" on={block === 'blockquote'} />
        <Tool icon={Minus} label="Horizontal line" cmd="insertHorizontalRule" />
        <Sep />
        <Tool icon={AlignLeft} label="Align left" cmd="justifyLeft" />
        <Tool icon={AlignCenter} label="Align center" cmd="justifyCenter" on={active.justifyCenter} />
        <Tool icon={AlignRight} label="Align right" cmd="justifyRight" on={active.justifyRight} />
        <Sep />
        <Tool icon={Link2} label="Insert link (Ctrl+K)" onClick={openLink} cmd="link" />
        <Tool icon={Unlink} label="Remove link" cmd="unlink" />
        <Tool icon={RemoveFormatting} label="Clear formatting" cmd="removeFormat" />
        <Sep />
        <div className="relative">
          <button
            type="button"
            disabled={disabled || sourceMode}
            onMouseDown={(e) => {
              e.preventDefault();
              saveSelection();
            }}
            onClick={() => setVarsOpen((v) => !v)}
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-sm text-neutral-600 hover:bg-neutral-100 disabled:opacity-40 dark:text-neutral-300 dark:hover:bg-neutral-800"
            title="Insert a variable (optional)"
          >
            <Braces className="size-4" /> <span className="hidden sm:inline">Variable</span>
          </button>
          {varsOpen && (
            <div className="zn-fade-in absolute left-0 z-20 mt-1 max-h-72 w-64 overflow-y-auto rounded-xl border border-neutral-200 bg-white p-1 shadow-xl dark:border-neutral-800 dark:bg-neutral-900" onMouseLeave={() => setVarsOpen(false)}>
              <p className="px-2 py-1.5 text-xs text-neutral-500">Inserted only where you place it. Filled in from each recipient's Excel row.</p>
              {(fieldNames.length ? fieldNames : ['Name', 'Email']).map((f) => (
                <button key={f} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => insertVariable(f)} className="block w-full truncate rounded-lg px-2 py-1.5 text-left font-mono text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800">
                  {`{{${f}}}`}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="ml-auto flex items-center gap-0.5">
          <label className="mr-1 hidden items-center gap-1.5 text-xs text-neutral-500 md:flex" title="When on, pasted content loses its formatting">
            <input type="checkbox" checked={plainPaste} onChange={(e) => setPlainPaste(e.target.checked)} className="accent-neutral-900 dark:accent-white" />
            Paste as plain text
          </label>
          <Tool icon={CodeXml} label={sourceMode ? 'Back to visual editor' : 'Edit HTML source'} onClick={toggleSource} on={sourceMode} />
          <Tool icon={Eraser} label="Erase everything" onClick={() => setClearOpen(true)} />
        </div>
      </div>

      {sourceMode ? (
        <textarea
          value={source}
          onChange={(e) => setSource(e.target.value)}
          spellCheck={false}
          className="block min-h-[320px] w-full resize-y bg-transparent px-5 py-4 font-mono text-[13px] leading-relaxed outline-none"
          aria-label="HTML source"
        />
      ) : (
        <div
          ref={ref}
          role="textbox"
          aria-multiline="true"
          aria-label="Email body"
          contentEditable={!disabled}
          suppressContentEditableWarning
          data-placeholder="Write or paste your email here…"
          className="zn-editor zn-scroll max-h-[65vh] overflow-y-auto"
          onInput={emit}
          onBlur={() => {
            saveSelection();
            emit();
          }}
          onFocus={() => {
            try {
              document.execCommand('defaultParagraphSeparator', false, 'p');
            } catch {
              /* unsupported */
            }
          }}
          onPaste={onPaste}
          onKeyDown={onKeyDown}
          onKeyUp={refreshState}
          onMouseUp={refreshState}
        />
      )}

      <Modal
        open={linkOpen}
        onClose={() => setLinkOpen(false)}
        title="Insert link"
        footer={
          <>
            <Button variant="outline" onClick={() => setLinkOpen(false)}>Cancel</Button>
            <Button onClick={applyLink} icon={Link2}>Insert link</Button>
          </>
        }
      >
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); applyLink(); }}>
          <div>
            <Label htmlFor="link-url">Web address or email</Label>
            <Input id="link-url" autoFocus value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} placeholder="https://www.example.com" />
          </div>
          {!savedRange.current || savedRange.current.collapsed ? (
            <div>
              <Label htmlFor="link-text" hint="Optional">Text to display</Label>
              <Input id="link-text" value={linkText} onChange={(e) => setLinkText(e.target.value)} placeholder="Visit our website" />
            </div>
          ) : null}
          <button type="submit" className="hidden" />
        </form>
      </Modal>
      <ConfirmDialog
        open={clearOpen}
        onClose={() => setClearOpen(false)}
        onConfirm={clearAll}
        danger
        title="Erase the whole email body?"
        message="Everything in the email body will be removed so you can start from scratch. You can still undo with Ctrl+Z straight afterwards."
        confirmLabel="Erase everything"
      />
    </div>
  );
}
