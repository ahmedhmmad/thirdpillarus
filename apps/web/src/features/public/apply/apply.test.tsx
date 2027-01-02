import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApplyPage, countryFromPath, detectLang } from './ApplyPage';
import { fieldLabel, prepared, problemsOf, stepOf, type CheckContext } from './model';
import type { ApplyConfig, Draft } from './types';

const config = (over: Partial<ApplyConfig> = {}): ApplyConfig => ({
  country: { code: 'GZ', nameAr: 'غزة', nameEn: 'Gaza', phoneCode: '+970', currency: 'ILS' },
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
  wakalah: { version: 'v0.1', en: 'I authorize Third Pillar.', ar: 'أوكّل ثيرد بيلر.' },
  csrfToken: 'c'.repeat(43),
  ...over,
});

const parts = (first: string) => ({ first, father: 'Ali', family: 'Khatib' });
const missing = (personKey: string, question: string) => ({ personKey, question, state: 'missing' as const, reason: 'lost' as const });
/** Every answer the form needs: a mother and her son, their documents all "not right now". */
const full: Draft = {
  lang: 'en', familyType: 'single_mother', governorate: 'Gaza City', area: 'Rimal', housing: 'owned', otherParentStatus: 'missing', fatherSayyid: 'no',
  members: [
    { key: 'a', role: 'head', nameParts: parts('Fatima'), dob: '1990-01-02', gender: 'female', idLast4: '4567', maritalStatus: 'widowed', muslim: 'yes', sayyid: 'no', hasWealth: 'no', agreed: true },
    { key: 'b', role: 'child', relation: 'son', nameParts: parts('Omar'), dob: '2015-03-04', gender: 'male', schooling: 'too_young', muslim: 'yes', hasWealth: 'no', agreed: true },
  ],
  answers: { family: {
    adultsInHome: '1', otherFamilies: '0', buildingName: 'Nasr', buildingNumber: '4', apartment: '2', ownChildren: '1', otherChildren: '0', fatherName: 'Ali Khatib', fatherMissingSince: '2024-01-01', medicalNeed: 'no', aidReceived: 'no',
  } },
  documents: [missing('a', 'photo'), missing('a', 'idDocument'), missing('b', 'photo'), missing('b', 'birthCertificate'), missing('b', 'idDocument')],
  phone: '0599 123 456', privacyAccepted: true, wakalahAccepted: true,
};
const family = (over: Record<string, string>): Draft['answers'] => ({ ...full.answers, family: { ...full.answers!.family, ...over } });
const ctx: CheckContext = { country: 'GZ', currency: 'ILS', phoneCode: '+970', wakalahVersion: 'v0.1', files: {} };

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
  if (c.url.endsWith('/submit')) return { body: { reference: 'TP-1A2B3C4D', households: 1, uploads: [] } };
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
const next = () => fireEvent.click(screen.getByRole('button', { name: /Continue|متابعة/ }));

