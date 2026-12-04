import { Lock, Moon, Sun } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Brand } from '../components/Layout';
import { Alert, Button, Input, Label } from '../components/ui';
import { api } from '../lib/api';
import { useTheme } from '../lib/theme';

export function LoginPage({ onSignedIn }: { onSignedIn: (username: string, csrf: string) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { theme, toggle } = useTheme();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api.post<{ username: string; csrfToken: string }>('/api/auth/login', { username, password });
      onSignedIn(r.username, r.csrfToken);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <div className="relative hidden flex-col justify-between overflow-hidden bg-neutral-950 p-12 text-white lg:flex">
        <div className="absolute inset-0 opacity-[0.07]" style={{ backgroundImage: 'radial-gradient(circle at 1px 1px, white 1px, transparent 0)', backgroundSize: '24px 24px' }} />
        <div className="relative flex items-center gap-2.5">
          <div className="flex size-10 items-center justify-center rounded-xl bg-white text-neutral-900"><span className="text-sm font-bold tracking-tighter">ZN</span></div>
          <div className="text-sm font-bold tracking-[0.2em]">ZN SYNERGIES</div>
        </div>
        <div className="relative max-w-md">
          <h1 className="text-4xl leading-tight font-semibold tracking-tight">Individual emails,<br />sent at scale.</h1>
          <p className="mt-4 text-neutral-400">Upload your Excel list, write your message, attach your PDFs and send every recipient their own email through your Gmail account. No CC, no BCC, full tracking.</p>
        </div>
        <p className="relative text-xs text-neutral-500">© {new Date().getFullYear()} ZN Synergies · Smart Email Sender</p>
      </div>
      <div className="relative flex items-center justify-center p-6">
        <button onClick={toggle} className="absolute top-5 right-5 rounded-lg p-2 text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800" aria-label="Toggle theme">
          {theme === 'dark' ? <Sun className="size-5" /> : <Moon className="size-5" />}
        </button>
        <form onSubmit={submit} className="w-full max-w-sm">
          <div className="mb-8 lg:hidden"><Brand /></div>
          <h2 className="text-2xl font-semibold tracking-tight">Sign in</h2>
          <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">Use the administrator account configured on the server.</p>
          <div className="mt-8 space-y-4">
            <div>
              <Label htmlFor="username">Username</Label>
              <Input id="username" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus />
            </div>
            <div>
              <Label htmlFor="password">Password</Label>
              <Input id="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </div>
            {error && <Alert tone="error">{error}</Alert>}
            <Button type="submit" className="w-full" size="lg" icon={Lock} loading={busy}>Sign in</Button>
          </div>
          <p className="mt-6 text-xs text-neutral-500">This dashboard never asks for your Gmail password. Gmail is connected separately with Google's secure sign-in.</p>
        </form>
      </div>
    </div>
  );
}
