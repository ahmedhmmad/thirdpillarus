import { useCallback, useEffect, useRef, useState } from 'react';
import { ApplicationsClosed } from './ApplicationsClosed';
import { StepContact } from './StepContact';
import { StepHousehold } from './StepHousehold';
import { StepMembers } from './StepMembers';
import { StepReview } from './StepReview';
import { Submitted } from './Submitted';
import { ApplyError, TEST_TOKEN, getConfig, getDraft, getForm, openInvitation, submitApplication } from './api';
import { firstProblemStep, headGenderFor, labelIn, last4, stepOfField, validateStep, withHead, type Errors } from './model';
import { t, tt } from './strings';
import { useTurnstile } from './turnstile';
import type { ApplyConfig, Bilingual, Draft, FormOverrides, Lang } from './types';
import { useSaver } from './useSaver';

type Phase =
  | { kind: 'loading' }
  | { kind: 'failed' }
  | { kind: 'invalid' }
  | { kind: 'closed'; message: Bilingual | null }
  | { kind: 'expired' }
  | { kind: 'invitation'; why: 'replaced' | 'inviteExpired' | 'inviteSubmitted' }
  | { kind: 'ready' }
  | { kind: 'done'; reference: string };

/** `/apply/GZ` and `/apply/GZ/` give GZ. Dev and preview servers do not rewrite `/apply/*` to this page (CloudFront does), so `?country=GZ` on `/apply.html` also works. */
export function countryFromPath(pathname: string, search = ''): string {
  const fromPath = pathname.split('/').filter(Boolean)[1];
  return fromPath ?? new URLSearchParams(search).get('country') ?? '';
}

/** `/apply/i` is an invitation link: the country comes from the invitation (the token is in the fragment), not from the path. Country codes have two letters, so `i` is never one. */
export const isInvitationPath = (pathname: string, search = ''): boolean => countryFromPath(pathname, search).toLowerCase() === 'i';

