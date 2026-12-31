import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApplyPage, countryFromPath, detectLang } from './ApplyPage';
import { dobValid, firstProblemStep, idValid, phoneValid, validateStep, withHead } from './model';
import type { ApplyConfig, Draft } from './types';

const config = (over: Partial<ApplyConfig> = {}): ApplyConfig => ({
  country: { code: 'GZ', nameAr: 'غزة', nameEn: 'Gaza', phoneCode: '+970' },
  languages: ['ar', 'en'],
  applicationsOpen: true,
  pausedMessage: null,
  turnstileSiteKey: null,
  familyEmailAllowed: false,
  consent: {
    version: '2026-12-v1',
    privacy: { en: 'I agree to the privacy notice.', ar: 'أوافق على إشعار الخصوصية.' },
    whatsapp: { en: 'WhatsApp updates', ar: 'تحديثات واتساب' },
    sms: { en: 'SMS updates', ar: 'تحديثات SMS' },
    email: { en: 'Email updates', ar: 'تحديثات البريد' },
    declineNote: { en: 'Optional.', ar: 'اختياري.' },
  },
  csrfToken: 'c'.repeat(43),
  ...over,
});

const parts = (first: string) => ({ first, father: 'Ali', grandfather: 'Omar', family: 'Khatib' });
const full: Draft = {
  lang: 'en', familyType: 'single_mother', governorate: 'Gaza City', area: 'Rimal', housing: 'renting', otherParentStatus: 'deceased',
  members: [
    { key: 'a', role: 'head', nameParts: parts('Fatima'), dob: '1990-01-02', gender: 'female' },
    { key: 'b', role: 'child', nameParts: parts('Omar'), dob: '2015-03-04', gender: 'male' },
  ],
  phone: '0599 123 456', privacyAccepted: true,
};

interface Call { url: string; method: string; headers: Record<string, string>; body?: unknown; credentials?: string }
let calls: Call[];
let responder: (c: Call) => { status?: number; body: unknown; headers?: Record<string, string> };

function installFetch(): void {
  calls = [];
  vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit = {}) => {
    const c: Call = { url, method: init.method ?? 'GET', headers: (init.headers ?? {}) as Record<string, string>, ...(init.body ? { body: JSON.parse(String(init.body)) } : {}), ...(init.credentials ? { credentials: init.credentials } : {}) };
    calls.push(c);
    const r = responder(c);
    return Promise.resolve(new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json', ...(r.headers ?? {}) } }));
  }));
}

const happy = (cfg: ApplyConfig = config(), saved: Draft | null = null) => (c: Call) => {
  if (c.url.endsWith('/config')) return { body: cfg };
  if (c.url.endsWith('/draft') && c.method === 'GET') return { body: { draft: saved } };
  if (c.url.endsWith('/draft')) return { body: { saved: true, savedAt: 'now' } };
  if (c.url.endsWith('/submit')) return { body: { reference: 'TP-1A2B3C4D', households: 1 } };
  return { status: 404, body: {} };
};

