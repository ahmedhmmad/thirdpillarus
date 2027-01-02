import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startHarness } from '../../../test/harness';
import { families as manyFamilies, family, newToken, type H } from './public-fixtures';

describe('public digital ID', () => {
  let h: H;
  let gz: string;
  let ipSeq = 0;
  /** Each test uses its own address unless it says otherwise, so the limits of one test never touch another. */
  const freshIp = () => `198.51.100.${(++ipSeq % 250) + 1}`;
  const open = (token: unknown, ip = freshIp(), path = '/api/public/digital-id') =>
    h.withOrigin(h.http().post(path)).set('x-bms-client-ip', ip).send({ token });
  const setDisplay = (v: Record<string, boolean>) =>
    h.admin(`update countries set settings = jsonb_set(settings, '{idDisplay}', $2::jsonb) where id = $1`, [gz, JSON.stringify(v)]);
  afterEach(() => vi.restoreAllMocks());

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
  });
  afterAll(() => h?.stop());

  it('opens the card with no sign-in: household, holder, details, nothing cached or indexed', async () => {
    const f = await family(h, gz);
    const [prog] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en) values ('WID-1','دعم الأرامل','Widow Support') returning id`);
    await h.admin(`insert into enrollments (country_id, household_id, program_id, status) values ($1,$2,$3,'active')`, [gz, f.hh, prog!.id]);
    await h.admin(`insert into persons (country_id, household_id, role_in_household, name_ar, name_en) values ($1,$2,'child','عمر أبو حسن','Omar Abu Hasan')`, [gz, f.hh]);
    const res = await open(f.token).expect(200);
    expect(res.body).toMatchObject({
      household: { refCode: expect.stringMatching(/^TP-X-/), displayName: 'فاطمة أبو حسن', size: 2, country: { code: 'GZ', nameEn: 'Gaza' } },
      holder: { name: 'فاطمة أبو حسن', nameEn: 'Fatima Abu Hasan', role: 'head' },
      members: [{ nameAr: 'عمر', nameEn: 'Omar' }],
      programs: [{ nameAr: 'دعم الأرامل', nameEn: 'Widow Support' }],
      beneficiarySince: '2026-02-14',
      nextDistributions: [],
      qrToken: f.token,
    });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-robots-tag']).toMatch(/noindex/);
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('refuses a token passed as a query parameter (400 token_in_url) without looking it up', async () => {
    const f = await family(h, gz);
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    for (const url of [`/api/public/digital-id?token=${f.token}`, `/api/public/digital-id?t=${encodeURIComponent(f.token)}`, '/api/public/digital-id?Token=x']) {
      const res = await h.withOrigin(h.http().post(url)).set('x-bms-client-ip', freshIp()).send({ token: f.token }).expect(400);
      expect(res.body).toMatchObject({ code: 'token_in_url', message: { en: expect.any(String), ar: expect.any(String) } });
    }
    expect(spy.mock.calls.map((c) => String(c[0]))).toContain(JSON.stringify({ metric: 'PublicRefusals', reason: 'token_in_url' }));
    // a GET of the page's own path is not an API route at all
    await h.withOrigin(h.http().get(`/api/public/digital-id?token=${f.token}`)).expect(404);
  });

  it('unknown, revoked, family-kind and inactive-household tokens give identical 404 bodies', async () => {
    const revoked = await family(h, gz, { revoked: true });
    const familyKind = await family(h, gz, { kind: 'family' });
    const inactive = await family(h, gz, { status: 'inactive' });
    const bodies: unknown[] = [];
    for (const t of [newToken(), revoked.token, familyKind.token, inactive.token, 'not-a-token', 'x'.repeat(150)]) {
      const res = await open(t).expect(404);
      bodies.push(res.body);
    }
    expect(bodies[0]).toEqual({ code: 'link_not_valid', message: { en: expect.stringContaining('not valid'), ar: expect.any(String) } });
    for (const b of bodies) expect(b).toEqual(bodies[0]);
  });

  it('unknown and revoked tokens take similar time (each runs one hash lookup)', async () => {
    const revoked = await family(h, gz, { revoked: true });
    const timeIt = async (token: () => string) => {
      const ip = freshIp();
      const samples: number[] = [];
      for (let i = 0; i < 12; i++) {
        const t0 = process.hrtime.bigint();
        await open(token(), ip).expect(404);
        samples.push(Number(process.hrtime.bigint() - t0) / 1e6);
      }
      return samples.sort((a, b) => a - b)[6]!;
    };
    await timeIt(newToken); // warm-up
    const unknown = await timeIt(newToken);
    const gone = await timeIt(() => revoked.token);
    expect(Math.abs(unknown - gone)).toBeLessThan(Math.max(25, 1.5 * Math.min(unknown, gone)));
  });

  it('Review Focus 1: 100 families behind one IP each open their card 3 times in a minute, and none is refused', async () => {
    const families = await manyFamilies(h, gz, 100);
    const sharedIp = '203.0.113.50';
    const requests = families.flatMap((f) => [f, f, f]);
    const statuses: number[] = [];
    for (let i = 0; i < requests.length; i += 25) {
      statuses.push(...(await Promise.all(requests.slice(i, i + 25).map(async (f) => (await open(f.token, sharedIp)).status))));
    }
    expect(statuses).toHaveLength(300);
    expect(statuses.filter((s) => s !== 200)).toEqual([]);
  }, 120_000);

  it('Review Focus 1: one IP trying 31 invalid tokens in an hour is refused on the 31st with the bilingual message', async () => {
    const ip = '203.0.113.77';
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    for (let i = 1; i <= 30; i++) await open(newToken(), ip).expect(404);
    const res = await open(newToken(), ip).expect(429);
    expect(res.body).toMatchObject({ code: 'too_many_attempts', message: { en: 'Too many attempts. Try again in an hour.', ar: expect.stringContaining('ساعة') } });
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(3000);
    const lines = spy.mock.calls.map((c) => String(c[0]));
    expect(lines.filter((l) => l === JSON.stringify({ metric: 'InvalidTokenBurst' }))).toHaveLength(31);
    expect(lines).toContain(JSON.stringify({ metric: 'PublicRefusals', reason: 'invalid_attempts' }));
    // another address is not affected, and a family on the blocked address still opens its own valid card
    await open(newToken(), '203.0.113.78').expect(404);
    const f = await family(h, gz);
    await open(f.token, ip).expect(200);
  });

  it('serves the photo through the API only when the country setting is on; otherwise the same 404 as an invalid link', async () => {
    const f = await family(h, gz);
    const [type] = await h.admin<{ id: string }>(`select document_type_id as id from upload_field_defaults where field = 'portrait_photo'`);
    await h.admin(
      `insert into documents (country_id, household_id, person_id, document_type_id, area, s3_key, sha256, size_bytes, content_type, status, uploaded_at)
       values ($1,$2,$3,$4,'general','docs/portrait-x.png',$5,10,'image/png','uploaded',now())`, [gz, f.hh, f.head, type!.id, '0'.repeat(64)]);
    const png = Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG\r\n\x1a\n'), Buffer.alloc(40, 7)]);
    h.files.put('docs/portrait-x.png', png, 'image/png');
    const photo = (token: string) => h.withOrigin(h.http().post('/api/public/digital-id/photo')).set('x-bms-client-ip', freshIp()).send({ token });
    try {
      await setDisplay({ photo: false });
      const off = (await open(f.token).expect(200)).body;
      expect(off.hasPhoto).toBeUndefined();
      expect(JSON.stringify(off)).not.toContain('portrait-x');
      const none = await photo(f.token).expect(404);
      const invalid = await photo(newToken()).expect(404);
      expect(none.body).toEqual(invalid.body);
      await setDisplay({ photo: true });
      const on = (await open(f.token).expect(200)).body;
      expect(on.hasPhoto).toBe(true);
      expect(JSON.stringify(on)).not.toMatch(/portrait-x|memory:/);
      const img = await photo(f.token).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); }).expect(200);
      expect(img.headers['content-type']).toBe('image/png');
      expect(img.headers['cache-control']).toBe('no-store');
      expect(Buffer.compare(img.body as Buffer, png)).toBe(0);
      await photo(newToken()).expect(404); // an invalid token still gets nothing
    } finally {
      await setDisplay({ photo: false });
    }
  });

  it('applies the other display settings', async () => {
    const f = await family(h, gz);
    try {
      await setDisplay({ coveredMembers: false, programs: false, beneficiarySince: false });
      const res = (await open(f.token).expect(200)).body;
      for (const k of ['members', 'programs', 'beneficiarySince']) expect(res[k], k).toBeUndefined();
    } finally {
      await setDisplay({ coveredMembers: true, programs: true, beneficiarySince: true });
    }
  });

  describe('next distributions', () => {
    let program: string, location: string, n = 0;
    beforeAll(async () => {
      [{ id: program }] = (await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en) values ('ND-1','برنامج','Program') returning id`)) as [{ id: string }];
      [{ id: location }] = (await h.admin<{ id: string }>(`insert into locations (country_id, name, address, map_url) values ($1,'Community centre','Deir al-Balah','https://maps.google.com/?q=1') returning id`, [gz])) as [{ id: string }];
    });
    /** A date relative to the country's today (Asia/Gaza), so the test holds whatever hour it runs. */
    const day = async (offset: number) =>
      (await h.admin<{ d: string }>(`select to_char((now() at time zone 'Asia/Gaza')::date + $1::int, 'YYYY-MM-DD') as d`, [offset]))[0]!.d;
    async function dist(hh: string, date: string, over: { title?: string; status?: string; recipient?: string; start?: string; end?: string } = {}) {
      const [d] = await h.admin<{ id: string }>(
        `insert into distributions (country_id, ref_code, program_id, title, date, start_time, end_time, location_id, fund_rule, currency, status)
         values ($1,$2,$3,$4,$5,$6,$7,$8,'zakat_and_sadaqah','USD','pending') returning id`,
        [gz, `ND-${++n}-${Math.random().toString(36).slice(2, 8)}`, program, over.title ?? 'Winter parcels', date, over.start ?? '09:00', over.end ?? '12:00', location]);
      await h.admin(`insert into distribution_recipients (country_id, distribution_id, household_id, status) values ($1,$2,$3,$4)`, [gz, d!.id, hh, over.recipient ?? 'waiting']);
      if ((over.status ?? 'scheduled') !== 'pending') await h.admin(`update distributions set status = $2 where id = $1`, [d!.id, over.status ?? 'scheduled']);
      return d!.id;
    }

    it('lists upcoming distributions, nearest first, three at most; past, closed, removed and collected ones are left out', async () => {
      const f = await family(h, gz);
      await dist(f.hh, await day(-1), { title: 'Yesterday' });
      await dist(f.hh, await day(1), { title: 'Closed', status: 'closed' });
      await dist(f.hh, await day(1), { title: 'Removed', recipient: 'removed' });
      await dist(f.hh, await day(1), { title: 'Collected', recipient: 'collected' });
      for (const [i, t] of ['D', 'B', 'C', 'A'].entries()) await dist(f.hh, await day([4, 2, 3, 1][i]!), { title: t });
      const res = (await open(f.token).expect(200)).body;
      expect(res.nextDistributions.map((x: { name: string }) => x.name)).toEqual(['A', 'B', 'C']);
      expect(res.nextDistributions[0]).toEqual({ name: 'A', date: await day(1), start: '09:00', end: '12:00', location: { name: 'Community centre', address: 'Deir al-Balah' } });
    });

    it('another household\'s distribution is never shown', async () => {
      const mine = await family(h, gz);
      const other = await family(h, gz);
      await dist(other.hh, await day(1), { title: 'Not mine' });
      expect((await open(mine.token).expect(200)).body.nextDistributions).toEqual([]);
    });

    it('country settings can hide the dates and the places', async () => {
      const f = await family(h, gz);
      await dist(f.hh, await day(1));
      try {
        await setDisplay({ distributionDates: false, distributionLocations: false });
        expect((await open(f.token).expect(200)).body.nextDistributions).toEqual([{ name: 'Winter parcels' }]);
      } finally {
        await setDisplay({ distributionDates: true, distributionLocations: true });
      }
    });
  });

  it('never includes ID numbers, phone numbers or other households', async () => {
    const f = await family(h, gz);
    const other = await family(h, gz, { nameEn: 'Zaynab Neighbour', nameAr: 'زينب الجارة' });
    const [phone] = await h.admin<{ id: string }>(`insert into phone_numbers (e164) values ('+970599123456') returning id`);
    await h.admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) values ($1,$2,$3,'own')`, [gz, f.head, phone!.id]);
    const text = JSON.stringify((await open(f.token).expect(200)).body);
    // the '#' in the made-up ID ending keeps it out of random ids, which can hold any four digits
    for (const secret of ['77#88', '599123456', '+970', 'id_number', 'idLast4', 'Zaynab', 'زينب', other.hh, other.token]) expect(text, secret).not.toContain(secret);
  });

  it('is a public route (no sign-in needed) and a body without a token is a 422', async () => {
    await h.withOrigin(h.http().post('/api/public/digital-id')).set('x-bms-client-ip', freshIp()).send({}).expect(422);
    // without the origin secret the guard refuses, as for every route
    await h.http().post('/api/public/digital-id').send({ token: newToken() }).expect(403);
  });
});