/** The token after `#`, or ''. */
export const tokenFromHash = (hash: string): string => decodeURIComponent(hash.replace(/^#/, '')).trim();

export function detectLang(languages: readonly string[]): Lang {
  return (languages[0] ?? '').toLowerCase().startsWith('en') ? 'en' : 'ar';
}

/** What the household type settles about people, applied after every change so the family is not asked twice. */
function normalize(d: Draft): Draft {
  const withHeads = withHead(d);
  const headGender = headGenderFor(d.familyType);
  return {
    ...withHeads,
    members: (withHeads.members ?? []).map((m) => {
      if (m.role === 'head' && headGender) return { ...m, gender: headGender };
      if (m.role === 'spouse' && d.familyType === 'two_parents') return { ...m, gender: 'female' };
      return m;
    }),
  };
}

export function ApplyPage({ initialLang, countryCode }: { initialLang?: Lang; countryCode?: string }) {
  const invite = isInvitationPath(typeof location === 'undefined' ? '' : location.pathname, typeof location === 'undefined' ? '' : location.search);
  const [invited, setInvited] = useState<string | null>(null); // the country an invitation opened
  const pathCc = countryCode ?? countryFromPath(typeof location === 'undefined' ? '' : location.pathname, typeof location === 'undefined' ? '' : location.search);
  const cc = invite ? invited ?? '' : pathCc;
  const [lang, setLang] = useState<Lang>(initialLang ?? detectLang(typeof navigator === 'undefined' ? [] : navigator.languages ?? [navigator.language]));
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [config, setConfig] = useState<ApplyConfig | null>(null);
  const [draft, setDraftState] = useState<Draft>({});
  /** The form version's settings: a resumed draft's own version, or the published one for a new application ({}: today's form). */
  const [overrides, setOverrides] = useState<FormOverrides>({});
  const [step, setStep] = useState(0);
  const [errors, setErrors] = useState<Errors>({});
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const latest = useRef<Draft>({});
  const csrf = useRef('');
  const submitKey = useRef<string | null>(null);
  const turnstileHost = useRef<HTMLDivElement>(null);

  const setDraft = useCallback((d: Draft): void => {
    latest.current = d;
    setDraftState(d);
  }, []);

  // the page's language and direction (Arabic first, right to left)
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.title = t(lang, 'title');
  }, [lang]);

  const onRefused = useCallback((e: ApplyError): void => {
    if (e.code === 'draft_expired') setPhase({ kind: 'expired' });
    else if (e.code === 'applications_closed') setPhase({ kind: 'closed', message: (e.body.message as Bilingual | undefined) ?? null });
    else if (e.code === 'invalid_id_number') {
      const i = (latest.current.members ?? []).findIndex((m) => m.key === e.body.memberKey);
      setStep(1);
      if (i >= 0) setErrors({ [`members.${i}.idNumber`]: 'idInvalid' });
    }
  }, []);

  /** What was saved leaves memory: an ID number becomes its last four (the server holds it sealed). */
  const onSaved = useCallback((saved: Draft): void => {
    const sentIds = new Map((saved.members ?? []).filter((m) => m.idNumber !== undefined).map((m) => [m.key, m.idNumber as string]));
    if (sentIds.size === 0) return;
    const cur = latest.current;
    const next: Draft = {
      ...cur,
      members: (cur.members ?? []).map((m) => {
        if (sentIds.get(m.key) === undefined || m.idNumber !== sentIds.get(m.key)) return m;
        const { idNumber, ...rest } = m;
        return idNumber.trim() === '' ? { ...rest, idLast4: undefined } : { ...rest, idLast4: last4(idNumber) };
      }),
    };
    setDraft(next);
  }, [setDraft]);

  const saver = useSaver({ cc, csrf, latest, onSaved, onRefused });
  const touch = saver.touch;

  // open: the config (country, open or paused, wording, CSRF), then the draft behind the cookie, if there is one
  const open = useCallback(async (fresh = false): Promise<void> => {
    setPhase({ kind: 'loading' });
    try {
      let code = pathCc;
      let inviteLang: Lang | null = null;
      let earlierExpired = false;
      if (invite) {
        // the link's token comes from the fragment and goes in the body; the answer sets the draft cookie (a resumed draft, or a new one with the name and number filled in)
        const token = tokenFromHash(location.hash);
        if (!token) return setPhase({ kind: 'invalid' });
        const r = await openInvitation(token);
        code = r.countryCode;
        inviteLang = r.language;
        earlierExpired = r.earlierAnswersExpired;
        setInvited(code);
        setLang(r.language);
      }
      const cfg = await getConfig(code);
      csrf.current = cfg.csrfToken;
      setConfig(cfg);
      if (!cfg.applicationsOpen) return setPhase({ kind: 'closed', message: cfg.pausedMessage });
      let start: Draft = { lang: inviteLang ?? lang };
      let form: { version: number | null; overrides: FormOverrides } = { version: null, overrides: {} };
      if (!fresh || invite) {
        const saved = await getDraft(code);
        form = { version: saved.formVersion ?? null, overrides: saved.overrides ?? {} };
        if (saved.draft) {
          start = { ...saved.draft, lang: saved.draft.lang ?? lang };
          setStep(Math.min(saved.draft.step ?? 0, 3));
          if (saved.draft.lang) setLang(saved.draft.lang);
        }
      } else {
        // a fresh start reads no draft: the published form only (if it cannot be read, today's form)
        form = await getForm(code).catch(() => form);
      }
      if (form.version !== null) start = { ...start, formVersion: form.version };
      setOverrides(form.overrides);
      setDraft(normalize(start));
      if (earlierExpired) setNotice(t(inviteLang ?? lang, 'earlierExpired'));
      setPhase({ kind: 'ready' });
    } catch (e) {
      if (e instanceof ApplyError && e.code === 'invitation_replaced') setPhase({ kind: 'invitation', why: 'replaced' });
      else if (e instanceof ApplyError && e.code === 'invitation_expired') setPhase({ kind: 'invitation', why: 'inviteExpired' });
      else if (e instanceof ApplyError && e.code === 'invitation_submitted') setPhase({ kind: 'invitation', why: 'inviteSubmitted' });
      else if (e instanceof ApplyError && e.code === 'applications_closed') setPhase({ kind: 'closed', message: (e.body.message as Bilingual | undefined) ?? null });
      else if (e instanceof ApplyError && e.status === 404) setPhase({ kind: 'invalid' });
      else if (e instanceof ApplyError && e.code === 'draft_expired') setPhase({ kind: 'expired' });
      else setPhase({ kind: 'failed' });
    }
  }, [pathCc, invite]);
  useEffect(() => { void open(); }, [open]);

  const update = useCallback((patch: Partial<Draft>): void => {
    const next = normalize({ ...latest.current, ...patch });
    setDraft(next);
    setErrors((prev) => (Object.keys(prev).length === 0 ? prev : pruned(prev, patch)));
  }, [setDraft]);

  const switchLang = (): void => {
    const next: Lang = lang === 'ar' ? 'en' : 'ar';
    setLang(next);
    update({ lang: next });
    touch();
  };

  // email is asked only where the country allows family email: required or not, it is not asked elsewhere
  const rules: FormOverrides = config?.familyEmailAllowed || !overrides.email ? overrides : { ...overrides, email: { ...overrides.email, required: false } };
  const label = (id: string, today: string): string => labelIn(overrides, id, lang, today);

  const turnstile = useTurnstile(phase.kind === 'ready' && step === 3 ? config?.turnstileSiteKey ?? null : null, turnstileHost);

  const go = (to: number): void => {
    setErrors({});
    setNotice(null);
    setStep(to);
    update({ step: to });
    void saver.flushNow();
    window.scrollTo?.(0, 0);
  };

  const next = (): void => {
    const e = validateStep(step, latest.current, true, rules);
    if (Object.keys(e).length > 0) {
      setErrors(e);
      focusFirstError();
      return;
    }
    go(step + 1);
  };

  const send = async (): Promise<void> => {
    if (sending || !config) return;
    setNotice(null);
    const problem = firstProblemStep(latest.current, rules);
    if (problem) {
      setStep(problem.step);
      setErrors(problem.errors);
      setNotice(t(lang, 'checkAnswers'));
      focusFirstError();
      return;
    }
    const token = turnstile.required ? turnstile.token : TEST_TOKEN;
    if (!token) return;
    setSending(true);
    try {
      if (!(await saver.flushNow())) return void setNotice(t(lang, 'sendFailed'));
      submitKey.current ??= crypto.randomUUID();
      const r = await submitApplication(cc, csrf.current, submitKey.current, token);
      setDraft({});
      setPhase({ kind: 'done', reference: r.reference });
      window.scrollTo?.(0, 0);
    } catch (e) {
      handleSubmitError(e);
    } finally {
      setSending(false);
    }
  };

  const handleSubmitError = (e: unknown): void => {
    // a human-check token is single use and the server may have spent it: whatever went wrong, the next try needs a fresh one
    turnstile.reset();
    if (!(e instanceof ApplyError)) return setNotice(t(lang, 'sendFailed'));
    if (e.code === 'human_check_unavailable') return setNotice(t(lang, 'unavailable'));
    if (e.code === 'draft_expired') return setPhase({ kind: 'expired' });
    if (e.code === 'applications_closed') return setPhase({ kind: 'closed', message: (e.body.message as Bilingual | undefined) ?? null });
    if (e.code === 'human_check_failed') return setNotice(t(lang, 'humanFailed'));
    if (e.code === 'csrf_invalid' || e.code === 'bad_origin') return setNotice(t(lang, 'csrf'));
    if (e.status === 429) return setNotice(t(lang, 'tooMany'));
    if (e.code === 'application_incomplete' || e.code === 'application_invalid') {
      const fields = Array.isArray(e.body.fields) ? (e.body.fields as string[]) : [];
      const errs: Errors = {};
      for (const f of fields) errs[f] = f === 'members' ? 'onePerson' : f === 'privacyAccepted' ? 'mustAccept' : f.endsWith('dob') ? 'dobInvalid' : f === 'phone' ? 'phoneInvalid' : 'required';
      setStep(fields.length ? Math.min(...fields.map(stepOfField)) : 0);
      setErrors(errs);
      return setNotice(t(lang, e.code === 'application_invalid' ? 'invalidFields' : 'checkAnswers'));
    }
    setNotice(t(lang, 'sendFailed'));
  };

  const restart = (): void => {
    submitKey.current = null;
    setErrors({});
    setStep(0);
    void open(true);
  };

  const header = (
    <header className="apl-head">
      <div className="apl-head-bar">
        <button type="button" className="apl-lang" onClick={switchLang} aria-label={t(lang, 'switchLabel')} lang={lang === 'en' ? 'ar' : 'en'}>{t(lang, 'switchTo')}</button>
      </div>
      <img className="apl-logo" src="/brand/card-logo-navy.png" alt="Third Pillar" width="140" height="34" />
      <h1 className="apl-title">{t(lang, 'title')}</h1>
      {config ? <p className="apl-country">{t(lang, 'countryLabel', { country: lang === 'ar' ? config.country.nameAr : config.country.nameEn })}</p> : null}
      {phase.kind === 'ready' && step === 0 ? <p className="apl-intro">{t(lang, 'intro')}</p> : null}
    </header>
  );

  const notice1 = ((): JSX.Element | null => {
    if (phase.kind === 'loading') return <p className="apl-loading" role="status">{t(lang, 'loading')}</p>;
    if (phase.kind === 'failed') return (
      <section className="apl-card apl-notice" role="alert" data-testid="notice-failed">
        <p>{t(lang, 'loadFailed')}</p>
        <button type="button" className="apl-primary" onClick={() => void open()}>{t(lang, 'retry')}</button>
      </section>
    );
    if (phase.kind === 'invalid') return <ApplicationsClosed lang={lang} kind="invalid" helpline={config?.helpline} />;
    if (phase.kind === 'closed') return <ApplicationsClosed lang={lang} kind="closed" message={phase.message} helpline={config?.helpline} />;
    if (phase.kind === 'invitation') return <ApplicationsClosed lang={lang} kind={phase.why} helpline={config?.helpline} />;
    if (phase.kind === 'expired') return <ApplicationsClosed lang={lang} kind="expired" onRestart={restart} />;
    if (phase.kind === 'done') return <Submitted lang={lang} reference={phase.reference} />;
    return null;
  })();

  if (phase.kind !== 'ready' || !config) {
    return <main className="apl" data-testid="apply-page">{header}<div className="apl-body">{notice1}</div></main>;
  }

  const names = tt(lang).steps;
  const pct = Math.round(((step + 1) / 4) * 100);
  const common = { lang, draft, errors, update, blur: touch, label };
  return (
    <main className="apl" data-testid="apply-page" data-step={step}>
      {header}
      <div className="apl-body">
        <div className="apl-progress">
          <div className="apl-progress-text"><span>{t(lang, 'stepOf', { n: step + 1, total: 4, name: names[step] as string })}</span><span>{pct}%</span></div>
          <div className="apl-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={t(lang, 'stepOf', { n: step + 1, total: 4, name: names[step] as string })}>
            <div className="apl-bar-fill" style={{ inlineSize: `${pct}%` }} />
          </div>
          <p className="apl-save" role="status" data-status={saver.status}>
            {saver.status === 'saving' ? t(lang, 'saving') : saver.status === 'saved' ? t(lang, 'saved') : saver.status === 'retry' ? t(lang, 'saveRetry') : t(lang, 'savedNote')}
          </p>
        </div>
        {notice && step !== 3 ? <p className="apl-banner" role="alert">{notice}</p> : null}
        {step === 0 ? <StepHousehold {...common} /> : null}
        {step === 1 ? <StepMembers {...common} /> : null}
        {step === 2 ? <StepContact {...common} config={config} /> : null}
        {step === 3 ? <StepReview lang={lang} draft={draft} label={label} goTo={go} turnstileHost={turnstileHost} checking={turnstile.required && !turnstile.token && !turnstile.failed} checkFailed={turnstile.failed} notice={notice} /> : null}
        <div className="apl-nav">
          {step > 0 ? <button type="button" className="apl-secondary" onClick={() => go(step - 1)}>{t(lang, 'back')}</button> : <span />}
          {step < 3 ? (
            <button type="button" className="apl-primary" onClick={next}>{t(lang, 'next')}</button>
          ) : (
            <button type="button" className="apl-primary" onClick={() => void send()} disabled={sending || (turnstile.required && !turnstile.token)} aria-busy={sending}>
              {sending ? t(lang, 'sending') : t(lang, 'send')}
            </button>
          )}
        </div>
        <p className="apl-footnote">{t(lang, 'footnote')}</p>
      </div>
    </main>
  );
}

/** An answer being corrected clears its own error (and only that one). */
function pruned(errors: Errors, patch: Partial<Draft>): Errors {
  const out: Errors = { ...errors };
  for (const k of Object.keys(patch)) {
    delete out[k];
    if (k === 'members') for (const e of Object.keys(out)) if (e.startsWith('members')) delete out[e];
  }
  return out;
}

function focusFirstError(): void {
  requestAnimationFrame(() => {
    const el = document.querySelector<HTMLElement>('[data-invalid="true"] input, [data-invalid="true"] select, [data-invalid="true"] textarea');
    el?.focus();
  });
}

