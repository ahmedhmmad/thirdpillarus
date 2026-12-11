import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { Ltr } from '../ui/Ltr';

interface Notice { id: string; countryId?: string; kind: string; payload: { householdId?: string; runId?: string }; readAt: string | null; createdAt: string }
interface Notices { items: Notice[]; unread: number }

/** In-app notices. The payload has ids only, so each one links to its household page. */
export function NotificationBell() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: ['notifications'], queryFn: () => api<Notices>('/api/notifications'), staleTime: 60_000, refetchInterval: 5 * 60_000, retry: false });
  const read = useMutation({
    mutationFn: (id: string) => api(`/api/notifications/${encodeURIComponent(id)}/read`, { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
  const items = q.data?.items ?? [];
  const unread = q.data?.unread ?? 0;
  return (
    <div className="bell">
      <button type="button" aria-expanded={open} aria-haspopup="true" aria-label={t('notifications.aria', { count: unread })} onClick={() => setOpen((o) => !o)} data-testid="bell">
        <span aria-hidden="true">{'\u{1F514}'}</span>
        {unread > 0 && <span className="bell-count" data-testid="bell-count"> {unread >= 100 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div className="card bell-list" role="region" aria-label={t('notifications.title')}>
          {items.length === 0 ? <p>{t('notifications.none')}</p> : (
            <ul>
              {items.map((n) => {
                const text = t('notifications.zakat_changes');
                return (
                  <li key={n.id} data-read={n.readAt ? 'true' : 'false'}>
                    {n.payload.householdId ? (
                      <Link to={`/beneficiaries/${encodeURIComponent(n.payload.householdId)}${n.countryId ? `?country=${encodeURIComponent(n.countryId)}` : ''}`} onClick={() => { setOpen(false); if (!n.readAt) read.mutate(n.id); }}>{text}</Link>
                    ) : (
                      <button type="button" onClick={() => { if (!n.readAt) read.mutate(n.id); }}>{text}</button>
                    )}
                    {' '}<Ltr>{n.createdAt.slice(0, 10)}</Ltr>{!n.readAt && <strong> · {t('notifications.new')}</strong>}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
