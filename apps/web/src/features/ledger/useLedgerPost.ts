import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import type { Lang } from '../../i18n/format';
import { newIdempotencyKey, type Text } from '../assistance/log-model';
import { ledgerErrorText, type LedgerAction } from './ledger-model';

/**
 * One money-creating POST of a form panel. One Idempotency-Key per open panel: a retry of the same body (after a network
 * failure) reuses it, so it cannot save twice; a changed body gets a new key, and so does the next entry after a save.
 */
export function useLedgerPost<R>(countryId: string, path: string, action: LedgerAction, lang: Lang, onDone: (result: R) => void) {
  const { t } = useTranslation();
  const key = useRef(newIdempotencyKey());
  const last = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Text | null>(null);

  const post = async (body: unknown, ctx: { from?: string; to?: string; date?: string } = {}): Promise<boolean> => {
    const text = JSON.stringify(body);
    if (last.current !== null && last.current !== text) key.current = newIdempotencyKey();
    last.current = text;
    setFailure(null);
    setBusy(true);
    try {
      const result = await api<R>(path, { method: 'POST', headers: { 'x-country-id': countryId, 'Idempotency-Key': key.current }, json: body });
      key.current = newIdempotencyKey();
      last.current = null;
      onDone(result);
      return true;
    } catch (e) {
      setFailure(ledgerErrorText(e, action, lang, t, ctx));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { post, busy, failure, clearFailure: () => setFailure(null) };
}
