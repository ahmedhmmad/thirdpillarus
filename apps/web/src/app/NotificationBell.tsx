import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { IconBell } from '../ui/icons';
import { Ltr } from '../ui/Ltr';

interface Notice { id: string; countryId?: string; kind: string; payload: { householdId?: string; runId?: string; count?: number; actorName?: string }; readAt: string | null; createdAt: string }
interface Notices { items: Notice[]; unread: number }

/** In-app notices. The payload has ids only, so each one links to its household page. The list opens as a popover. */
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

  // On wide screens the list is fixed beside the bell and opens upwards: measure where it fits.
  // shell.css reads these custom properties; on phones it hangs below the user block and ignores them.
  const button = useRef<HTMLButtonElement>(null);
  const [place, setPlace] = useState<Record<string, string>>({});
  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const r = button.current?.getBoundingClientRect();
      if (!r) return;
      const rtl = document.documentElement.dir === 'rtl';
      setPlace({
        '--pop-start': `${Math.max(0, rtl ? window.innerWidth - r.right : r.left)}px`,
        '--pop-bottom': `${window.innerHeight - r.top + 4}px`,
        '--pop-room': `${Math.max(120, r.top - 16)}px`,
      });
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open]);

  return (
    <div className="bell">
      <button ref={button} type="button" className="bell-button" aria-expanded={open} aria-haspopup="true" aria-label={t('notifications.aria', { count: unread })} onClick={() => setOpen((o) => !o)} data-testid="bell">
        <IconBell />
        {unread > 0 && <span className="badge count" data-testid="bell-count">{unread >= 100 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div className="popover bell-list" role="region" aria-label={t('notifications.title')} style={place as CSSProperties}>
          {items.length === 0 ? <p className="bell-empty">{t('notifications.none')}</p> : (
            <ul>
              {items.map((n) => {
                const text = t(n.kind === 'override_added' ? 'notifications.override_added' : n.kind === 'export_threshold' ? 'notifications.export_threshold' : 'notifications.zakat_changes', { count: n.payload.count ?? 0, name: n.payload.actorName ?? '' });
                return (
                  <li key={n.id} data-read={n.readAt ? 'true' : 'false'}>
                    {n.payload.householdId ? (
                      <Link to={`/beneficiaries/${encodeURIComponent(n.payload.householdId)}${n.countryId ? `?country=${encodeURIComponent(n.countryId)}` : ''}`} onClick={() => { setOpen(false); if (!n.readAt) read.mutate(n.id); }}>{text}</Link>
                    ) : (
                      <button type="button" className="quiet" onClick={() => { if (!n.readAt) read.mutate(n.id); }}>{text}</button>
                    )}
                    <span className="bell-meta">
                      <Ltr>{n.createdAt.slice(0, 10)}</Ltr>{!n.readAt && <strong> · {t('notifications.new')}</strong>}
                    </span>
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
