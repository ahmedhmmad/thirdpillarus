import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n } from '../../i18n';
import { initialForm, applyFamilyType, newMedical, newPerson, ownFatherSayyid, removePerson, setChildRelation, setRelation, toPayload, type IntakeForm } from './model';
import { AUTOSAVE_MS } from './useIntakeDraft';
import { Consent } from './Consent';
import { Intake } from './Intake';
import { issueKey, validateForm } from './validate';
import { adultBadge } from './zakat';
import { STAFF_INTAKE_SMS_WORDING, STAFF_INTAKE_WHATSAPP_WORDING } from '@bms/shared';

const GZ = '11111111-1111-4111-8111-111111111111';
const countries = { items: [{ id: GZ, code: 'GZ', nameAr: 'غزة', nameEn: 'Gaza', currency: 'ILS', phoneCode: '+970', timeZone: 'Asia/Gaza', settings: {}, lockedAt: null }], nextCursor: null };
const settings = {
  id: 's1', countryId: null, goldNisabGrams: '87.48', silverNisabGrams: '612.36', thresholdMetal: 'gold', priceSource: 'global',
  banuHashimMayReceive: false, reassessMonths: 12, childRule: 'follow_guardian', reason: 'r', reference: 'r', effectiveFrom: '2026-01-01T00:00:00Z', createdAt: '2026-01-01T00:00:00Z',
};

/** A wakalah wording as the API returns it; the mark tells the versions apart on the screen. */
const wording = (label: string) => {
  const text = (mark: string) => ({ statement: `${mark} statement ${label}`, introSelf: 'I, {name}', introGuardian: 'I, {name}, guardian', orphan: 'o', rent: 'r', school: 's', other: '{project}', outro: 'end' });
  return { id: label, label, textEn: text('English'), textAr: text('Arabic'), editedBy: null, editedByName: null, editedAt: '2026-12-01T00:00:00.000Z', inUseFrom: null, approvedBy: null, approvedByName: null, approvedAt: null, reference: null };
};

type Reply = { status?: number; body?: unknown };
type Handler = (body: unknown, url: URL) => Reply | Promise<Reply>;

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
interface Opts { permissions?: string[]; routes?: Record<string, Handler>; lang?: 'en' | 'ar' }
interface Call { method: string; path: string; body: unknown; headers: Headers }

function setup(opts: Opts = {}) {
  const calls: Call[] = [];
  const me = { id: 'u1', email: 'a@b.c', name_ar: null, name_en: 'W', locale: opts.lang ?? 'en', isSystemAdmin: false, countries: [{ countryId: GZ, code: 'GZ', roles: ['case_worker'], permissions: opts.permissions ?? ['intake'] }] };
  const routes: Record<string, Handler> = {
    'GET /api/me': () => ({ body: me }),
    'GET /api/countries': () => ({ body: countries }),
    'GET /api/zakat/settings': () => ({ status: 403, body: { message: 'Forbidden' } }),
    'GET /api/rates/for': () => ({ status: 403, body: { message: 'Forbidden' } }),
    'GET /api/document-types': () => ({ status: 403, body: { message: 'Forbidden' } }),
    'GET /api/intake/form': () => ({ body: { version: null, overrides: {} } }),
    'GET /api/wakalah/wording': () => ({ body: wording('v0.1') }),
    'POST /api/intake/drafts': () => ({ status: 201, body: { id: 'd1' } }),
    'PUT /api/intake/drafts/d1': () => ({ body: { id: 'd1' } }),
    'POST /api/intake/drafts/d1/submit': () => ({ status: 201, body: { householdIds: ['h1'] } }),
    ...opts.routes,
  };
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => {
    const url = new URL(path, 'http://localhost');
    const method = (init.method ?? 'GET').toUpperCase();
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    calls.push({ method, path: url.pathname, body, headers: new Headers(init.headers) });
    const h = routes[`${method} ${url.pathname}`];
    const r = h ? await h(body, url) : { status: 404, body: { message: 'no route' } };
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  }));
  const i18n = createI18n(opts.lang ?? 'en');
  const view = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nextProvider i18n={i18n}>
        <MemoryRouter><Intake /></MemoryRouter>
      </I18nextProvider>
    </QueryClientProvider>,
  );
  return { calls, view };
}

const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
/** Picks an answer pill: a radio inside the group named by the question. */
const answer = (scope: Pick<typeof screen, 'getByRole'>, question: string | RegExp, option: string) =>
  fireEvent.click(within(scope.getByRole('group', { name: question })).getByRole('radio', { name: option }));
const adult1 = () => within(screen.getByRole('group', { name: 'Adult 1' }));
type Scope = ReturnType<typeof within>;
const nameBox = (scope: Scope, part = 'First name', language = 'English') => within(scope.getByRole('group', { name: `Name (${language})` })).getByLabelText(part) as HTMLInputElement;
/** Everything the form needs to know who somebody is: the name in one language, and why there is no ID number. */
function identify(scope: Scope, first: string) {
  for (const [part, value] of [['First name', first], ['Family name', 'Khatib']] as const) change(nameBox(scope, part), value);
  const noId = scope.queryByLabelText('No ID number'); // a child has a document question instead
  if (!noId) return;
  fireEvent.click(noId);
  change(scope.getByLabelText('Why is there no ID number?'), 'being_issued');
}
/** Every required document still open: "I don't have this now", being issued. */
function noPapers() {
  for (const box of screen.getAllByLabelText("I don't have this now") as HTMLInputElement[]) if (!box.checked) fireEvent.click(box);
  for (const why of screen.getAllByLabelText(/: Why it is missing$/) as HTMLSelectElement[]) if (!why.value) change(why, 'being_issued');
}
const choose = async (label: string) => fireEvent.click(vi.isFakeTimers() ? screen.getByLabelText(label) : await screen.findByLabelText(label));
const draftBodies = (calls: Call[]) => calls.filter((c) => c.path.startsWith('/api/intake/drafts') && c.method !== 'GET' && !c.path.endsWith('/submit'));
const memberOf = (c: Call) => (c.body as { payload: { units: Array<{ members: Array<Record<string, unknown>> }> } }).payload.units[0]!.members[0]!;

