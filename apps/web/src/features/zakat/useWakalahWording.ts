import { useEffect, useState } from 'react';
import type { WakalahWordingVersion } from '@bms/shared';
import { api } from '../../api/client';

export interface PinnedWording {
  /** The version the form shows; null until it is loaded. */
  shown: WakalahWordingVersion | null;
  state: 'loading' | 'ready' | 'failed';
  /** A newer wording replaced the one first shown: it must be read and accepted again. */
  changed: boolean;
  retry: () => void;
  /** The API refused the shown version (wakalah_wording_changed): load the one in use now. */
  replace: () => void;
}

/**
 * The wakalah wording in use, read once when a form opens and kept while it stays open, so the text never changes under a person who is
 * reading it. If a new wording is approved meanwhile, the API refuses the old version and the form calls `replace`.
 */
export function useWakalahWording(enabled = true): PinnedWording {
  const [shown, setShown] = useState<WakalahWordingVersion | null>(null);
  const [state, setState] = useState<PinnedWording['state']>('loading');
  const [changed, setChanged] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setState('loading');
    api<WakalahWordingVersion>('/api/wakalah/wording')
      .then((w) => { if (live) { setShown(w); setState('ready'); } })
      .catch(() => { if (live) setState('failed'); });
    return () => { live = false; };
  }, [enabled, attempt]);
  const retry = () => { setState('loading'); setAttempt((n) => n + 1); };
  return { shown, state, changed, retry, replace: () => { setChanged(true); retry(); } };
}
