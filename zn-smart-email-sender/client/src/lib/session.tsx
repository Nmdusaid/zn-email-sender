import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api } from './api';
import type { GmailStatus } from './types';

const CURRENT_KEY = 'zn-current-campaign';

export function getCurrentCampaign(): number | null {
  try {
    const v = Number(localStorage.getItem(CURRENT_KEY));
    return Number.isInteger(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

export function setCurrentCampaign(id: number | null) {
  try {
    if (id) localStorage.setItem(CURRENT_KEY, String(id));
    else localStorage.removeItem(CURRENT_KEY);
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new Event('zn:current-campaign'));
}

export function useCurrentCampaign() {
  const [id, setId] = useState(getCurrentCampaign);
  useEffect(() => {
    const f = () => setId(getCurrentCampaign());
    window.addEventListener('zn:current-campaign', f);
    window.addEventListener('storage', f);
    return () => {
      window.removeEventListener('zn:current-campaign', f);
      window.removeEventListener('storage', f);
    };
  }, []);
  return id;
}

interface GmailCtx {
  gmail: GmailStatus | null;
  refresh: () => Promise<void>;
}

const GmailContext = createContext<GmailCtx>({ gmail: null, refresh: async () => {} });

export function GmailProvider({ children }: { children: ReactNode }) {
  const [gmail, setGmail] = useState<GmailStatus | null>(null);
  const refresh = useCallback(async () => {
    try {
      setGmail(await api.get<GmailStatus>('/api/gmail/status'));
    } catch {
      /* handled by caller / 401 listener */
    }
  }, []);
  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), 60_000);
    return () => clearInterval(t);
  }, [refresh]);
  return <GmailContext.Provider value={{ gmail, refresh }}>{children}</GmailContext.Provider>;
}

export const useGmail = () => useContext(GmailContext);