beforeEach(() => vi.stubGlobal('scrollTo', () => undefined));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const withSettings = (s: Record<string, unknown>) => ({ 'GET /api/countries': () => ({ body: { ...countries, items: [{ ...countries.items[0]!, settings: s }] } }) });

it('where new registrations are off, says who turns them on instead of showing the form', async () => {
  const { calls } = setup({ routes: withSettings({ staffIntakeOpen: false }) });
  expect(await screen.findByText(/Gaza.*Ask a System Admin/)).toBeTruthy();
  expect(screen.queryByLabelText('Single mother with children')).toBeNull();
  expect(draftBodies(calls)).toEqual([]);
});

it('offers "displaced" and asks about arriving from Gaza as the country is set', async () => {
  setup({ routes: withSettings({ displacedHousing: false, askGazaArrival: true }) });
  await choose('Single mother with children');
  expect(document.querySelectorAll('option[value="renting"]').length).toBeGreaterThan(0);
  expect(document.querySelectorAll('option[value="displaced"]')).toHaveLength(0);
  expect(document.body.textContent).toMatch(/from Gaza/i);
});

/** A valid single-mother form, as far as the client and the schema are concerned. */
async function fillSingleMother(city = 'Governorate / city', agree = true) {
  await choose('Single mother with children');
  identify(adult1(), 'Fatima');
  change(adult1().getByLabelText('Date of birth'), '1990-01-01');
  answer(adult1(), 'Is this person Muslim?', 'Yes');
  answer(adult1(), 'Is this person Sayyid / Sharif (descendant of the Prophet)?', 'No');
  answer(adult1(), 'Does this person have any income or assets?', 'No');
  change(adult1().getByLabelText('Phone number'), '0599123456');
  change(adult1().getByLabelText('Marital status'), 'widowed');
  change(screen.getByLabelText(/How many adults live in this home/), '1');
  change(screen.getByLabelText(/How many other families live in this home/), '0');
  change(screen.getByLabelText(city), 'Gaza');
  change(screen.getByLabelText('Area / neighbourhood'), 'Rimal');
  change(screen.getByLabelText('Building or street name'), 'Al Amal');
  change(screen.getByLabelText('Building number'), '7');
  change(screen.getByLabelText('Apartment / unit number'), '3');
  change(screen.getByLabelText('Current living situation'), 'renting');
  change(screen.getByLabelText('Monthly rent (local currency)'), '500');
  change(screen.getByLabelText('Living there since'), '2024-01-01');
  // the father's status follows from "widowed"
  expect((screen.getByLabelText('Other parent\'s current status') as HTMLSelectElement).value).toBe('deceased');
  change(screen.getByLabelText('Father’s full name'), 'Ali Khatib');
  change(screen.getByLabelText('Date of death'), '2024-02-02');
  answer(screen, 'Place of death', 'Gaza');
  change(screen.getByLabelText('Cause of death'), 'conflict');
  change(screen.getByLabelText('Your own children (0 if none)'), '1');
  change(screen.getByLabelText('Other children living with you (0 if none)'), '0');
  answer(screen, 'Is the children\'s father Sayyid / Sharif (Banu Hashim)?', 'No');
  fireEvent.click(screen.getByRole('button', { name: 'Add a child or dependent' }));
  const kid = within(screen.getByRole('group', { name: 'Dependent 1' }));
  identify(kid, 'Omar');
  change(kid.getByLabelText('Date of birth'), '2018-05-05');
  change(kid.getByLabelText('Relationship to the main applicant'), 'son');
  expect((kid.getByLabelText('Sex') as HTMLSelectElement).value).toBe('male');
  change(kid.getByLabelText('Schooling'), 'not_in_school');
  answer(kid, 'Is this child Muslim?', 'Yes');
  answer(kid, 'Does this child have any income or assets?', 'No');
  answer(screen, 'Does anyone in the family have a medical condition or need medical support?', 'No');
  answer(screen, /^Have you received aid from other charities/, 'No');
  noPapers();
  if (agree) everyoneAgrees();
}

/** Each person's box, the wakalah and the privacy notice: none of them is ticked to begin with. */
function everyoneAgrees() {
  for (const box of document.querySelectorAll<HTMLInputElement>('input[data-consent]')) if (!box.checked) fireEvent.click(box);
  for (const name of [/I have read the wakalah/, 'I have read the privacy notice']) {
    const box = screen.getByLabelText(name) as HTMLInputElement;
    if (!box.checked) fireEvent.click(box);
  }
}