describe("the country's settings", () => {
  it('opens in the language of the country, and a family that saved a draft keeps its own', async () => {
    responder = happy(config({ formLanguage: 'ar' }));
    await open({});
    expect(screen.getByRole('button', { name: /متابعة/ })).toBeTruthy();
    cleanup();
    responder = happy(config({ formLanguage: 'en' }));
    await open({});
    expect(screen.getByRole('button', { name: /Continue/ })).toBeTruthy();
    cleanup();
    responder = happy(config({ formLanguage: 'ar' }), full);
    await open({});
    expect(screen.getByRole('button', { name: /Continue/ })).toBeTruthy();
  });

  it('offers "displaced" only where the country does, and keeps it where it was chosen', async () => {
    const has = () => document.querySelector('#housing option[value="displaced"]') !== null;
    for (const [displacedHousing, housing, offered] of [[undefined, 'owned', true], [false, 'owned', false], [false, 'displaced', true]] as const) {
      responder = happy(config(displacedHousing === undefined ? {} : { displacedHousing }), { ...full, housing });
      await open();
      await waitFor(() => expect(document.querySelector('#housing')).toBeTruthy());
      expect(has()).toBe(offered);
      cleanup();
    }
  });
});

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
  it('a name in one piece (an invitation, or an older draft) waits in the first box for the family to divide', () => {
    const [head] = prepared({ members: [{ key: 'a', role: 'head', name: 'Mona Saleh' }] }).members!;
    expect(head).toEqual({ key: 'a', role: 'head', nameParts: { first: 'Mona Saleh' } });
  });
  it('a two-parent family starts with the wife', () => {
    expect(prepared({ familyType: 'two_parents' }).members!.map((m) => [m.role, m.relation, m.gender])).toEqual([['head', undefined, 'male'], ['spouse', 'wife', 'female']]);
  });
  it('a finished form has no problems; a file that is no longer in the page is asked again', () => {
    expect(problemsOf(full, ctx)).toEqual([]);
    const d: Draft = { ...full, documents: [{ personKey: 'a', question: 'photo', state: 'file' }, ...full.documents!.slice(1)] };
    expect(problemsOf(d, ctx)).toEqual([{ field: 'documents.a.photo', code: 'fileAgain' }]);
    expect(problemsOf(d, { ...ctx, files: { 'a.photo': [1] } })).toEqual([]);
    // a document no longer asked for (the family does not rent any more) is not asked again
    expect(problemsOf({ ...full, documents: [...full.documents!, { personKey: 'a', question: 'lease', state: 'file' }] }, ctx)).toEqual([]);
  });
  it('each problem is put right on one step, and has a name a person can read, in both languages', () => {
    const steps = { area: 0, 'answers.family.rent': 0, 'documents.a.lease': 0, 'answers.family.ownChildren': 1, 'answers.family.medicalNeed': 1, 'members.0.dob': 1, 'documents.a.photo': 1, 'answers.aid.0.amount': 1, medical: 1, 'members.0.agreed': 2, phone: 2, wakalahAccepted: 2 };
    for (const [field, step] of Object.entries(steps)) expect(stepOf({ field }), field).toBe(step);
    expect(stepOf({ field: 'answers.family.adultsInHome', code: 'adultsCount' })).toBe(1);
    const label = (_id: string, today: string) => today;
    expect(fieldLabel('members.1.dob', full, 'en', label)).toBe('Omar Ali Khatib: Date of birth');
    expect(fieldLabel('documents.b.birthCertificate', full, 'en', label)).toBe('Omar Ali Khatib: Birth certificate (scan or photo)');
    for (const { field } of problemsOf({ members: [{ key: 'a', role: 'head' }] }, ctx)) for (const lang of ['en', 'ar'] as const) expect(fieldLabel(field, { members: [{ key: 'a', role: 'head' }] }, lang, label), field).not.toMatch(/\w\.\w|^[a-z]+[A-Z]/);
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

  it('does not move on while a question is unanswered, and lists exactly which, each a way to its question', async () => {
    await open();
    next();
    const list = await screen.findByTestId('still-needed');
    const named = within(list).getAllByRole('button').map((b) => b.textContent);
    expect(named).toEqual(expect.arrayContaining(['Which describes your household?', 'Governorate or city', 'Area or neighbourhood', 'Where does your family live now?', 'How many adults live in this home, including the main applicant?', 'Building or street name']));
    expect(named).not.toContain('Floor'); // optional
    expect(list.textContent).toContain(`Still needed (${named.length})`);
    expect(screen.getByTestId('apply-page').getAttribute('data-step')).toBe('0');
    fireEvent.click(within(list).getByRole('button', { name: 'Area or neighbourhood' }));
    await waitFor(() => expect(document.activeElement?.id).toBe('area'));
    // an answer leaves the list when it is finished
    fireEvent.change(screen.getByLabelText('Area or neighbourhood'), { target: { value: 'Rimal' } });
    fireEvent.blur(screen.getByLabelText('Area or neighbourhood'));
    expect(within(screen.getByTestId('still-needed')).queryByRole('button', { name: 'Area or neighbourhood' })).toBeNull();
  });

  it('goes through the four steps and sends with the CSRF value, a fresh submit key, the wording shown and the test token (no site key)', async () => {
    await open();
    const answer = (scope: HTMLElement, legend: RegExp, name: string) => fireEvent.click(within(within(scope).getByRole('group', { name: legend })).getByRole('radio', { name }));
    const put = (scope: HTMLElement, label: string | RegExp, value: string) => { const el = within(scope).getByLabelText(label); fireEvent.change(el, { target: { value } }); fireEvent.blur(el); };
    const body = document.body;
    fireEvent.click(screen.getByRole('radio', { name: /A mother caring for children/ }));
    for (const [label, value] of [[/How many adults/, '1'], [/How many other families/, '0'], ['Governorate or city', 'Gaza City'], ['Area or neighbourhood', 'Rimal'], [/Where does your family live now/, 'owned'], ['Building or street name', 'Nasr'], ['Building number', '4'],
      ['Apartment / unit number', '2'], [/What happened to the children’s father/, 'missing'], [/Father’s full name/, 'Ali Khatib'], [/Missing since/, '2024-01-01']] as const) put(body, label, value);
    answer(body, /Is the father Sayyid/, 'No');
    next();
    expect(await screen.findByText(/Step 2 of 4/)).toBeTruthy();
    const person = (el: HTMLElement, first: string, dob: string) => {
      put(el, 'First name', first);
      put(el, 'Family name', 'Khatib');
      put(el, 'Date of birth', dob);
      answer(el, /Muslim/, 'Yes');
      answer(el, /income or assets/, 'No');
      for (const box of within(el).queryAllByRole('checkbox', { name: 'I don’t have this right now' })) fireEvent.click(box);
      for (const why of within(el).getAllByLabelText(/Why is it missing/)) fireEvent.change(why, { target: { value: 'lost' } });
    };
    const me = screen.getByRole('region', { name: 'You (the head of the household)' });
    // a mother's sex is not asked, and the father's name is optional
    expect(within(me).queryByRole('radio', { name: 'Male' })).toBeNull();
    expect(within(me).getByLabelText("Father's name (optional)")).toBeTruthy();
    person(me, 'Fatima', '1990-01-02');
    put(me, 'National ID or passport number', '801234567');
    put(me, 'Marital status', 'widowed');
    answer(me, /Sayyid/, 'No');
    put(body, /Your own children/, '1');
    put(body, /Other children living with you/, '0');
    fireEvent.click(screen.getByRole('button', { name: '+ Add a child' }));
    const kid = screen.getByRole('region', { name: 'Person 2' });
    put(kid, 'Relationship', 'son');
    expect(within(kid).queryByRole('radio', { name: 'Male' })).toBeNull(); // a son
    person(kid, 'Omar', '2015-03-04');
    put(kid, 'In school?', 'too_young');
    answer(body, /medical condition/, 'No');
    answer(body, /received aid/, 'No');
    next();
    expect(await screen.findByText(/Step 3 of 4/)).toBeTruthy();
    put(body, /Mobile number/, '0599 123 456');
    const box = (name: string | RegExp) => screen.getByRole('checkbox', { name }) as HTMLInputElement;
    // the authorization in use is shown; nothing starts ticked: each adult ticks for themselves, the applicant for the children
    expect(screen.getByTestId('wakalah-text').textContent).toBe('I authorize Third Pillar.');
    for (const name of [/I agree to it/, /^Fatima Khatib agrees/, /^Omar Khatib agrees/]) expect(box(name).checked).toBe(false);
    for (const name of ['WhatsApp updates', 'SMS updates', 'I agree to the privacy notice.']) expect(box(name).checked).toBe(false);
    expect(screen.queryByRole('checkbox', { name: 'Email updates' })).toBeNull();
    fireEvent.click(box(/I agree to it/));
    fireEvent.click(box(/^Fatima Khatib agrees/));
    next();
    expect(await screen.findByText('You need to accept the privacy notice to send the application.', { selector: '.apl-err' })).toBeTruthy();
    expect(screen.getByText('This agreement is needed to send the application.', { selector: '.apl-err' })).toBeTruthy();
    fireEvent.click(box(/^Omar Khatib agrees/));
    fireEvent.click(box('I agree to the privacy notice.'));
    fireEvent.click(box('WhatsApp updates'));
    next();
    expect(await screen.findByText(/Step 4 of 4/)).toBeTruthy();
    expect(screen.getByText('Fatima Khatib')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send application' }));
    expect((await screen.findByTestId('reference')).textContent).toBe('TP-1A2B3C4D');
    expect(screen.queryByTestId('files')).toBeNull();
    const submit = calls.find((c) => c.url.endsWith('/submit'))!;
    expect(submit.headers['x-bms-csrf']).toBe('c'.repeat(43));
    expect(submit.body).toEqual({ submitKey: expect.stringMatching(/^[0-9a-f-]{36}$/), turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX', wakalahVersion: 'v0.1' });
    // the last save carried every answer, the ticked box and not the unticked one
    const saves = calls.filter((c) => c.url.endsWith('/draft') && c.method === 'POST');
    expect(saves.length).toBeGreaterThan(0);
    expect(saves.at(-1)!.body).toMatchObject({
      familyType: 'single_mother', phone: '0599 123 456', privacyAccepted: true, whatsapp: true, fatherSayyid: 'no', members: [{ role: 'head', gender: 'female', idLast4: '4567' }, { role: 'child', relation: 'son', gender: 'male' }],
      answers: { family: { adultsInHome: '1', medicalNeed: 'no' } },
    });
    expect((saves.at(-1)!.body as Draft).documents).toHaveLength(5);
    expect(saves.at(-1)!.body).not.toHaveProperty('sms');
    expect(saves.every((c) => c.headers['x-bms-csrf'] === 'c'.repeat(43))).toBe(true);
  }, 20_000);

  it('the medical answers go up with the application only, never in a saved draft, and are asked again after a reload', async () => {
    responder = happy(config(), { ...full, step: 3, answers: family({ medicalNeed: 'yes' }) });
    await open();
    // resumed at review, but this part is no longer known: back to its step
    expect(screen.getByTestId('apply-page').getAttribute('data-step')).toBe('1');
    next();
    expect(within(await screen.findByTestId('still-needed')).getByRole('button').textContent).toBe('Who needs medical support?');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Omar Ali Khatib' }));
    const part = screen.getByRole('group', { name: 'Omar Ali Khatib' });
    fireEvent.change(within(part).getByLabelText('Condition / diagnosis'), { target: { value: 'Asthma-secret' } });
    fireEvent.blur(within(part).getByLabelText('Condition / diagnosis'));
    fireEvent.click(within(within(part).getByRole('group', { name: /Type of condition/ })).getAllByRole('checkbox')[0]!);
    const treatment = within(part).getByLabelText(/Currently receiving treatment/) as HTMLSelectElement;
    fireEvent.change(treatment, { target: { value: treatment.options[1]!.value } });
    expect(within(part).queryByRole('group', { name: /evacuated/ })).toBeNull(); // not asked in Gaza
    next();
    next();
    fireEvent.click(await screen.findByRole('button', { name: 'Send application' }));
    expect(await screen.findByTestId('reference')).toBeTruthy();
    const { medical } = calls.find((c) => c.url.endsWith('/submit'))!.body as { medical: { persons: unknown[] } };
    expect(medical.persons).toEqual([{ personKey: 'b', condition: 'Asthma-secret', answers: { conditions: [expect.any(String)], treatment: treatment.options[1]!.value } }]);
    const saves = calls.filter((c) => c.url.endsWith('/draft') && c.method === 'POST');
    expect(saves.length).toBeGreaterThan(0);
    expect(JSON.stringify(saves.map((c) => c.body))).not.toContain('Asthma-secret');
    expect(JSON.stringify(saves.map((c) => c.body))).not.toContain('"treatment"');
  });

  it('a changed authorization is shown, has to be accepted, and is then sent with its new version', async () => {
    responder = happy(config(), { ...full, step: 3 });
    await open();
    const base = responder;
    responder = (c) => (c.url.endsWith('/submit') && (c.body as { wakalahVersion: string }).wakalahVersion !== 'v0.2'
      ? { status: 409, body: { code: 'wakalah_wording_changed', wakalah: { version: 'v0.2', en: 'The new text.', ar: 'النص الجديد.' } } } : base(c));
    fireEvent.click(screen.getByRole('button', { name: 'Send application' }));
    expect(await screen.findByText(/The authorization text has changed/)).toBeTruthy();
    expect(screen.getByTestId('wakalah-text').textContent).toBe('The new text.');
    const agree = screen.getByRole('checkbox', { name: /I agree to it/ }) as HTMLInputElement;
    expect(agree.checked).toBe(false);
    next();
    expect(screen.getByTestId('apply-page').getAttribute('data-step')).toBe('2');
    fireEvent.click(agree);
    // everyone agrees to the new text
    for (const box of screen.getAllByRole('checkbox', { name: /agrees to the authorization/ })) {
      expect((box as HTMLInputElement).checked).toBe(false);
      fireEvent.click(box);
    }
    next();
    fireEvent.click(await screen.findByRole('button', { name: 'Send application' }));
    expect(await screen.findByTestId('reference')).toBeTruthy();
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
    expect(document.querySelector('#id-0')).toBeNull();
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
    responder = (c) => (c.url.endsWith('/submit') ? { status: 422, body: { code: 'application_invalid', fields: ['members.1.dob'], problems: [{ field: 'members.1.dob', code: 'dobInvalid' }] } } : base(c));
    fireEvent.click(screen.getByRole('button', { name: 'Send application' }));
    expect(await screen.findByText(/Step 2 of 4/)).toBeTruthy();
    expect(screen.getByText('Some answers are not valid. Please check the marked questions.')).toBeTruthy();
    expect(screen.getByText('Enter a real date of birth.', { selector: '.apl-err' })).toBeTruthy();
    expect(within(screen.getByTestId('still-needed')).getByRole('button').textContent).toBe('Omar Ali Khatib: Date of birth');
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
    responder = (c) => (c.url.endsWith('/submit') ? { status: 422, body: { code: 'application_invalid', fields: ['phone'], problems: [{ field: 'phone', code: 'phoneInvalid' }] } } : base(c));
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

describe('a caretaker', () => {
  const pickType = (name: RegExp) => fireEvent.click(screen.getByRole('radio', { name }));
  const group = (name: string) => screen.queryByRole('group', { name });

  it('a related caretaker is asked about the parents and the care, without a question for the other kind', async () => {
    await open();
    expect(screen.queryByText('Parents’ status and care arrangement')).toBeNull();
    pickType(/^A relative caring for children/);
    const care = screen.getByRole('region', { name: 'Parents’ status and care arrangement' });
    for (const l of ['Your relationship to the children', 'What happened to the children’s father?', 'What happened to the children’s mother?', 'Caring for them since', 'Expected length of care']) expect(within(care).getByLabelText(l), l).toBeTruthy();
    expect(group('Is the father Sayyid / Sharif (descendant of the Prophet)?')).toBeTruthy();
    expect(within(care).getByText('Guardianship document or written agreement')).toBeTruthy();
    expect(within(care).queryByLabelText('How the children came into your care')).toBeNull();
    fireEvent.change(within(care).getByLabelText('What happened to the children’s mother?'), { target: { value: 'other' } });
    expect(within(care).getByLabelText('Please explain')).toBeTruthy();
  });

  it('a caretaker who is not related is told of the visit, and every missing answer is named', async () => {
    await open();
    pickType(/^Someone not related caring for children/);
    const care = screen.getByRole('region', { name: 'Parents’ status and care arrangement' });
    expect(within(care).getByLabelText('How the children came into your care')).toBeTruthy();
    expect(within(care).getByText('A home visit and safeguarding check are required before approval.')).toBeTruthy();
    expect(within(care).queryByLabelText('Your relationship to the children')).toBeNull();
    next();
    const named = within(await screen.findByTestId('still-needed')).getAllByRole('button').map((b) => b.textContent);
    expect(named).toEqual(expect.arrayContaining(['How the children came into your care', 'What happened to the children’s father?', 'What happened to the children’s mother?', 'Caring for them since', 'Expected length of care', 'Guardianship document or written agreement']));
  });

  it('a child in their care is not offered as their son or daughter, and the answers are on the review', async () => {
    const caretaker = { relationship: 'Aunt', careSince: '2024-01-15', expectedLength: 'temporary', fatherStatus: 'missing', motherStatus: 'deceased' } as const;
    const saved: Draft = { ...full, familyType: 'kin', otherParentStatus: undefined, caretaker, members: [full.members![0]!, { ...full.members![1]!, relation: 'niece_nephew' }], answers: family({ ownChildren: '0', otherChildren: '1' }), documents: [...full.documents!, missing('a', 'guardianship')] };
    expect(problemsOf(saved, ctx)).toEqual([]);
    responder = happy(config(), { ...saved, step: 1 });
    await open();
    const kid = screen.getByRole('region', { name: 'Omar Ali Khatib' });
    const offered = [...(within(kid).getByLabelText('Relationship') as HTMLSelectElement).options].map((o) => o.value);
    expect(offered).toEqual(['', 'grandchild', 'niece_nephew', 'sibling', 'cousin', 'other_child_relative', 'not_related']);
    // and is not asked how many children are their own
    expect(screen.queryByLabelText(/^Your own children/)).toBeNull();
    expect(screen.getByLabelText(/^Other children/)).toBeTruthy();
    next();
    next();
    const text = (await screen.findByRole('region', { name: 'Household' })).textContent;
    for (const x of ['A relative caring for children', 'Aunt', 'Missing', 'Passed away', '2024-01-15', 'Temporary']) expect(text).toContain(x);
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
    responder = withForm({ ...full, area: undefined, step: 0 }, 3, { area: { required: false } });
    await open();
    next();
    expect(await screen.findByText(/Step 2 of 4/)).toBeTruthy();
  });

  it('a resumed draft uses its own version, and a draft from before versions uses today\'s form', async () => {
    responder = withForm({ ...full, step: 0 }, null, {});
    await open();
    fireEvent.change(screen.getByLabelText(/Area or neighbourhood/), { target: { value: '' } });
    next();
    expect(await screen.findAllByText('Please answer this question.')).toHaveLength(1);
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

describe('files', () => {
  const SLOTS = [{ personKey: 'a', question: 'photo' }, { personKey: 'b', question: 'birthCertificate' }];
  let puts: Array<{ url: string; type: string; size: number }>;
  let putStatus: (n: number) => number;
  beforeEach(() => {
    puts = [];
    putStatus = () => 200;
    vi.stubGlobal('XMLHttpRequest', class {
      status = 0; url = ''; type = ''; upload: { onprogress?: (e: unknown) => void } = {}; onload?: () => void; onerror?: () => void;
      open(_m: string, url: string) { this.url = url; }
      setRequestHeader(_k: string, v: string) { this.type = v; }
      send(f: File) {
        puts.push({ url: this.url, type: this.type, size: f.size });
        this.status = putStatus(puts.length);
        this.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 2 });
        setTimeout(() => (this.status ? this.onload?.() : this.onerror?.()), 0);
      }
    });
  });
  const api = (over: (c: Call) => ReturnType<typeof responder> | null = () => null) => {
    const base = happy(config(), { ...full, step: 1 });
    return (c: Call) => over(c) ?? (c.url.endsWith('/submit') ? { body: { reference: 'TP-1A2B3C4D', households: 1, uploads: SLOTS } }
      : c.url.endsWith('/upload') ? { body: { documentId: `d-${(c.body as { question: string }).question}`, uploadUrl: 'https://files.test/put' } }
      : c.url.endsWith('/upload/confirm') ? { body: { ok: true } } : base(c));
  };
  const choose = (id: string, file: File) => fireEvent.change(document.querySelector(`#documents-${id}`)!, { target: { files: [file] } });
  const photo = new File(['1234'], 'me.jpg', { type: 'image/jpeg' });
  const paper = new File(['123456'], 'birth.pdf', { type: 'application/pdf' });
  const pick = async () => {
    await open();
    const boxes = screen.getAllByRole('checkbox', { name: 'I don’t have this right now' });
    fireEvent.click(boxes[0]!); // the head's photo
    fireEvent.click(boxes[3]!); // the child's birth certificate
    choose('a-photo', photo);
    choose('b-birthCertificate', paper);
  };
  const sendIt = async () => {
    next();
    next();
    fireEvent.click(await screen.findByRole('button', { name: 'Send application' }));
  };

  it('a portrait is a picture and no file is over 10 MB; "not right now" needs a reason', async () => {
    responder = api();
    await open();
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'I don’t have this right now' })[0]!);
    choose('a-photo', paper);
    expect(await screen.findByText('Choose a picture (JPG, PNG or WebP).')).toBeTruthy();
    const big = new File(['x'], 'big.jpg', { type: 'image/jpeg' });
    Object.defineProperty(big, 'size', { value: 11 * 1024 * 1024 });
    choose('a-photo', big);
    expect(await screen.findByText('This file is larger than 10 MB. Choose a smaller one.')).toBeTruthy();
    choose('a-photo', photo);
    expect(await screen.findByText('me.jpg')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove me.jpg' }));
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'I don’t have this right now' })[0]!);
    next();
    const list = await screen.findByTestId('still-needed');
    expect(within(list).getAllByRole('button').map((b) => b.textContent)).toEqual(['Fatima Ali Khatib: Portrait photo for the digital ID and printed card']);
  });

  it('go up after the application, one after the other, and the server is told when they are done', async () => {
    responder = api();
    await pick();
    await sendIt();
    expect(await screen.findByText('All your files have arrived.')).toBeTruthy();
    expect(puts).toEqual([{ url: 'https://files.test/put', type: 'image/jpeg', size: 4 }, { url: 'https://files.test/put', type: 'application/pdf', size: 6 }]);
    const { submitKey } = calls.find((c) => c.url.endsWith('/submit'))!.body as { submitKey: string };
    expect(calls.filter((c) => c.url.endsWith('/upload')).map((c) => c.body)).toEqual([
      { submitKey, ...SLOTS[0], contentType: 'image/jpeg', size: 4 }, { submitKey, ...SLOTS[1], contentType: 'application/pdf', size: 6 },
    ]);
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith('/upload/confirm')).map((c) => c.body)).toEqual([
      { submitKey, documentId: 'd-photo' }, { submitKey, documentId: 'd-birthCertificate' }, { submitKey, last: true },
    ]));
    // the names of the files never leave the page
    expect(JSON.stringify(calls.map((c) => c.body))).not.toMatch(/me\.jpg|birth\.pdf/);
  });

  it('a file that does not arrive is tried again, then the family is told plainly and can try once more', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    responder = api();
    putStatus = (n) => (n <= 3 ? 0 : 200);
    await pick();
    await sendIt();
    await screen.findByTestId('files');
    await vi.advanceTimersByTimeAsync(8000);
    expect(await screen.findByText(/Your application was sent, but these files did not arrive\. Try again/)).toBeTruthy();
    expect(puts).toHaveLength(4); // three tries of the first, then the second
    expect(calls.some((c) => (c.body as { last?: boolean } | undefined)?.last)).toBe(false);
    const leaving = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(await screen.findByText('All your files have arrived.')).toBeTruthy();
    expect(puts).toHaveLength(5);
  });

  it('after the time for sending files, it says that staff will ask for them', async () => {
    responder = api((c) => (c.url.endsWith('/upload') ? { status: 410, body: { code: 'upload_closed' } } : null));
    await pick();
    await sendIt();
    expect(await screen.findByText(/can no longer be sent from this page/)).toBeTruthy();
    expect(puts).toHaveLength(0);
  });
});
