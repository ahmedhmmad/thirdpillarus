import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { apiErrorText } from '../../api/error-text';
import { nameFor, useCountries } from '../../api/hooks';
import { useWorkspace } from '../../app/workspace';
import { WorkspaceGate } from '../../app/WorkspaceGate';
import { screenCountry } from '../../app/workspace-model';
import type { Lang } from '../../i18n/format';
import { Badge } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { Notice } from '../../ui/Field';
import { DateText, Ltr } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { TableWrap } from '../../ui/TableWrap';
import { useMe } from '../auth/me';
import { MessageDetail, statusNote } from './MessageDetail';
import { MessagesOverview } from './MessagesOverview';
import { TemplatesPage } from './TemplatesPage';
import { assignReply, costText, NO_FILTERS, PURPOSES, statusTone, TAB_STATUSES, TABS, useHouseholdSearch, useMessages, useReplies, whenText, type Filters, type ReplyRow, type Tab } from './messages-api';
import { nameOf } from '../beneficiaries/types';
import './messages.css';

/** Messages (Communications.dc.html): the month's figures, the message types and safeguards, then what went out, what waits and what needs a person. */
export function MessagesPage() {
  const { t } = useTranslation();
  const me = useMe().data;
  const allowed = (me?.countries ?? []).filter((c) => c.permissions.includes('messages'));
  const at = screenCountry(useWorkspace().value, allowed);
  const atId = at.kind === 'ok' ? at.country.countryId : '';
  const canTypes = (me?.countries ?? []).some((c) => c.countryId === atId && c.permissions.includes('messaging_settings'));
  if (at.kind !== 'ok') return <WorkspaceGate className="page msg-page" eyebrow={t('messages.eyebrow')} title={t('messages.title')} kind={at.kind} />;
  return <Screen key={at.country.countryId} countryId={at.country.countryId} canTypes={canTypes} />;
}

function Screen({ countryId, canTypes }: { countryId: string; canTypes: boolean }) {
  const { t, i18n } = useTranslation();
  const lang: Lang = i18n.language === 'ar' ? 'ar' : 'en';
  const country = useCountries().data?.items.find((c) => c.id === countryId);
  const [sp] = useSearchParams();
  const eyebrow = country ? `${t('messages.eyebrow')} · ${nameFor(country, i18n.language)}` : t('messages.eyebrow');
  if (sp.get('tab') === 'templates') {
    return (
      <section className="page msg-page">
        <PageHeader eyebrow={country ? `${t('messages.templates.eyebrow')} · ${nameFor(country, i18n.language)}` : t('messages.templates.eyebrow')} title={t('messages.templates.title')} subtitle={t('messages.templates.help')} actions={<Link className="msg-headlink msg-headlink-quiet" to="/messages">{t('messages.templates.back')}</Link>} />
        <TemplatesPage countryId={countryId} canEdit={canTypes} />
      </section>
    );
  }
  return (
    <section className="page msg-page">
      <PageHeader eyebrow={eyebrow} title={t('messages.title')} subtitle={t('messages.intro')} actions={<Link className="msg-headlink" to="/messages?tab=templates">{t('messages.editTemplates')}</Link>} />
      <MessagesOverview countryId={countryId} canTypes={canTypes} lang={lang} />
      <Recent countryId={countryId} lang={lang} />
    </section>
  );
}

