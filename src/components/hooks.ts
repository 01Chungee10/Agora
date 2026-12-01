import { useCallback, useEffect, useRef, useState } from 'react';
import { api, subscribeSession } from '../api';
import type { Snapshot } from './model';
import { errorText } from './ui';

export function useLiveSession(id: string) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [online, setOnline] = useState(navigator.onLine);
  const mounted = useRef(true);
  const fetching = useRef(false);
  const apply = useCallback((s: Snapshot) => { if (mounted.current && s?.id) setSnapshot(current => !current || (s.revision ?? 0) >= (current.revision ?? 0) ? s : current); }, []);
  const refresh = useCallback(async () => {
    if (fetching.current) return;
    fetching.current = true;
    try { const result = await api('snapshot', { session_id: id }); if (mounted.current) { apply(result); setError(''); } }
    catch (e) { if (mounted.current) setError(errorText(e)); }
    finally { fetching.current = false; }
  }, [id, apply]);
  useEffect(() => {
    mounted.current = true; setSnapshot(null); setError(''); void refresh();
    const stop = subscribeSession(id, () => { void refresh(); });
    const timer = window.setInterval(() => { if (navigator.onLine) void refresh(); }, 5000);
    const handleOnline = () => { setOnline(true); void refresh(); };
    const handleOffline = () => setOnline(false);
    const handleFocus = () => { void refresh(); };
    window.addEventListener('online', handleOnline); window.addEventListener('offline', handleOffline); window.addEventListener('focus', handleFocus);
    return () => { mounted.current = false; stop(); clearInterval(timer); window.removeEventListener('online', handleOnline); window.removeEventListener('offline', handleOffline); window.removeEventListener('focus', handleFocus); };
  }, [id, refresh]);
  const control = async (command: string, payload: Record<string, unknown> = {}) => {
    if (busy || !snapshot) return;
    setBusy(command); setError('');
    try { const result = await api('control', { session_id: id, command, expected_revision: snapshot.revision, ...payload }); apply(result); await refresh(); }
    catch (e) { setError(errorText(e)); await refresh(); }
    finally { setBusy(''); }
  };
  return { snapshot, error, setError, busy, online, refresh, apply, control };
}

export function useCountdown(deadline?: string | null, serverNow?: string) {
  const [now, setNow] = useState(Date.now());
  const offset = useRef(0);
  useEffect(() => { if (serverNow) offset.current = new Date(serverNow).getTime() - Date.now(); setNow(Date.now() + offset.current); }, [serverNow]);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now() + offset.current), 250); return () => clearInterval(timer); }, []);
  if (!deadline) return null;
  return Math.max(0, Math.ceil((new Date(deadline).getTime() - now) / 1000));
}
