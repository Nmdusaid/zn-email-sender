import {
  ChartColumn, CircleCheck, CircleAlert, Eye, History, LayoutDashboard, LogOut, Menu, Moon, Paperclip, PenLine,
  Plus, Send, Settings, Sun, Users, X, type LucideIcon,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { api } from '../lib/api';
import { Link, useLocation } from '../lib/router';
import { useCurrentCampaign, useGmail } from '../lib/session';
import { useTheme } from '../lib/theme';
import { cx } from './ui';

interface NavItem {
  label: string;
  icon: LucideIcon;
  to: string;
  match: (path: string) => boolean;
}

export function Brand({ compact }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <div className="flex size-9 items-center justify-center rounded-xl bg-neutral-900 text-white dark:bg-white dark:text-neutral-900">
        <span className="text-[13px] font-bold tracking-tighter">ZN</span>
      </div>
      {!compact && (
        <div className="leading-tight">
          <div className="text-[13px] font-bold tracking-[0.18em]">ZN SYNERGIES</div>
          <div className="text-[11px] text-neutral-500 dark:text-neutral-400">Smart Email Sender</div>
        </div>
      )}
    </div>
  );
}

export function Layout({ children, username, onSignOut }: { children: ReactNode; username: string; onSignOut: () => void }) {
  const { path } = useLocation();
  const current = useCurrentCampaign();
  const { gmail } = useGmail();
  const { theme, toggle } = useTheme();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [path]);

  const step = (s: string) => (current ? `/campaigns/${current}/${s}` : `/select/${s}`);
  const stepMatch = (s: string) => (p: string) => new RegExp(`^/(campaigns/\\d+|select)/${s}$`).test(p);
  const sections: { title: string; items: NavItem[] }[] = [
    { title: 'Overview', items: [{ label: 'Dashboard', icon: LayoutDashboard, to: '/', match: (p) => p === '/' }] },
    {
      title: 'Campaign',
      items: [
        { label: 'New Campaign', icon: Plus, to: '/campaigns/new', match: (p) => p === '/campaigns/new' },
        { label: 'Recipients', icon: Users, to: step('recipients'), match: stepMatch('recipients') },
        { label: 'Email Composer', icon: PenLine, to: step('compose'), match: stepMatch('compose') },
        { label: 'Attachments', icon: Paperclip, to: step('attachments'), match: stepMatch('attachments') },
        { label: 'Preview & Send', icon: Eye, to: step('preview'), match: stepMatch('preview') },
        { label: 'Sending Progress', icon: Send, to: step('progress'), match: stepMatch('progress') },
      ],
    },
    {
      title: 'Records',
      items: [
        { label: 'Campaign History', icon: History, to: '/history', match: (p) => p === '/history' },
        { label: 'Reports', icon: ChartColumn, to: '/reports', match: (p) => p.startsWith('/reports') },
      ],
    },
    { title: 'System', items: [{ label: 'Settings', icon: Settings, to: '/settings', match: (p) => p === '/settings' }] },
  ];

  const signOut = async () => {
    try {
      await api.post('/api/auth/logout');
    } finally {
      onSignOut();
    }
  };

  const sidebar = (
    <div className="flex h-full flex-col">
      <div className="flex h-16 items-center justify-between px-5">
        <Link to="/" aria-label="Dashboard"><Brand /></Link>
        <button className="rounded-lg p-2 lg:hidden" onClick={() => setOpen(false)} aria-label="Close menu"><X className="size-5" /></button>
      </div>
      <nav className="zn-scroll flex-1 space-y-6 overflow-y-auto px-3 py-4">
        {sections.map((s) => (
          <div key={s.title}>
            <div className="px-3 pb-1.5 text-[11px] font-semibold tracking-wider text-neutral-400 uppercase dark:text-neutral-500">{s.title}</div>
            <ul className="space-y-0.5">
              {s.items.map((it) => {
                const active = it.match(path);
                return (
                  <li key={it.label}>
                    <Link
                      to={it.to}
                      className={cx(
                        'flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                        active ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-900' : 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800/70 dark:hover:text-white',
                      )}
                    >
                      <it.icon className="size-4 shrink-0" />
                      {it.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
      <div className="space-y-2 border-t border-neutral-200 p-3 dark:border-neutral-800">
        <Link to="/settings" className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-xs hover:bg-neutral-100 dark:hover:bg-neutral-800/70">
          {gmail?.connected ? <CircleCheck className="size-4 text-emerald-500" /> : <CircleAlert className="size-4 text-amber-500" />}
          <div className="min-w-0">
            <div className="font-medium">
              {gmail?.connected ? (gmail.accounts.length > 1 ? `${gmail.accounts.length} Gmail accounts` : 'Gmail connected') : gmail?.status === 'needs_reconnect' ? 'Reconnect Gmail' : 'Gmail not connected'}
            </div>
            <div className="truncate text-neutral-500">{gmail?.email ? `${gmail.email}${gmail.accounts.length > 1 ? ' (default)' : ''}` : 'Open Settings to connect'}</div>
          </div>
        </Link>
        <div className="flex items-center gap-1">
          <button onClick={toggle} className="flex flex-1 items-center gap-2 rounded-lg px-3 py-2 text-sm text-neutral-600 hover:bg-neutral-100 dark:text-neutral-400 dark:hover:bg-neutral-800/70" aria-label="Toggle theme">
            {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
            {theme === 'dark' ? 'Light mode' : 'Dark mode'}
          </button>
          <button onClick={signOut} className="rounded-lg p-2 text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800/70" title={`Sign out ${username}`} aria-label="Sign out">
            <LogOut className="size-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 border-r border-neutral-200 bg-white lg:block dark:border-neutral-800 dark:bg-neutral-950">{sidebar}</aside>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
          <aside className="zn-fade-in absolute inset-y-0 left-0 w-72 max-w-[85vw] border-r border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-950">{sidebar}</aside>
        </div>
      )}
      <header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b border-neutral-200 bg-white/90 px-4 backdrop-blur lg:hidden dark:border-neutral-800 dark:bg-neutral-950/90">
        <button onClick={() => setOpen(true)} className="rounded-lg p-2 -ml-2" aria-label="Open menu"><Menu className="size-5" /></button>
        <Link to="/"><Brand /></Link>
        <button onClick={toggle} className="rounded-lg p-2 -mr-2" aria-label="Toggle theme">{theme === 'dark' ? <Sun className="size-5" /> : <Moon className="size-5" />}</button>
      </header>
      <main className="lg:pl-64">
        <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 sm:py-8 lg:px-10">{children}</div>
      </main>
    </div>
  );
}