/** Recent messages: the lists as pills inside one card. */
function Recent({ countryId, lang }: { countryId: string; lang: Lang }) {
  const { t } = useTranslation();
  const tabs = TABS;
  // A link from Needs review or the dashboard can open one list: /messages?tab=attention. The card is below the figures, so it is brought into view.
  const [sp] = useSearchParams();
  const linked = tabs.find((k) => k === sp.get('tab'));
  const [tab, setTab] = useState<Tab>(linked ?? 'sent');
  const card = useRef<HTMLElement>(null);
  useEffect(() => { if (linked) card.current?.scrollIntoView?.(); }, [linked]);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [open, setOpen] = useState<string | null>(null);

  const go = (next: Tab) => { setTab(next); setFilters(NO_FILTERS); setOpen(null); };
  // Arrow keys move between tabs, as the tablist pattern asks; the selected tab is the only one in the tab order.
  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const i = tabs.indexOf(tab);
    const next = e.key === 'ArrowRight' ? i + (lang === 'ar' ? -1 : 1) : e.key === 'ArrowLeft' ? i + (lang === 'ar' ? 1 : -1) : null;
    if (next === null) return;
    e.preventDefault();
    const to = tabs[(next + tabs.length) % tabs.length]!;
    go(to);
    document.getElementById(`msg-tab-${to}`)?.focus();
  };

  return (
    <section ref={card} className="card msg-recent" aria-labelledby="msg-recent">
      <div className="msg-recent-head">
        <h2 id="msg-recent">{t('messages.recent.title')}</h2>
        <span className="msg-recent-note">{t('messages.recent.note')}</span>
      </div>
      <div role="tablist" aria-label={t('messages.tabsLabel')} className="tabs-pills">
        {tabs.map((k) => (
          <button key={k} type="button" role="tab" id={`msg-tab-${k}`} aria-selected={tab === k} aria-controls="msg-panel" tabIndex={tab === k ? 0 : -1} onClick={() => go(k)} onKeyDown={onKey}>
            {t(`messages.tabs.${k}`)}
          </button>
        ))}
      </div>
      <div id="msg-panel" role="tabpanel" aria-labelledby={`msg-tab-${tab}`} className="msg-panel">
        {tab === 'replies' ? <Replies countryId={countryId} lang={lang} />
          : (
            <>
              {open && <MessageDetail key={open} countryId={countryId} id={open} lang={lang} onClose={() => setOpen(null)} />}
              <details className="msg-filterbox">
                <summary>{t('messages.filter.label')}</summary>
                <FilterBar tab={tab} filters={filters} onChange={setFilters} />
              </details>
              <MessageList countryId={countryId} tab={tab} filters={filters} lang={lang} onOpen={setOpen} />
            </>
          )}
      </div>
    </section>
  );
}