describe('intake form', () => {
  it('choosing single_mother sets the applicant sex to female', async () => {
    setup();
    await choose('Single mother with children');
    const sex = adult1().getByLabelText('Sex') as HTMLSelectElement;
    expect(sex.value).toBe('female');
    expect(sex.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Single father with children'));
    expect((adult1().getByLabelText('Sex') as HTMLSelectElement).value).toBe('male');
  });

  it('an Arabic-Indic ID is shown and autosaved as Latin digits', async () => {
    const { calls } = setup();
    await choose('Single mother with children');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const id = adult1().getByLabelText('National ID / passport no.') as HTMLInputElement;
    change(id, '٢٩٨٠١٠١٠١٠١٠١');
    expect(id.value).toBe('29801010101' + '01');
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    const saves = draftBodies(calls);
    expect(saves).toHaveLength(1);
    expect(saves[0]!.method).toBe('POST');
    expect(memberOf(saves[0]!).idNumber).toBe('2980101010101');
  });

  it('autosave debounces for 2 s and leaves a partly typed ID out of the payload, with an inline error', async () => {
    const { calls } = setup();
    const radio = await screen.findByLabelText('Single mother with children');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fireEvent.click(radio);
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(draftBodies(calls)).toHaveLength(0);
    const id = adult1().getByLabelText('National ID / passport no.');
    change(nameBox(adult1()), 'Fatima'); // an edit restarts the 2 s timer
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(draftBodies(calls)).toHaveLength(0);
    change(id, '123'); // partly typed: not sent, shown as an inline error
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(draftBodies(calls)).toHaveLength(0); // the ID edit restarted the timer
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    const [first] = draftBodies(calls);
    expect(first!.method).toBe('POST');
    expect(memberOf(first!)).not.toHaveProperty('idNumber');
    expect(memberOf(first!).nameEnParts).toEqual({ first: 'Fatima' });
    expect(adult1().getByText('The ID number must have 5 to 32 digits or letters')).toBeTruthy();
    change(id, '12345678');
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    const put = draftBodies(calls).at(-1)!;
    expect(put.method).toBe('PUT');
    expect(put.path).toBe('/api/intake/drafts/d1');
    expect(memberOf(put).idNumber).toBe('12345678');
    expect(put.headers.get('x-country-id')).toBe(GZ);
  });

  it('starts with no consent ticked: each adult ticks for themselves, the head for the children', async () => {
    setup();
    await fillSingleMother(undefined, false);
    const boxes = [...document.querySelectorAll<HTMLInputElement>('input[data-consent]')];
    expect(boxes.length).toBe(2);
    expect(boxes.map((b) => b.checked)).toEqual([false, false]);
    expect((screen.getByLabelText(/I have read the wakalah/) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText('I have read the privacy notice') as HTMLInputElement).checked).toBe(false);
    everyoneAgrees();
    const submit = screen.getByRole('button', { name: 'Submit intake' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
    // somebody added afterwards has not agreed
    fireEvent.click(screen.getByRole('button', { name: 'Add a child or dependent' }));
    expect(submit.disabled).toBe(true);
  });

  it('keeps the submit button disabled while any consent or acknowledgement is unticked', async () => {
    setup();
    await fillSingleMother();
    const submit = screen.getByRole('button', { name: 'Submit intake' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
    const box = screen.getByLabelText(/Omar .*consent given by the head/);
    fireEvent.click(box);
    expect(submit.disabled).toBe(true);
    fireEvent.click(box);
    expect(submit.disabled).toBe(false);
    fireEvent.click(screen.getByLabelText('I have read the privacy notice'));
    expect(submit.disabled).toBe(true);
  });

  it('shows the duplicate list from a 409 and resubmits with confirmDuplicates', async () => {
    const matches = [{ householdId: 'h9', refCode: 'TP-GZ-00001', personName: 'Fatima', matchedOn: 'id' }];
    let n = 0;
    const { calls } = setup({
      routes: { 'POST /api/intake/drafts/d1/submit': () => (n++ === 0 ? { status: 409, body: { error: 'possible_duplicate', matches } } : { status: 201, body: { householdIds: ['h1', 'h2'] } }) },
    });
    await fillSingleMother();
    fireEvent.click(screen.getByRole('button', { name: 'Submit intake' }));
    const list = await screen.findByTestId('duplicates');
    expect(within(list).getByText('TP-GZ-00001')).toBeTruthy();
    expect(within(list).getByText(/same ID number/)).toBeTruthy();
    fireEvent.click(within(list).getByRole('button', { name: 'Submit anyway' }));
    await screen.findByText(/2 family units were created/);
    const submits = calls.filter((c) => c.path.endsWith('/submit'));
    expect(submits[0]!.body).toEqual({});
    expect(submits[1]!.body).toEqual({ confirmDuplicates: true });
    expect(submits[0]!.headers.get('idempotency-key')).not.toBe(submits[1]!.headers.get('idempotency-key'));
  });

  it('never shows raw English from the API: a consent_missing answer is localized', async () => {
    setup({ routes: { 'POST /api/intake/drafts/d1/submit': () => ({ status: 422, body: { error: 'consent_missing', personKeys: ['x'] } }) } });
    await fillSingleMother();
    fireEvent.click(screen.getByRole('button', { name: 'Submit intake' }));
    expect(await screen.findByText(/Consent is missing for/)).toBeTruthy();
    expect(screen.queryByText(/consent_missing/)).toBeNull();
  });

  it('asks everybody whether somebody needs medical support, and the details only of a user holding medical', async () => {
    const a = setup();
    await choose('Single mother with children');
    answer(screen, /^Does anyone in the family have a medical condition/, 'Yes');
    expect(screen.queryByLabelText(/needs medical support$/)).toBeNull();
    expect(screen.getByText(/You do not hold the medical permission/)).toBeTruthy();
    a.view.unmount();
    cleanup();
    setup({ permissions: ['intake', 'medical'] });
    await choose('Single mother with children');
    answer(screen, /^Does anyone in the family have a medical condition/, 'Yes');
    fireEvent.click(screen.getByLabelText('Adult 1 needs medical support'));
    expect(screen.getByLabelText('Cancer')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Medically evacuated from Gaza?' })).toBeNull(); // the form of Gaza
  });

  it('counts the family units the form will create, parents of a two-parent form on their own by default', async () => {
    setup();
    await choose('Two parents with children');
    expect(screen.getByTestId('units-count').textContent).toBe('1');
    fireEvent.click(screen.getByRole('button', { name: 'Add an adult' }));
    const adults = screen.getAllByRole('group', { name: /^Adult \d$/ });
    const added = within(adults[2]!);
    change(added.getByLabelText('Relationship to the main applicant'), 'father');
    expect((added.getByLabelText('This person forms their own family unit') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByTestId('units-count').textContent).toBe('2');
  });

  it('tells screen readers which fields are required, not only with the red mark', async () => {
    setup();
    await choose('Single mother with children');
    expect(adult1().getByLabelText('Date of birth').getAttribute('aria-required')).toBe('true');
    expect(screen.getByLabelText('Governorate / city').getAttribute('aria-required')).toBe('true');
    expect(adult1().getByLabelText('Phone number').getAttribute('aria-required')).toBe('true');
    expect(nameBox(adult1(), "Father's name").getAttribute('aria-required')).toBeNull();
    const muslim = within(adult1().getByRole('group', { name: 'Is this person Muslim?' })).getAllByRole('radio') as HTMLInputElement[];
    expect(muslim.map((r) => r.required)).toEqual([true, true, true]);
    expect(muslim.some((r) => r.checked)).toBe(false); // no answer yet, as the old empty option
    const wealth = within(adult1().getByRole('group', { name: 'Does this person have any income or assets?' })).getAllByRole('radio') as HTMLInputElement[];
    expect(wealth.map((r) => r.required)).toEqual([true, true]);
  });

  it('shows a neutral state when the user cannot read zakat settings', async () => {
    setup();
    await choose('Single mother with children');
    answer(adult1(), 'Is this person Muslim?', 'Yes');
    expect(adult1().getByTestId('zakat-badge').getAttribute('data-state')).toBe('neutral');
    expect(adult1().getByTestId('zakat-badge').textContent).toMatch(/assessed after submit/);
  });

  it('with settings and rates, an unsure answer is needs review, never eligible', async () => {
    setup({
      routes: {
        'GET /api/zakat/settings': () => ({ body: { current: settings, versions: [] } }),
        'GET /api/rates/for': () => ({ body: { id: 'r', usdPerUnit: '100', stale: false } }),
      },
    });
    await choose('Single mother with children');
    const who = adult1();
    answer(who, 'Is this person Muslim?', 'Not sure');
    answer(who, 'Is this person Sayyid / Sharif (descendant of the Prophet)?', 'No');
    answer(who, 'Does this person have any income or assets?', 'No');
    await waitFor(() => expect(who.getByTestId('zakat-badge').getAttribute('data-state')).toBe('needs_review'));
    answer(who, 'Is this person Muslim?', 'Yes');
    await waitFor(() => expect(who.getByTestId('zakat-badge').getAttribute('data-state')).toBe('eligible'));
  });
});

describe('the published form settings', () => {
  const published = (version: number, overrides: object) => ({ 'GET /api/intake/form': () => ({ body: { version, overrides } }) });

  it('labels follow the published version and the submit sends its number', async () => {
    const { calls } = setup({ routes: published(4, { governorate: { labelEn: 'City or camp' }, housing: { required: false } }) });
    await choose('Single mother with children');
    expect(await screen.findByLabelText('City or camp')).toBeTruthy();
    await fillSingleMother('City or camp');
    expect(screen.getByLabelText('Area / neighbourhood')).toBeTruthy(); // no override: today's label
    change(screen.getByLabelText('Current living situation'), ''); // optional in version 4
    fireEvent.click(screen.getByRole('button', { name: 'Submit intake' }));
    await screen.findByText(/family unit/);
    expect(calls.find((c) => c.path.endsWith('/submit'))!.body).toEqual({ formVersion: 4 });
    // read once when the entry opened, with the country: no refetch after edits, saves or the submit
    const reads = calls.filter((c) => c.path === '/api/intake/form');
    expect(reads).toHaveLength(1);
    expect(reads[0]!.headers.get('x-country-id')).toBe(GZ);
  });

  it('an optional question can be left empty, and a required one cannot', async () => {
    setup({ routes: published(5, { area: { required: false } }) });
    await fillSingleMother();
    change(screen.getByLabelText('Area / neighbourhood'), '');
    change(screen.getByLabelText('Current living situation'), '');
    fireEvent.click(screen.getByRole('button', { name: 'Submit intake' }));
    const problems = await screen.findByTestId('problems');
    expect(within(problems).getAllByRole('listitem').map((x) => x.textContent)).toEqual(['Current living situation: Required']);
    expect(screen.getByLabelText('Area / neighbourhood').getAttribute('aria-invalid')).not.toBe('true');
    expect(screen.getByLabelText('Current living situation').getAttribute('aria-invalid')).toBe('true');
  });
});

describe('the form version must be in before a submit', () => {
  it('submit stays disabled until the version loads; a failed load shows an error with a retry, and nothing is submitted', async () => {
    let fail = true;
    const { calls } = setup({ routes: { 'GET /api/intake/form': () => (fail ? { status: 503, body: {} } : { body: { version: 6, overrides: {} } }) } });
    await fillSingleMother();
    const failed = await screen.findByTestId('form-version-failed');
    expect(within(failed).getByText('The form settings could not be loaded. Retry before submitting.')).toBeTruthy();
    const submit = screen.getByRole('button', { name: 'Submit intake' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.click(submit);
    expect(calls.some((c) => c.path.endsWith('/submit'))).toBe(false);
    fail = false;
    fireEvent.click(within(failed).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(submit.disabled).toBe(false));
    expect(screen.queryByTestId('form-version-failed')).toBeNull();
    fireEvent.click(submit);
    await screen.findByText(/family unit/);
    expect(calls.find((c) => c.path.endsWith('/submit'))!.body).toEqual({ formVersion: 6 });
  });
});

describe('autosave races', () => {
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const puts = (calls: Call[]) => calls.filter((c) => c.method === 'PUT');
  const nameOf = (c: Call) => (memberOf(c) as { nameEnParts?: { first?: string } }).nameEnParts?.first;

  it('sends saves one at a time, so the newest state is the last the server receives, and ends saved', async () => {
    const gates = [deferred(), deferred()];
    let n = 0;
    const { calls } = setup({ routes: { 'PUT /api/intake/drafts/d1': async () => { await gates[n++]!.promise; return { body: { id: 'd1' } }; } } });
    const radio = await screen.findByLabelText('Single mother with children');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fireEvent.click(radio);
    await tick(AUTOSAVE_MS + 100); // POST creates the draft
    change(nameBox(adult1()), 'A');
    await tick(AUTOSAVE_MS + 100); // PUT 1 is now in flight
    change(nameBox(adult1()), 'AB');
    await tick(AUTOSAVE_MS + 100); // the newer state must wait for PUT 1
    expect(puts(calls)).toHaveLength(1);
    expect(screen.getByTestId('draft-status').getAttribute('data-state')).toBe('saving');
    await act(async () => { gates[0]!.resolve(); await vi.advanceTimersByTimeAsync(0); });
    expect(puts(calls)).toHaveLength(2);
    expect(nameOf(puts(calls)[1]!)).toBe('AB');
    expect(screen.getByTestId('draft-status').getAttribute('data-state')).toBe('saving'); // PUT 1 finishing does not claim "saved"
    await act(async () => { gates[1]!.resolve(); await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByTestId('draft-status').getAttribute('data-state')).toBe('saved');
  });

  it('still sends a pending edit when the form unmounts before the timer', async () => {
    const { calls, view } = setup();
    await choose('Single mother with children');
    change(nameBox(adult1()), 'Fatima');
    expect(draftBodies(calls)).toHaveLength(0);
    view.unmount();
    await waitFor(() => expect(draftBodies(calls)).toHaveLength(1));
    expect(nameOf(draftBodies(calls)[0]!)).toBe('Fatima');
  });

  it('warns before the tab closes while edits are unsaved, and stops once saved', async () => {
    setup();
    const radio = await screen.findByLabelText('Single mother with children');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fireEvent.click(radio);
    const ev = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
    expect(ev()).toBe(true);
    await tick(AUTOSAVE_MS + 100);
    expect(ev()).toBe(false);
  });

  it('submit waits for a save in flight, then sends', async () => {
    const gate = deferred();
    const { calls } = setup({ routes: { 'POST /api/intake/drafts': async () => { await gate.promise; return { status: 201, body: { id: 'd1' } }; } } });
    await screen.findByLabelText('Single mother with children');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await fillSingleMother();
    await tick(AUTOSAVE_MS + 100); // the draft POST is in flight
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/api/intake/drafts')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Submit intake' }));
    await tick(0);
    expect(calls.some((c) => c.path.endsWith('/submit'))).toBe(false);
    await act(async () => { gate.resolve(); await vi.advanceTimersByTimeAsync(0); });
    await tick(50);
    expect(calls.some((c) => c.path === '/api/intake/drafts/d1/submit')).toBe(true);
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/api/intake/drafts')).toHaveLength(1);
  });
});

describe('who somebody is', () => {
  const problems = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Submit intake' }));
    return (await screen.findByTestId('problems')).textContent;
  };
  it('one language is enough, without the father; a name begun in the other language must be complete', async () => {
    const { calls } = setup();
    await fillSingleMother();
    change(nameBox(adult1(), 'Family name'), ' ');
    expect(await problems()).toContain('enter the first name and the family name');
    expect(nameBox(adult1(), 'Family name').getAttribute('aria-invalid')).toBe('true');
    expect(nameBox(adult1(), "Father's name").getAttribute('aria-invalid')).not.toBe('true');
    expect(calls.some((c) => c.path.endsWith('/submit'))).toBe(false);
  });
  it('an ID number is needed, or the reason there is none; ticking the box clears a number typed before', async () => {
    const { calls } = setup();
    await fillSingleMother();
    fireEvent.click(adult1().getByLabelText('No ID number'));
    expect(await problems()).toContain('Enter the ID or passport number');
    change(adult1().getByLabelText('National ID / passport no.'), '401234567');
    noPapers(); // with a number there is a document to show
    fireEvent.click(adult1().getByLabelText('No ID number'));
    expect(await problems()).toContain('choose the reason');
    change(adult1().getByLabelText('Why is there no ID number?'), 'lost');
    fireEvent.click(screen.getByRole('button', { name: 'Submit intake' }));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/submit'))).toBe(true));
    expect(memberOf(draftBodies(calls).at(-1)!)).toMatchObject({ idNumber: '', noIdReason: 'lost', nameEnParts: { first: 'Fatima', family: 'Khatib' } });
  });
});

describe('what is still needed', () => {
  it('lists each missing answer with whose it is and which field', async () => {
    const { calls } = setup();
    await fillSingleMother();
    change(adult1().getByLabelText('Phone number'), '');
    change(screen.getByLabelText('Date of death'), '');
    const kid = within(screen.getByRole('group', { name: 'Dependent 1' }));
    fireEvent.click(kid.getAllByLabelText("I don't have this now")[1]!); // the birth certificate, neither attached nor explained
    change(screen.getByLabelText(/How many adults live in this home/), '0');
    fireEvent.click(screen.getByRole('button', { name: 'Submit intake' }));
    const lines = within(await screen.findByTestId('problems')).getAllByRole('listitem').map((x) => x.textContent);
    expect(lines.sort()).toEqual([
      'Date of death: Required',
      'Fatima Khatib: Phone number: Required',
      'How many adults live in this home, including the main applicant?: There are more adults on this form than the number given. Correct the number, or remove the extra adult',
      'Omar Khatib: Birth certificate (scan or photo): Required',
    ]);
    expect(calls.some((c) => c.path.endsWith('/submit'))).toBe(false);
  });
});

describe('the documents', () => {
  const uploads = [{ personKey: '', question: 'photo' }];
  const attach = (label: string, file: File) => fireEvent.change(adult1().getByLabelText(label), { target: { files: [file] } });
  const PHOTO = 'Portrait photo for the digital ID and printed card';

  it('an attached file is promised on the form and sent once the form is accepted; a failed one is listed and can be sent again', async () => {
    let ok = false;
    const { calls } = setup({ routes: {
      'POST /api/intake/drafts/d1/submit': () => { uploads[0]!.personKey = memberOf(draftBodies(calls).at(-1)!).key as string; return { status: 201, body: { householdIds: ['h1'], uploads } }; },
      'POST /api/intake/drafts/d1/files': () => ({ status: 201, body: { documentId: 'doc1', uploadUrl: 'http://localhost/store/doc1' } }),
      'PUT /store/doc1': () => ({ status: ok ? 200 : 500 }),
      'POST /api/intake/drafts/d1/files/doc1/confirm': () => ({ status: 201, body: { documentId: 'doc1', status: 'uploaded' } }),
    } });
    await fillSingleMother();
    fireEvent.click(adult1().getByLabelText("I don't have this now")); // it is here after all
    attach(PHOTO, new File(['x'], 'notes.txt', { type: 'text/plain' }));
    expect(adult1().getByLabelText(PHOTO).getAttribute('aria-invalid')).toBe('true'); // not a kind that is taken
    attach(PHOTO, new File(['abc'], 'fatima.jpg', { type: 'image/jpeg' }));
    expect(adult1().getByText('fatima.jpg')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Submit intake' }));
    expect(await screen.findByText(/these files could not be sent/)).toBeTruthy();
    expect(screen.getByText(/fatima\.jpg/)).toBeTruthy();
    const docs = (draftBodies(calls).filter((c) => !c.path.includes('/files')).at(-1)!.body as { payload: { documents: unknown[] } }).payload.documents;
    expect(docs).toContainEqual({ personKey: uploads[0]!.personKey, question: 'photo', state: 'file' });
    ok = true;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/1 family unit was created/)).toBeTruthy();
    expect(calls.find((c) => c.path.endsWith('/files'))!.body).toEqual({ personKey: uploads[0]!.personKey, question: 'photo', contentType: 'image/jpeg', size: 3 });
    expect(calls.filter((c) => c.path.endsWith('/confirm'))).toHaveLength(1);
  });
});

describe('another child of the home', () => {
  const adults = () => {
    let f = applyFamilyType(initialForm(), 'two_parents');
    f = { ...f, adults: f.adults.map((a, i) => ({ ...a, sayyid: i === 0 ? 'yes' as const : 'no' as const })), children: [newPerson('c'), newPerson('c')] };
    return f;
  };
  it('a stepchild follows their own father: on the form, described, or the same as a child before', () => {
    let f = adults();
    const [a, b] = f.children.map((c) => c.key) as [string, string];
    f = setChildRelation(setChildRelation(f, a, 'stepchild'), b, 'grandchild');
    f.children[0] = { ...f.children[0]!, parentKey: f.adults[0]!.key };
    expect(ownFatherSayyid(f, f.children[0]!)).toBe('yes'); // his own child
    f.children[0] = { ...f.children[0]!, parentKey: f.adults[1]!.key, father: { sayyid: 'no', status: { status: 'deceased', explanation: '' }, sameAs: '' } };
    f.children[1] = { ...f.children[1]!, father: { ...f.children[1]!.father, sameAs: a } };
    expect([ownFatherSayyid(f, f.children[0]!), ownFatherSayyid(f, f.children[1]!)]).toEqual(['no', 'no']);
    const sent = toPayload(f, { currency: 'USD', country: 'GZ', includeMedical: false, withIds: false }) as { children: unknown[] };
    expect(sent.children[1]).toMatchObject({ personKey: b, sameFatherAs: a, father: { sayyid: 'no', status: { status: 'deceased' } } });
    // the child before leaves the form: nothing points at them any more
    expect(removePerson(f, a).children[0]!.father.sameAs).toBe('');
  });
});

describe('error association', () => {
  it('gives every field with a problem aria-invalid and aria-describedby pointing at its message', async () => {
    setup();
    await choose('Single mother with children');
    change(adult1().getByLabelText('National ID / passport no.'), '12');
    everyoneAgrees();
    fireEvent.click(screen.getByRole('button', { name: 'Submit intake' }));
    await screen.findByTestId('problems');
    const invalid = Array.from(document.querySelectorAll('[aria-invalid="true"]'));
    expect(invalid.length).toBeGreaterThan(3);
    for (const el of invalid) {
      const target = document.getElementById(el.getAttribute('aria-describedby') ?? '');
      expect(target, el.outerHTML).not.toBeNull();
      expect(target!.textContent!.length).toBeGreaterThan(0);
    }
    const idField = adult1().getByLabelText('National ID / passport no.');
    expect(document.getElementById(idField.getAttribute('aria-describedby')!)!.textContent).toMatch(/5 to 32/);
    expect(adult1().getByLabelText('Date of birth').getAttribute('aria-invalid')).toBe('true');
  });
});

describe('zakat badge rules', () => {
  const p = (over = {}) => newPerson('a', { muslim: 'yes', sayyid: 'no', hasWealth: 'no', ...over });
  const ready = { status: 'ready' as const, settings: { goldNisabGrams: '87.48', silverNisabGrams: '612.36', thresholdMetal: 'gold' as const, banuHashimMayReceive: false, childRule: 'follow_guardian' as const }, prices: { goldUsdPerGram: '100', silverUsdPerGram: '0', usdPerUnit: '1' } };

  it('is neutral when the rules are unavailable', () => {
    expect(adultBadge(p(), { status: 'unavailable' }, 'USD').badge).toEqual({ kind: 'neutral' });
  });
  it('needs review for no settings, no rates, an unsure answer or an unanswered wealth question', () => {
    const state = (b: ReturnType<typeof adultBadge>) => (b.badge.kind === 'result' ? b.badge.outcome : 'neutral');
    expect(state(adultBadge(p(), { status: 'ready', settings: null, prices: null }, 'USD'))).toBe('needs_review');
    expect(state(adultBadge(p(), { ...ready, prices: null }, 'USD'))).toBe('needs_review');
    expect(state(adultBadge(p({ sayyid: 'unsure' }), ready, 'USD'))).toBe('needs_review');
    expect(state(adultBadge(p({ muslim: '' }), ready, 'USD'))).toBe('needs_review');
    expect(state(adultBadge(p({ hasWealth: '' }), ready, 'USD'))).toBe('needs_review');
    expect(state(adultBadge(p({ hasWealth: 'yes' }), ready, 'USD'))).toBe('needs_review'); // income and cash blank
    expect(state(adultBadge(p(), ready, 'USD'))).toBe('eligible');
  });
});

describe('ownUnit defaults', () => {
  it('follow the family type and relation until the user toggles the box', () => {
    let f = applyFamilyType(initialForm(), 'single_mother');
    f = { ...f, adults: [...f.adults, newPerson('a')] };
    const k = f.adults[1]!.key;
    f = setRelation(f, k, 'father');
    expect(f.adults[1]!.ownUnit).toBe(false); // a single mother's father stays in her household
    f = applyFamilyType(f, 'two_parents');
    expect(f.adults.find((a) => a.key === k)!.ownUnit).toBe(true);
    f = applyFamilyType(f, 'single_father');
    expect(f.adults.find((a) => a.key === k)!.ownUnit).toBe(false);
    // an explicit choice sticks
    f = { ...f, adults: f.adults.map((a) => (a.key === k ? { ...a, ownUnit: true, ownUnitSet: true } : a)) };
    f = applyFamilyType(setRelation(f, k, 'mother'), 'single_mother');
    expect(f.adults.find((a) => a.key === k)!.ownUnit).toBe(true);
  });
});

describe('payload and validation', () => {
  const base = (): IntakeForm => {
    let f = applyFamilyType(initialForm(), 'two_parents');
    f = setRelation(f, f.adults[1]!.key, 'wife');
    return f;
  };

  it('monthly income: answer No → can be left empty; answer Yes → required', () => {
    const income = (hasWealth: 'yes' | 'no') => {
      const f = base();
      f.adults[0] = { ...f.adults[0]!, hasWealth, wealth: { ...f.adults[0]!.wealth, monthlyIncome: '' } };
      return validateForm(f, { phoneCode: '+970', currency: 'USD', country: 'GZ', includeMedical: false }).filter((p) => p.path.join('.') === 'units.0.members.0.wealth.monthlyIncome');
    };
    expect(income('no')).toEqual([]);
    expect(income('yes')).toEqual([{ path: ['units', 0, 'members', 0, 'wealth', 'monthlyIncome'], key: 'intake.err.incomeRequired' }]);
  });

  it('sends Latin digits for names of numbers, phones and amounts', () => {
    const f = base();
    f.adults[0]!.phone = '٠٥٩٩١٢٣٤٥٦';
    f.adults[0]!.hasWealth = 'yes';
    f.adults[0]!.wealth.cash = '٣٫٥';
    const m = (toPayload(f, { currency: 'ILS', country: 'GZ', includeMedical: false, withIds: true }) as { units: Array<{ members: Array<Record<string, unknown>> }> }).units[0]!.members[0]!;
    expect(m.phone).toBe('0599123456');
    expect((m.wealth as Record<string, string>).cash).toBe('3.5');
  });

  it('omits medical for a user without the permission', () => {
    const f = base();
    f.medical = { [f.adults[0]!.key]: { ...newMedical(), condition: 'x' } };
    f.answers = { medicalNeed: 'yes' };
    expect(toPayload(f, { currency: 'ILS', country: 'GZ', includeMedical: false, withIds: true })).not.toHaveProperty('medical');
    expect(toPayload(f, { currency: 'ILS', country: 'GZ', includeMedical: true, withIds: true })).toHaveProperty('medical');
  });

  it('maps wakalah problems to localized keys, never English', () => {
    const f = base();
    const [a, b] = f.adults;
    f.wakalah = {
      [a!.key]: { on: true, scopes: ['other'], otherProject: '', consentMethod: 'verbal_witness', witnessName: 'A', witnessName2: '', validUntil: '2000-01-01' },
      [b!.key]: { on: true, scopes: [], otherProject: '', consentMethod: 'signature', witnessName: '', witnessName2: '', validUntil: '' },
    };
    const keys = validateForm(f, { phoneCode: '+970', currency: 'ILS', country: 'GZ', includeMedical: false }).map((p) => p.key);
    expect(keys).toEqual(expect.arrayContaining(['intake.err.otherProject', 'intake.err.witnesses', 'intake.err.validUntilPast', 'intake.err.scopes']));
    expect(keys.every((k) => k.startsWith('intake.err.'))).toBe(true);
    expect(issueKey(['x'], 'Some new English message')).toBe('intake.err.invalid');
  });
});

describe('the wakalah text', () => {
  const consentOf = (c: Call) => (c.body as { payload: { consent: Record<string, unknown> } }).payload.consent;
  const submits = (calls: Call[]) => calls.filter((c) => c.path.endsWith('/submit'));

  it('comes from the server in the user\'s language, and its version goes with the consent', async () => {
    const { calls } = setup();
    await fillSingleMother();
    expect(screen.getByTestId('wakalah-wording').textContent).toBe('English statement v0.1');
    fireEvent.click(screen.getByRole('button', { name: 'Submit intake' }));
    await waitFor(() => expect(submits(calls)).toHaveLength(1));
    expect(consentOf(draftBodies(calls).at(-1)!)).toMatchObject({ wakalahWordingVersion: 'v0.1', wakalahAcknowledged: true });
    cleanup();
    setup({ lang: 'ar' });
    await choose('أم وحيدة مع أطفال');
    expect(screen.getByTestId('wakalah-wording').textContent).toBe('Arabic statement v0.1');
  });

  it('a new text approved while the form is open: nothing is lost, the new text is shown, and it must be ticked again', async () => {
    let inUse = 'v0.1';
    const { calls } = setup({ routes: {
      'GET /api/wakalah/wording': () => ({ body: wording(inUse) }),
      'POST /api/intake/drafts/d1/submit': () => (consentOf(draftBodies(calls).at(-1)!).wakalahWordingVersion === inUse
        ? { status: 201, body: { householdIds: ['h1'] } }
        : { status: 409, body: { error: 'wakalah_wording_changed', params: { current: inUse, sent: 'v0.1' }, message: 'English for logs' } }),
    } });
    await fillSingleMother();
    inUse = 'v1.0';
    fireEvent.click(screen.getByRole('button', { name: 'Submit intake' }));
    expect(await screen.findByText(/A new wakalah text was approved while this form was open, so nothing was sent/)).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('wakalah-wording').textContent).toBe('English statement v1.0'));
    expect(screen.getByTestId('wakalah-wording-new').textContent).toContain('(v1.0)');
    expect(nameBox(adult1()).value).toBe('Fatima');
    const ack = screen.getByLabelText(/I have read the wakalah/) as HTMLInputElement;
    expect(ack.checked).toBe(false);
    const send = screen.getByRole('button', { name: 'Submit intake' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.click(ack);
    // everyone agrees to the new text, not only whoever ticks the wakalah
    expect(send.disabled).toBe(true);
    everyoneAgrees();
    fireEvent.click(send);
    await waitFor(() => expect(submits(calls)).toHaveLength(2));
    expect(consentOf(draftBodies(calls).at(-1)!)).toMatchObject({ wakalahWordingVersion: 'v1.0', wakalahAcknowledged: true });
    expect(await screen.findByText(/1 /)).toBeTruthy();
  });

  it('while the new text loads, the old one is gone and cannot be ticked: a tick never carries over to an unread text', async () => {
    let refused = false;
    let deliver: (r: Reply) => void = () => undefined;
    setup({ routes: {
      'GET /api/wakalah/wording': () => (refused ? new Promise<Reply>((resolve) => { deliver = resolve; }) : { body: wording('v0.1') }),
      'POST /api/intake/drafts/d1/submit': () => { refused = true; return { status: 409, body: { error: 'wakalah_wording_changed', params: { current: 'v1.0', sent: 'v0.1' }, message: 'English for logs' } }; },
    } });
    await fillSingleMother();
    fireEvent.click(screen.getByRole('button', { name: 'Submit intake' }));
    await screen.findByText(/A new wakalah text was approved while this form was open/);
    const ack = () => screen.getByLabelText(/I have read the wakalah/) as HTMLInputElement;
    expect(screen.queryByTestId('wakalah-wording')).toBeNull();
    expect(ack().disabled).toBe(true);
    deliver({ body: wording('v1.0') });
    expect((await screen.findByTestId('wakalah-wording')).textContent).toBe('English statement v1.0');
    expect(ack().checked).toBe(false);
    expect(ack().disabled).toBe(false);
  });

  it('a text that cannot be loaded blocks the submit, says why, and can be retried', async () => {
    let ok = false;
    setup({ routes: { 'GET /api/wakalah/wording': () => (ok ? { body: wording('v0.1') } : { status: 500 }) } });
    await choose('Single mother with children');
    expect((await screen.findByTestId('wakalah-wording-failed')).textContent).toContain('could not be loaded');
    expect((screen.getByLabelText(/I have read the wakalah/) as HTMLInputElement).disabled).toBe(true);
    ok = true;
    fireEvent.click(within(screen.getByTestId('wakalah-wording-failed')).getByRole('button', { name: 'Retry' }));
    expect((await screen.findByTestId('wakalah-wording')).textContent).toBe('English statement v0.1');
  });
});

describe('Arabic', () => {
  it('renders the form in Arabic with localized labels', async () => {
    setup({ lang: 'ar' });
    expect(await screen.findByRole('heading', { level: 1, name: 'استمارة مستفيد جديد' })).toBeTruthy();
    expect(await screen.findByLabelText('أم وحيدة مع أطفال')).toBeTruthy();
  });
});

describe('staff intake messaging consent boxes', () => {
  it('show the owner\'s WhatsApp wording verbatim beside a person with a phone, and post consent.perPerson[].messaging', async () => {
    const { calls } = setup();
    await fillSingleMother();
    const wording = STAFF_INTAKE_WHATSAPP_WORDING.en;
    // no phone on the form: nothing to attach the consent to, so no box
    change(adult1().getByLabelText('Phone number'), '');
    expect(screen.queryByLabelText(wording)).toBeNull();
    change(adult1().getByLabelText('Phone number'), '0599123456');
    const whatsapp = screen.getByLabelText(wording) as HTMLInputElement;
    expect(whatsapp.checked).toBe(false); // unticked by default
    expect((screen.getByLabelText(STAFF_INTAKE_SMS_WORDING.en) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(whatsapp);
    fireEvent.click(screen.getByRole('button', { name: 'Submit intake' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/api/intake/drafts/d1/submit')).toBe(true));
    const saved = calls.filter((c) => c.path.startsWith('/api/intake/drafts') && c.method !== 'GET' && !c.path.endsWith('/submit')).at(-1)!;
    const per = (saved.body as { payload: { consent: { perPerson: Array<{ personKey: string; messaging?: unknown }> } } }).payload.consent.perPerson;
    expect(per[0]!.messaging).toEqual({ whatsapp: true, sms: false, wordingVersion: '2026-12-v1' });
    expect(per[1]!.messaging).toBeUndefined(); // the child has no phone and nothing ticked
  });

  it('unticking the person\'s consent after ticking a box sends no messaging for them', async () => {
    const { calls } = setup();
    await fillSingleMother();
    change(adult1().getByLabelText('Phone number'), '0599123456');
    fireEvent.click(screen.getByLabelText(STAFF_INTAKE_WHATSAPP_WORDING.en));
    fireEvent.click(document.querySelector('[data-consent]') as HTMLElement); // the head's own consent off
    fireEvent.click(screen.getByLabelText(/Omar .*consent given by the head/));
    await act(async () => { await new Promise((r) => setTimeout(r, 2200)); });
    const saved = calls.filter((c) => c.path.startsWith('/api/intake/drafts') && c.method !== 'GET' && !c.path.endsWith('/submit')).at(-1)!;
    const per = (saved.body as { payload: { consent: { perPerson: Array<{ agreed: boolean; messaging?: unknown }> } } }).payload.consent.perPerson;
    expect(per[0]).toMatchObject({ agreed: false });
    expect(per[0]!.messaging).toBeUndefined();
  });

  it('say it in Arabic with the owner\'s Arabic wording', () => {
    const form = { ...initialForm(), agreed: ['k1'], adults: [newPerson('a', { key: 'k1', phone: '0599123456' })] };
    render(
      <I18nextProvider i18n={createI18n('ar')}>
        <Consent form={form} wording={{ shown: wording('v0.1'), state: 'ready', changed: false, retry: () => undefined, replace: () => undefined }} units={[{ kind: 'main', memberKeys: ['k1'] } as never]} labelOf={() => 'فاطمة'} indexOf={() => 0} isMinor={() => false} hasPhone={() => true} errors={{}} onChange={() => undefined} />
      </I18nextProvider>,
    );
    expect(screen.getByLabelText(STAFF_INTAKE_WHATSAPP_WORDING.ar)).toBeTruthy();
    expect(screen.getByLabelText(STAFF_INTAKE_SMS_WORDING.ar)).toBeTruthy();
    expect(STAFF_INTAKE_SMS_WORDING.ar).toContain('رسائل نصية SMS');
  });
});