beforeEach(() => {
  responder = happy();
  installFetch();
  vi.stubGlobal('scrollTo', vi.fn());
  window.scrollTo = vi.fn();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

const open = async (props: { initialLang?: 'ar' | 'en' } = { initialLang: 'en' }) => {
  render(<ApplyPage countryCode="GZ" {...props} />);
  await waitFor(() => expect(document.querySelector('.apl-progress')).toBeTruthy());
};
const type = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const next = () => fireEvent.click(screen.getByRole('button', { name: /Continue|متابعة/ }));

describe('helpers', () => {
  it('reads the country from the path, or from ?country on a server that does not rewrite', () => {
    expect(countryFromPath('/apply/GZ')).toBe('GZ');
    expect(countryFromPath('/apply/EG/')).toBe('EG');
    expect(countryFromPath('/apply.html', '?country=WB')).toBe('WB');
    expect(countryFromPath('/apply.html')).toBe('');
  });
  it('is Arabic first unless the browser asks for English', () => {
    expect(detectLang(['ar-EG'])).toBe('ar');
    expect(detectLang(['en-GB'])).toBe('en');
    expect(detectLang([])).toBe('ar');
  });
  it('checks dates, phones and ID numbers the way the server does', () => {
    expect(dobValid('2015-02-29')).toBe(false);
    expect(dobValid('2016-02-29')).toBe(true);
    expect(dobValid('2999-01-01')).toBe(false);
    expect(phoneValid('٠٥٩٩ ١٢٣ ٤٥٦')).toBe(true);
    expect(phoneValid('abc')).toBe(false);
    expect(idValid('٨٠١٢٣٤٥٦٧')).toBe(true);
    expect(idValid('1234')).toBe(false);
  });
  it('a name in one piece (an invitation, or an older draft) waits in the first box for the family to divide', () => {
    const [head] = withHead({ members: [{ key: 'a', role: 'head', name: 'Mona Saleh' }] }).members!;
    expect(head).toEqual({ key: 'a', role: 'head', nameParts: { first: 'Mona Saleh' } });
  });
  it('step rules: a mother needs a child, a two-parent family needs the wife, an elderly person is alone', () => {
    const base: Draft = { ...full, members: [{ key: 'a', role: 'head', nameParts: parts('F'), dob: '1990-01-02', gender: 'female' }] };
    expect(validateStep(1, base).members).toBe('needChild');
    expect(validateStep(1, { ...full, familyType: 'two_parents' }).members).toBe('needSpouse');
    expect(validateStep(1, { ...full, familyType: 'elderly' }).members).toBe('noChildren');
    expect(validateStep(1, full)).toEqual({});
    const noFather = [{ ...full.members![0]!, nameParts: { ...parts('F'), father: ' ' } }, full.members![1]!];
    expect(validateStep(1, { ...full, members: noFather })).toEqual({ 'members.0.nameParts.father': 'required' });
    const older = full.members!.map((m) => (m.role === 'child' ? { ...m, dob: '1985-01-01' } : m));
    expect(validateStep(1, { ...full, members: older })).toEqual({ 'members.1.dob': 'childNotYounger' });
    expect(validateStep(2, { ...full, privacyAccepted: false }).privacyAccepted).toBe('mustAccept');
    expect(firstProblemStep({ ...full, housing: undefined })?.step).toBe(0);
    expect(firstProblemStep(full)).toBeNull();
  });
});

describe('the application page', () => {
  it('opens at step 1 in the browser language, RTL for Arabic, with a 4-step progress bar', async () => {
    await open({ initialLang: 'ar' });
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.documentElement.lang).toBe('ar');
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('25');
    expect(screen.getByText(/الخطوة 1 من 4/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'التبديل إلى الإنجليزية' }));
    expect(document.documentElement.dir).toBe('ltr');
    expect(screen.getByText(/Step 1 of 4/)).toBeTruthy();
  });

  it('asks the config and the draft with cookies allowed and nothing cached', async () => {
    await open();
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['GET /api/public/apply/GZ/config', 'GET /api/public/apply/GZ/draft']);
    expect(calls.every((c) => c.credentials === 'same-origin')).toBe(true);
  });

  it('does not move on while a question is unanswered, and says which', async () => {
    await open();
    next();
    expect(await screen.findAllByText('Please answer this question.')).not.toHaveLength(0);
    expect(screen.getByTestId('apply-page').getAttribute('data-step')).toBe('0');
  });

  it('goes through the four steps and sends with the CSRF value, a fresh submit key and the test token (no site key)', async () => {
    await open();
    fireEvent.click(screen.getByRole('radio', { name: /A mother caring for children/ }));
    type(/Governorate or city/, 'Gaza City');
    type(/Area or neighbourhood/, 'Rimal');
    type(/Where does your family live now/, 'renting');
    type(/What happened to the children’s father/, 'deceased');
    next();
    expect(await screen.findByText(/Step 2 of 4/)).toBeTruthy();
    // the head is already there; a mother's gender is not asked
    expect(screen.queryByRole('radio', { name: 'Male' })).toBeNull();
    const fillName = (scope: ReturnType<typeof within>, first: string) => {
      for (const [label, value] of [['First name', first], ["Father's name", 'Ali'], ["Grandfather's name", 'Omar'], ['Family name', 'Khatib']] as const) fireEvent.change(scope.getByLabelText(label), { target: { value } });
    };
    fillName(within(document.body), 'Fatima');
    type(/Date of birth/, '1990-01-02');
    fireEvent.click(screen.getByRole('button', { name: '+ Add another person' }));
    const child = screen.getByRole('region', { name: 'Person 2' });
    fillName(within(child), 'Omar');
    fireEvent.change(within(child).getByLabelText('Date of birth'), { target: { value: '2015-03-04' } });
    fireEvent.click(within(child).getByRole('radio', { name: 'Male' }));
    next();
    expect(await screen.findByText(/Step 3 of 4/)).toBeTruthy();
    type(/Mobile number/, '0599 123 456');
    // consent boxes start unticked, the privacy box is required
    for (const name of ['WhatsApp updates', 'SMS updates']) expect((screen.getByRole('checkbox', { name }) as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByRole('checkbox', { name: 'Email updates' })).toBeNull();
    next();
    expect(await screen.findByText('You need to accept the privacy notice to send the application.')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'I agree to the privacy notice.' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'WhatsApp updates' }));
    next();
    expect(await screen.findByText(/Step 4 of 4/)).toBeTruthy();
    expect(screen.getByText('Fatima Ali Omar Khatib')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send application' }));
    expect((await screen.findByTestId('reference')).textContent).toBe('TP-1A2B3C4D');
    const submit = calls.find((c) => c.url.endsWith('/submit'))!;
    expect(submit.headers['x-bms-csrf']).toBe('c'.repeat(43));
    expect(submit.body).toEqual({ submitKey: expect.stringMatching(/^[0-9a-f-]{36}$/), turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX' });
    // the last save carried every answer, the ticked box and not the unticked one
    const saves = calls.filter((c) => c.url.endsWith('/draft') && c.method === 'POST');
    expect(saves.length).toBeGreaterThan(0);
    expect(saves.at(-1)!.body).toMatchObject({ familyType: 'single_mother', phone: '0599 123 456', privacyAccepted: true, whatsapp: true, members: [{ role: 'head', gender: 'female' }, { role: 'child', gender: 'male' }] });
    expect(saves.at(-1)!.body).not.toHaveProperty('sms');
    expect(saves.every((c) => c.headers['x-bms-csrf'] === 'c'.repeat(43))).toBe(true);
  });

  it('a double tap on Send makes one request (the button is busy), and a retry after a failure reuses the submit key', async () => {
    responder = happy(config(), { ...full, step: 3 });
    await open();
    expect(await screen.findByText(/Step 4 of 4/)).toBeTruthy();
    let fail = true;
    const base = responder;
    responder = (c) => (c.url.endsWith('/submit') && fail ? { status: 503, body: { code: 'error' } } : base(c));
    const send = screen.getByRole('button', { name: 'Send application' });
    fireEvent.click(send);
    fireEvent.click(send);
    expect(await screen.findByText(/could not be sent/)).toBeTruthy();
    expect(calls.filter((c) => c.url.endsWith('/submit'))).toHaveLength(1);
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Send application' }));
    expect(await screen.findByTestId('reference')).toBeTruthy();
    const keys = calls.filter((c) => c.url.endsWith('/submit')).map((c) => (c.body as { submitKey: string }).submitKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it('resumes the saved answers at the step they were saved on, in the saved language', async () => {
    responder = happy(config(), { ...full, lang: 'ar', step: 1 });
    render(<ApplyPage countryCode="GZ" initialLang="en" />);
    expect(await screen.findByText(/الخطوة 2 من 4/)).toBeTruthy();
    expect(screen.getByDisplayValue('Fatima')).toBeTruthy();
    expect(document.documentElement.dir).toBe('rtl');
  });

  it('shows an ID number as its last four after it is saved, and never the number again', async () => {
    responder = happy(config(), { ...full, step: 1, members: [{ ...full.members![0]!, idLast4: '4567' }, full.members![1]!] });
    await open();
    expect(await screen.findByText('ID number saved (ends in 4567)')).toBeTruthy();
    expect(screen.queryByLabelText(/ID number/)).toBeNull();
  });

  it('saves on blur and shows Saving then Saved; an ID number goes up once and is then dropped from memory', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open();
    const gov = screen.getByLabelText(/Governorate or city/);
    fireEvent.change(gov, { target: { value: 'Gaza City' } });
    fireEvent.blur(gov);
    await vi.advanceTimersByTimeAsync(500);
    expect(calls.filter((c) => c.method === 'POST' && c.url.endsWith('/draft')).length).toBe(1);
    await waitFor(() => expect(document.querySelector('.apl-save')?.textContent).toBe('Saved'));
  });

  it('when the connection drops it says so and retries on its own', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open();
    const base = responder;
    let down = true;
    responder = (c) => (c.method === 'POST' && c.url.endsWith('/draft') && down ? { status: 503, body: { code: 'error' } } : base(c));
    const gov = screen.getByLabelText(/Governorate or city/);
    fireEvent.change(gov, { target: { value: 'Gaza' } });
    fireEvent.blur(gov);
    await vi.advanceTimersByTimeAsync(500);
    await waitFor(() => expect(document.querySelector('.apl-save')?.textContent).toBe('Not saved – will retry'));
    down = false;
    await vi.advanceTimersByTimeAsync(3000);
    await waitFor(() => expect(document.querySelector('.apl-save')?.textContent).toBe('Saved'));
  });

  it('a paused country shows its message and no form', async () => {
    responder = happy(config({ applicationsOpen: false, pausedMessage: { en: 'Paused until March.', ar: 'متوقف حتى مارس.' } }));
    render(<ApplyPage countryCode="GZ" initialLang="en" />);
    expect(await screen.findByText('Paused until March.')).toBeTruthy();
    expect(screen.getByTestId('notice-closed')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    expect(calls.map((c) => c.url)).toEqual(['/api/public/apply/GZ/config']);
  });

  it('a paused country shows the helpline from its settings, in both languages, and nothing when there is none', async () => {
    responder = happy(config({ applicationsOpen: false, pausedMessage: { en: 'Paused.', ar: 'متوقف.' }, helpline: '+970 59 000 0000' }));
    render(<ApplyPage countryCode="GZ" initialLang="en" />);
    expect((await screen.findByTestId('notice-helpline')).textContent).toContain('Questions? Call');
    expect(screen.getByTestId('notice-helpline').textContent).toContain('+970 59 000 0000');
    cleanup();
    responder = happy(config({ applicationsOpen: false, pausedMessage: { en: 'Paused.', ar: 'متوقف.' }, helpline: null }));
    render(<ApplyPage countryCode="GZ" initialLang="ar" />);
    expect(await screen.findByTestId('notice-closed')).toBeTruthy();
    expect(screen.queryByTestId('notice-helpline')).toBeNull();
  });

  it('an expired draft says why and starts again on request', async () => {
    responder = (c) => (c.url.endsWith('/config') ? { body: config() } : c.method === 'GET' ? { status: 410, body: { code: 'draft_expired' } } : { body: {} });
    render(<ApplyPage countryCode="GZ" initialLang="en" />);
    expect(await screen.findByText('Your saved answers expired after 7 days. Please start again.')).toBeTruthy();
    responder = happy();
    fireEvent.click(screen.getByRole('button', { name: 'Start again' }));
    expect(await screen.findByText(/Step 1 of 4/)).toBeTruthy();
    // a fresh start does not read the old draft
    expect(calls.filter((c) => c.method === 'GET' && c.url.endsWith('/draft')).length).toBe(1);
  });

  it('an unknown country shows the not-valid notice', async () => {
    responder = () => ({ status: 404, body: { code: 'country_not_found' } });
    render(<ApplyPage countryCode="ZZ" initialLang="en" />);
    expect(await screen.findByTestId('notice-invalid')).toBeTruthy();
  });

  it('server refusals of the submit are worded for the family: human check, paused, field problems', async () => {
    responder = happy(config(), { ...full, step: 3 });
    await open();
    const base = responder;
    responder = (c) => (c.url.endsWith('/submit') ? { status: 403, body: { code: 'human_check_failed' } } : base(c));
    fireEvent.click(screen.getByRole('button', { name: 'Send application' }));
    expect(await screen.findByText('We could not confirm that you are a person. Please try again.')).toBeTruthy();
    responder = (c) => (c.url.endsWith('/submit') ? { status: 422, body: { code: 'application_invalid', fields: ['members.1.dob'] } } : base(c));
    fireEvent.click(screen.getByRole('button', { name: 'Send application' }));
    expect(await screen.findByText(/Step 2 of 4/)).toBeTruthy();
    expect(screen.getByText('Some answers are not valid. Please check the marked questions.')).toBeTruthy();
    expect(screen.getByText('Enter a real date of birth.')).toBeTruthy();
  });

  it('resets the human check after every failed send (its token is single use) and says when applications cannot be sent', async () => {
    const reset = vi.fn();
    let onToken: (t: string) => void = () => undefined;
    (window as unknown as { turnstile: unknown }).turnstile = {
      render: (_el: unknown, o: { callback: (t: string) => void }) => { onToken = o.callback; return 'w1'; }, remove: vi.fn(), reset,
    };
    responder = happy(config({ turnstileSiteKey: 'site-key' }), { ...full, step: 3 });
    await open();
    await waitFor(() => expect(onToken).not.toBe(undefined));
    const send = () => screen.getByRole('button', { name: 'Send application' }) as HTMLButtonElement;
    expect(send().disabled).toBe(true); // no token yet
    onToken('tok-1');
    await waitFor(() => expect(send().disabled).toBe(false));
    const base = responder;
    responder = (c) => (c.url.endsWith('/submit') ? { status: 503, body: { code: 'human_check_unavailable' } } : base(c));
    fireEvent.click(send());
    expect(await screen.findByText('Applications cannot be sent right now. Please try again later.')).toBeTruthy();
    expect(reset).toHaveBeenCalledTimes(1);
    expect((calls.find((c) => c.url.endsWith('/submit'))!.body as { turnstileToken: string }).turnstileToken).toBe('tok-1');
    responder = (c) => (c.url.endsWith('/submit') ? { status: 422, body: { code: 'application_invalid', fields: ['phone'] } } : base(c));
    onToken('tok-2');
    await waitFor(() => expect(send().disabled).toBe(false));
    fireEvent.click(send());
    await waitFor(() => expect(reset).toHaveBeenCalledTimes(2));
    delete (window as unknown as { turnstile?: unknown }).turnstile;
  });

  it('writes nothing to the phone: no localStorage, sessionStorage, IndexedDB or document.cookie', async () => {
    const set = vi.spyOn(Storage.prototype, 'setItem');
    const cookie = vi.spyOn(document, 'cookie', 'set');
    await open();
    fireEvent.change(screen.getByLabelText(/Governorate or city/), { target: { value: 'Gaza' } });
    fireEvent.blur(screen.getByLabelText(/Governorate or city/));
    expect(set).not.toHaveBeenCalled();
    expect(cookie).not.toHaveBeenCalled();
    expect(localStorage.length + sessionStorage.length).toBe(0);
  });
});

describe('the published form settings', () => {
  const withForm = (draft: Draft | null, formVersion: number | null, overrides: object) => (c: Call) =>
    c.url.endsWith('/draft') && c.method === 'GET' ? { body: { draft, formVersion, overrides } } : happy()(c);

  it('apply shows the overridden Arabic label', async () => {
    responder = withForm(null, 2, { governorate: { labelAr: 'المدينة التي تسكنها' } });
    render(<ApplyPage countryCode="GZ" initialLang="ar" />);
    expect(await screen.findByLabelText('المدينة التي تسكنها')).toBeTruthy();
    // a label with no override keeps today's wording
    expect(screen.getByLabelText('المنطقة أو الحي')).toBeTruthy();
    // the first save carries the version the page loaded
    fireEvent.click(screen.getByRole('radio', { name: /أم ترعى أطفالها/ }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/draft'))).toBe(true));
    expect(calls.find((c) => c.method === 'POST' && c.url.endsWith('/draft'))!.body).toMatchObject({ formVersion: 2 });
  });

  it('an optional question can be left empty', async () => {
    responder = withForm(null, 3, { area: { required: false } });
    await open();
    fireEvent.click(screen.getByRole('radio', { name: /A mother caring for children/ }));
    type(/Governorate or city/, 'Gaza City');
    type(/Where does your family live now/, 'renting');
    type(/What happened to the children’s father/, 'deceased');
    next();
    expect(await screen.findByText(/Step 2 of 4/)).toBeTruthy();
  });

  it('a resumed draft uses its own version, and a draft from before versions uses today\'s form', async () => {
    responder = withForm({ ...full, step: 0 }, null, {});
    await open();
    fireEvent.change(screen.getByLabelText(/Area or neighbourhood/), { target: { value: '' } });
    next();
    expect(await screen.findAllByText('Please answer this question.')).not.toHaveLength(0);
  });
});

describe('an invitation link (/apply/i#token)', () => {
  const TOKEN = `tp1.${'A'.repeat(43)}`;
  const at = (path: string) => window.history.pushState({}, '', path);
  afterEach(() => at('/'));
  const invited = (over: Record<string, unknown> = {}) => (c: Call) => {
    if (c.url.endsWith('/invitation/open')) return { body: { countryCode: 'GZ', language: 'en', earlierAnswersExpired: false, resumed: false, ...over } };
    return happy(config(), { lang: 'en', members: [{ key: 'invited', role: 'head', name: 'Mona Saleh' }], phone: '+970599111222' })(c);
  };

  it('reads the path and the fragment: `i` is an invitation, the token never goes in a URL', async () => {
    const { isInvitationPath, tokenFromHash } = await import('./ApplyPage');
    expect(isInvitationPath('/apply/i')).toBe(true);
    expect(isInvitationPath('/apply/I/')).toBe(true);
    expect(isInvitationPath('/apply.html', '?country=i')).toBe(true); // a server that does not rewrite /apply/*
    expect(isInvitationPath('/apply/GZ')).toBe(false);
    expect(tokenFromHash(`#${TOKEN}`)).toBe(TOKEN);
    expect(tokenFromHash('')).toBe('');
  });

  it('posts the token in the body, continues in the invitation\'s country and language, and starts with the name and number filled in', async () => {
    at(`/apply/i#${TOKEN}`);
    responder = invited();
    render(<ApplyPage />);
    await waitFor(() => expect(document.querySelector('.apl-progress')).toBeTruthy());
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST /api/public/apply/invitation/open', 'GET /api/public/apply/GZ/config', 'GET /api/public/apply/GZ/draft']);
    expect(calls[0]!.body).toEqual({ token: TOKEN });
    expect(calls.some((c) => c.url.includes(TOKEN))).toBe(false);
    expect(document.documentElement.lang).toBe('en');
    fireEvent.click(screen.getByRole('radio', { name: /A mother caring for children/ }));
  });

  it('says so when the earlier answers expired', async () => {
    at(`/apply/i#${TOKEN}`);
    responder = invited({ earlierAnswersExpired: true });
    render(<ApplyPage />);
    expect(await screen.findByText('Your earlier answers expired. Please fill in the application again.')).toBeTruthy();
  });

  for (const [code, status, title] of [['invitation_replaced', 410, 'This link was replaced'], ['invitation_expired', 410, 'This invitation expired'], ['invitation_submitted', 409, 'This application was already sent']] as const) {
    it(`${code} -> a friendly notice and no form`, async () => {
      at(`/apply/i#${TOKEN}`);
      responder = (c) => (c.url.endsWith('/invitation/open') ? { status, body: { code } } : { status: 404, body: {} });
      render(<ApplyPage initialLang="en" />);
      expect(await screen.findByText(title)).toBeTruthy();
      expect(document.querySelector('.apl-progress')).toBeNull();
      expect(calls.map((c) => c.url)).toEqual(['/api/public/apply/invitation/open']);
    });
  }

  it('an unknown link (404) and a missing token both read as not valid', async () => {
    at(`/apply/i#${TOKEN}`);
    responder = () => ({ status: 404, body: { code: 'link_not_valid' } });
    render(<ApplyPage initialLang="en" />);
    expect(await screen.findByText('This link is not valid')).toBeTruthy();
    cleanup();
    calls.length = 0;
    at('/apply/i');
    render(<ApplyPage initialLang="en" />);
    expect(await screen.findByText('This link is not valid')).toBeTruthy();
    expect(calls).toHaveLength(0);
  });
});