function FilterBar({ tab, filters, onChange }: { tab: 'sent' | 'queued' | 'attention'; filters: Filters; onChange: (f: Filters) => void }) {
  const { t } = useTranslation();
  const set = (k: keyof Filters) => (e: { target: { value: string } }) => onChange({ ...filters, [k]: e.target.value });
  const active = Object.values(filters).some(Boolean);
  return (
    <form className="msg-filters" role="search" aria-label={t('messages.filter.label')} onSubmit={(e) => e.preventDefault()}>
      <div className="field">
        <label htmlFor="msg-f-status">{t('messages.filter.status')}</label>
        <select id="msg-f-status" value={filters.status} onChange={set('status')}>
          <option value="">{t('messages.filter.any')}</option>
          {TAB_STATUSES[tab].map((s) => <option key={s} value={s}>{t(`messages.status.${s}`)}</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor="msg-f-purpose">{t('messages.filter.purpose')}</label>
        <select id="msg-f-purpose" value={filters.purpose} onChange={set('purpose')}>
          <option value="">{t('messages.filter.any')}</option>
          {PURPOSES.map((p) => <option key={p} value={p}>{t(`messages.purpose.${p}`)}</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor="msg-f-channel">{t('messages.filter.channel')}</label>
        <select id="msg-f-channel" value={filters.channel} onChange={set('channel')}>
          <option value="">{t('messages.filter.any')}</option>
          <option value="whatsapp">{t('messages.channel.whatsapp')}</option>
          <option value="sms">{t('messages.channel.sms')}</option>
        </select>
      </div>
      <div className="field">
        <label htmlFor="msg-f-from">{t('messages.filter.from')}</label>
        <input id="msg-f-from" type="date" value={filters.from} max={filters.to || undefined} onChange={set('from')} />
      </div>
      <div className="field">
        <label htmlFor="msg-f-to">{t('messages.filter.to')}</label>
        <input id="msg-f-to" type="date" value={filters.to} min={filters.from || undefined} onChange={set('to')} />
      </div>
      {active && <button type="button" className="neutral" onClick={() => onChange(NO_FILTERS)}>{t('messages.filter.clear')}</button>}
    </form>
  );
}

function MessageList({ countryId, tab, filters, lang, onOpen }: { countryId: string; tab: 'sent' | 'queued' | 'attention'; filters: Filters; lang: Lang; onOpen: (id: string) => void }) {
  const { t } = useTranslation();
  const q = useMessages(countryId, tab, filters);
  const rows = useMemo(() => q.data?.pages.flatMap((p) => p.items) ?? [], [q.data]);
  if (q.isPending) return <p aria-busy="true">{t('common.loading')}</p>;
  if (q.isError) return <Notice kind="error">{apiErrorText(q.error, t)}</Notice>;
  if (rows.length === 0) return <EmptyState>{Object.values(filters).some(Boolean) ? t('messages.empty.filtered') : t(`messages.empty.${tab}`)}</EmptyState>;
  return (
    <div>
      <TableWrap label={t(`messages.tabs.${tab}`)}>
        <table className="table msg-table">
          <thead>
            <tr>
              <th scope="col">{t('messages.cols.time')}</th>
              <th scope="col">{t('messages.cols.to')}</th>
              <th scope="col">{t('messages.cols.message')}</th>
              <th scope="col">{t('messages.cols.channel')}</th>
              <th scope="col">{t('messages.cols.status')}</th>
              <th scope="col" className="num">{t('messages.cols.cost')}</th>
              <th scope="col"><span className="msg-sr">{t('messages.cols.actions')}</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => {
              const note = statusNote(m, t);
              const who = m.maskedPhone ?? t('messages.noNumber');
              return (
                <tr key={m.id} className="msg-row">
                  <td className="msg-nowrap"><DateText>{whenText(m.sentAt ?? m.createdAt, lang)}</DateText></td>
                  <td>
                    <span className="msg-who">{m.maskedPhone ? <Ltr>{m.maskedPhone}</Ltr> : who}</span>
                    <div className="msg-sub">{m.householdRef ? <Ltr>{m.householdRef}</Ltr> : t('messages.invitation')}{m.language ? ` · ${t(`messages.language.${m.language}`)}` : ''}</div>
                  </td>
                  <td>{m.purpose ? t(`messages.purpose.${m.purpose}`) : m.emailTemplate ? <bdi>{m.emailTemplate}</bdi> : '—'}{m.fallbackOf && <div className="msg-sub">{t('messages.fallbackOf')}</div>}</td>
                  <td>{t(`messages.channel.${m.channel}`)}</td>
                  <td>
                    <Badge tone={statusTone(m.status)} compact>{t(`messages.status.${m.status}`, { defaultValue: m.status })}</Badge>
                    {note && <div className={m.status === 'awaiting_investigation' ? 'msg-note msg-note-warn' : 'msg-note'}>{note}</div>}
                  </td>
                  <td className="num"><Ltr>{costText(m.costMicros, lang)}</Ltr></td>
                  <td><button type="button" className="neutral compact" onClick={() => onOpen(m.id)} aria-label={`${t('messages.detail.open')}: ${who}`}>{t('messages.detail.open')}</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableWrap>
      {q.hasNextPage && (
        <div className="msg-more"><button type="button" className="neutral" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{t('messages.loadMore')}</button></div>
      )}
    </div>
  );
}

/** Replies that are not STOP or START. Numbers that belong to no family appear only for System Admins (the API decides). */
function Replies({ countryId, lang }: { countryId: string; lang: Lang }) {
  const { t } = useTranslation();
  const q = useReplies(countryId, true);
  const rows = useMemo(() => q.data?.pages.flatMap((p) => p.items) ?? [], [q.data]);
  if (q.isPending) return <p aria-busy="true">{t('common.loading')}</p>;
  if (q.isError) return <Notice kind="error">{apiErrorText(q.error, t)}</Notice>;
  if (rows.length === 0) return <EmptyState>{t('messages.empty.replies')}</EmptyState>;
  const toAssign = rows.filter((r) => r.assignable);
  return (
    <div className="msg-stack">
      {toAssign.length > 0 && <ToAssign countryId={countryId} lang={lang} rows={toAssign} all={rows} />}
      <p className="msg-help">{t('messages.replies.help')}</p>
      <div>
        <TableWrap label={t('messages.tabs.replies')}>
          <table className="table msg-table">
            <thead>
              <tr><th scope="col">{t('messages.cols.time')}</th><th scope="col">{t('messages.replies.from')}</th><th scope="col">{t('messages.cols.channel')}</th><th scope="col">{t('messages.replies.text')}</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="msg-nowrap"><DateText>{whenText(r.receivedAt, lang)}</DateText></td>
                  <td>
                    {r.maskedPhone ? <Ltr>{r.maskedPhone}</Ltr> : '—'}
                    {r.unknownNumber && <div className="msg-sub">{t('messages.replies.unknown')}</div>}
                  </td>
                  <td>{t(`messages.channel.${r.channel}`)}</td>
                  <td dir="auto" className="msg-reply">{r.body ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
        {q.hasNextPage && <div className="msg-more"><button type="button" className="neutral" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{t('messages.loadMore')}</button></div>}
      </div>
    </div>
  );
}

/**
 * Replies to assign (plan call 8): replies from a number shared by families of this country, or (System Admins) from a number nobody knows.
 * Assigning links that reply and only the earlier ones ticked: unticked for a shared number, ticked for an unknown one.
 */
function ToAssign({ countryId, lang, rows, all }: { countryId: string; lang: Lang; rows: ReplyRow[]; all: ReplyRow[] }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<string | null>(null);
  const [done, setDone] = useState<number | null>(null);
  return (
    <div className="msg-assign">
      <h2 className="msg-assign-title">{t('messages.assign.title')}</h2>
      <p className="msg-help">{t('messages.assign.help')}</p>
      {done !== null && <Notice kind="ok">{t('messages.assign.done', { count: done })}</Notice>}
      <TableWrap label={t('messages.assign.title')}>
        <table className="table msg-table">
          <thead>
            <tr><th scope="col">{t('messages.replies.from')}</th><th scope="col">{t('messages.cols.time')}</th><th scope="col">{t('messages.replies.text')}</th><th scope="col"><span className="msg-sr">{t('messages.cols.actions')}</span></th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <Fragment key={r.id}>
                <tr>
                  <td>{r.maskedPhone ? <Ltr>{r.maskedPhone}</Ltr> : '—'}{r.unknownNumber && <div className="msg-sub">{t('messages.replies.unknown')}</div>}</td>
                  <td className="msg-nowrap"><DateText>{whenText(r.receivedAt, lang)}</DateText></td>
                  <td dir="auto" className="msg-reply">{r.body ?? '—'}</td>
                  <td>
                    <button type="button" className="neutral compact" aria-expanded={open === r.id} onClick={() => { setOpen(open === r.id ? null : r.id); setDone(null); }}
                      aria-label={`${t('messages.assign.open')}: ${r.body ?? r.maskedPhone ?? ''}`}>{t('messages.assign.open')}</button>
                  </td>
                </tr>
                {open === r.id && (
                  <tr><td colSpan={4}>
                    <AssignForm countryId={countryId} lang={lang} reply={r} earlier={r.earlierIds.map((id) => all.find((x) => x.id === id)).filter((x): x is ReplyRow => Boolean(x))}
                      onClose={() => setOpen(null)} onDone={(n) => { setOpen(null); setDone(n); }} />
                  </td></tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </TableWrap>
    </div>
  );
}

function AssignForm({ countryId, lang, reply, earlier, onClose, onDone }: { countryId: string; lang: Lang; reply: ReplyRow; earlier: ReplyRow[]; onClose: () => void; onDone: (n: number) => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [householdId, setHouseholdId] = useState('');
  // An unknown number is one sender; a shared number is several families, so nothing earlier is assumed.
  const [ticked, setTicked] = useState<string[]>(() => (reply.unknownNumber ? earlier.map((e) => e.id) : []));
  const search = useHouseholdSearch(countryId, text);
  const save = useMutation({
    mutationFn: () => assignReply(countryId, reply.id, householdId, ticked),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['message-replies', countryId] }); onDone(r.linked); },
  });
  const found = search.data?.items ?? [];
  const id = `msg-assign-${reply.id}`;
  return (
    <form className="msg-assign-form" onSubmit={(e) => { e.preventDefault(); if (householdId) save.mutate(); }}>
      <div className="field">
        <label htmlFor={`${id}-q`}>{t('messages.assign.search')}</label>
        <input id={`${id}-q`} type="search" value={text} placeholder={t('messages.assign.searchHint')} onChange={(e) => { setText(e.target.value); setHouseholdId(''); }} />
      </div>
      {search.isSuccess && (found.length === 0 ? <p className="msg-help">{t('messages.assign.noMatch')}</p> : (
        <div className="field">
          <label htmlFor={`${id}-hh`}>{t('messages.assign.household')}</label>
          <select id={`${id}-hh`} value={householdId} onChange={(e) => setHouseholdId(e.target.value)}>
            <option value="">{t('messages.assign.choose')}</option>
            {found.map((h) => <option key={h.id} value={h.id}>{[h.refCode, h.head ? nameOf(h.head, lang) : null].filter(Boolean).join(' · ')}</option>)}
          </select>
        </div>
      ))}
      {search.isError && <Notice kind="error">{apiErrorText(search.error, t)}</Notice>}
      {earlier.length > 0 && (
        <fieldset className="msg-assign-earlier">
          <legend>{t('messages.assign.earlier')}</legend>
          <p className="msg-help">{t(reply.unknownNumber ? 'messages.assign.earlierUnknown' : 'messages.assign.earlierShared')}</p>
          {earlier.map((e) => (
            <label key={e.id} className="msg-assign-check">
              <input type="checkbox" checked={ticked.includes(e.id)} onChange={(ev) => setTicked(ev.target.checked ? [...ticked, e.id] : ticked.filter((x) => x !== e.id))} />
              <DateText>{whenText(e.receivedAt, lang)}</DateText> <span dir="auto">{e.body ?? '—'}</span>
            </label>
          ))}
        </fieldset>
      )}
      {save.isError && <Notice kind="error">{apiErrorText(save.error, t)}</Notice>}
      <div className="msg-actions">
        <button type="submit" disabled={!householdId || save.isPending}>{t('messages.assign.submit')}</button>
        <button type="button" className="neutral" onClick={onClose}>{t('messages.assign.cancel')}</button>
      </div>
    </form>
  );
}
