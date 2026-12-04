import { useEffect, useState, type ReactNode } from 'react';
import { Layout } from './components/Layout';
import { LoadingBlock } from './components/ui';
import { api, ApiError, onUnauthorized, setCsrfToken } from './lib/api';
import { matchRoute, navigate, useLocation } from './lib/router';
import { getCurrentCampaign, GmailProvider } from './lib/session';
import { ToastProvider } from './lib/toast';
import { AttachmentsPage } from './pages/Attachments';
import { ComposerPage } from './pages/Composer';
import { DashboardPage } from './pages/Dashboard';
import { HistoryPage } from './pages/History';
import { LoginPage } from './pages/Login';
import { NewCampaignPage } from './pages/NewCampaign';
import { PreviewSendPage } from './pages/PreviewSend';
import { ProgressPage } from './pages/Progress';
import { RecipientsPage } from './pages/Recipients';
import { ReportDetailPage, ReportsPage } from './pages/Reports';
import { SelectCampaignPage } from './pages/SelectCampaign';
import { SettingsPage } from './pages/Settings';

type Auth = { state: 'loading' } | { state: 'out'; problems?: string[] } | { state: 'in'; username: string };

function Routes() {
  const { path } = useLocation();
  const routes: [string, (p: Record<string, string>) => ReactNode][] = [
    ['/', () => <DashboardPage />],
    ['/campaigns/new', () => <NewCampaignPage />],
    ['/campaigns/:id/recipients', (p) => <RecipientsPage key={p.id} id={Number(p.id)} />],
    ['/campaigns/:id/compose', (p) => <ComposerPage key={p.id} id={Number(p.id)} />],
    ['/campaigns/:id/attachments', (p) => <AttachmentsPage key={p.id} id={Number(p.id)} />],
    ['/campaigns/:id/preview', (p) => <PreviewSendPage key={p.id} id={Number(p.id)} />],
    ['/campaigns/:id/progress', (p) => <ProgressPage key={p.id} id={Number(p.id)} />],
    ['/select/:step', (p) => <SelectCampaignPage step={p.step} />],
    ['/history', () => <HistoryPage />],
    ['/reports', () => <ReportsPage />],
    ['/reports/:id', (p) => <ReportDetailPage key={p.id} id={Number(p.id)} />],
    ['/settings', () => <SettingsPage />],
  ];
  for (const [pattern, render] of routes) {
    const params = matchRoute(pattern, path);
    if (params) return <>{render(params)}</>;
  }
  // Shortcuts like /recipients go to the current campaign.
  const step = /^\/(recipients|compose|attachments|preview|progress)$/.exec(path)?.[1];
  if (step) {
    const id = getCurrentCampaign();
    navigate(id ? `/campaigns/${id}/${step}` : `/select/${step}`, { replace: true });
    return null;
  }
  return (
    <div className="py-20 text-center">
      <p className="text-lg font-medium">Page not found</p>
      <button className="mt-3 text-sm underline" onClick={() => navigate('/')}>Back to dashboard</button>
    </div>
  );
}

export default function App() {
  const [auth, setAuth] = useState<Auth>({ state: 'loading' });

  useEffect(() => {
    api
      .get<{ username: string; csrfToken: string }>('/api/auth/me')
      .then((me) => {
        setCsrfToken(me.csrfToken);
        setAuth({ state: 'in', username: me.username });
      })
      .catch((e: unknown) => {
        const problems = e instanceof ApiError ? ((e.details as string[] | undefined) ?? []) : [];
        setAuth({ state: 'out', problems });
      });
    return onUnauthorized(() => setAuth({ state: 'out' })) as () => void;
  }, []);

  return (
    <ToastProvider>
      {auth.state === 'loading' && <div className="flex min-h-screen items-center justify-center"><LoadingBlock /></div>}
      {auth.state === 'out' && (
        <LoginPage
          onSignedIn={(username, csrf) => {
            setCsrfToken(csrf);
            setAuth({ state: 'in', username });
          }}
        />
      )}
      {auth.state === 'in' && (
        <GmailProvider>
          <Layout username={auth.username} onSignOut={() => setAuth({ state: 'out' })}>
            <Routes />
          </Layout>
        </GmailProvider>
      )}
    </ToastProvider>
  );
}
