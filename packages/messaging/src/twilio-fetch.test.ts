import { describe, expect, it } from 'vitest';
import { FetchTwilio, validateTwilioSignature } from './twilio-fetch';
import { FakeTwilio } from './twilio-fake';
import { ENDPOINT_HINTS, isTwilioUnreachableStatus } from './twilio-port';

const creds = { accountSid: 'AC' + 'a'.repeat(32), apiKeySid: 'SK' + 'b'.repeat(32), apiKeySecret: 'secret-value' };

/** A fetch that answers by URL substring: first match wins, 200 otherwise. */
const stub = (answers: Array<[string, number | Error]> = [], bodies: Record<string, unknown> = {}) => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const f = ((url: string, init: RequestInit) => {
    calls.push({ url, init });
    const hit = answers.find(([k]) => url.includes(k));
    if (hit && hit[1] instanceof Error) return Promise.reject(hit[1]);
    const status = (hit?.[1] as number | undefined) ?? 200;
    const body = Object.entries(bodies).find(([k]) => url.includes(k))?.[1] ?? {};
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  }) as unknown as typeof fetch;
  return { tw: new FetchTwilio(f), calls };
};

describe('FetchTwilio credential checks', () => {
  it('checkApiKey reports which endpoint refused (403 on Content)', async () => {
    const { tw } = stub([['content.twilio.com', 403]]);
    const report = await tw.checkApiKey(creds);
    expect(report.map((r) => r.endpoint)).toEqual(['messages', 'content', 'incoming_phone_numbers', 'messaging_services', 'whatsapp_senders']);
    expect(report.filter((r) => !r.ok)).toEqual([{ endpoint: 'content', ok: false, status: 403 }]);
    expect(ENDPOINT_HINTS.content).toBe('This API key cannot read message templates. Give it Content read access in Twilio.');
  });

  it('checkApiKey never reads the account resource, which Twilio refuses to every API key', async () => {
    const { tw, calls } = stub([[`/Accounts/${creds.accountSid}.json`, 403]]);
    const report = await tw.checkApiKey(creds);
    expect(report.every((r) => r.ok)).toBe(true);
    expect(calls.some((c) => c.url.endsWith(`/Accounts/${creds.accountSid}.json`))).toBe(false);
  });

  it('checkApiKey probes the WhatsApp senders endpoint the sync uses, with its own entry and hint', async () => {
    const { tw, calls } = stub([['v2/Channels/Senders', 403]]);
    const report = await tw.checkApiKey(creds);
    expect(report.filter((r) => !r.ok)).toEqual([{ endpoint: 'whatsapp_senders', ok: false, status: 403 }]);
    expect(calls.some((c) => c.url.includes('v2/Channels/Senders?Channel=whatsapp&PageSize=1'))).toBe(true);
    expect(ENDPOINT_HINTS.whatsapp_senders).toBe('This API key cannot read WhatsApp senders. Give it Messaging read access in Twilio.');
  });

  it('checkApiKey asks for one page of each endpoint with Basic auth by the API key', async () => {
    const { tw, calls } = stub();
    await tw.checkApiKey(creds);
    expect(calls).toHaveLength(5);
    for (const c of calls) {
      expect(c.url).toContain('PageSize=1'); // every check is a one-page list
      expect((c.init.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from(`${creds.apiKeySid}:${creds.apiKeySecret}`).toString('base64')}`);
    }
  });

  it('checkAuthToken is separate: the Account SID is the user, and a wrong token is a 401', async () => {
    const { tw, calls } = stub([['Accounts/', 401]]);
    expect(await tw.checkAuthToken({ accountSid: creds.accountSid, authToken: 'wrong' })).toEqual({ ok: false, status: 401 });
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from(`${creds.accountSid}:wrong`).toString('base64')}`);
  });

  it('a timeout or network error rejects (the caller says twilio_unreachable); 408, 429 and 5xx count as unreachable, 401/403 do not', async () => {
    const { tw } = stub([['Accounts/', new DOMException('timed out', 'TimeoutError')]]);
    await expect(tw.checkAuthToken({ accountSid: creds.accountSid, authToken: 't' })).rejects.toThrow();
    expect([408, 429, 500, 503].every(isTwilioUnreachableStatus)).toBe(true);
    expect([200, 401, 403, 404].some(isTwilioUnreachableStatus)).toBe(false);
  });
});

describe('signatures', () => {
  // The example in Twilio's "Validating Requests" documentation.
  const url = 'https://mycompany.com/myapp.php?foo=1&bar=2';
  const params = { CallSid: 'CA1234567890ABCDE', Caller: '+12349013030', Digits: '1234', From: '+12349013030', To: '+18005551212' };
  const SIGNATURE = '0/KCTR6DLpKmkAf8muzZqo1nDgQ=';
  it("validateTwilioSignature matches Twilio's documented example", () => {
    expect(validateTwilioSignature('12345', url, params, SIGNATURE)).toBe(true);
    // the older example of the same page (other caller number)
    expect(validateTwilioSignature('12345', url, { ...params, Caller: '+14158675309', From: '+14158675309' }, 'RSOYDt4T1cUTdK1PDd93/VVr8B8=')).toBe(true);
    expect(validateTwilioSignature('12345', url, { ...params, Digits: '1235' }, SIGNATURE)).toBe(false);
    expect(validateTwilioSignature('54321', url, params, SIGNATURE)).toBe(false);
    expect(validateTwilioSignature('12345', url, params, 'short')).toBe(false);
  });
  it('signatureSelfTest passes with the token and fails with another', () => {
    const { tw } = stub();
    expect(tw.signatureSelfTest('a-real-token')).toBe(true);
    expect(validateTwilioSignature('another-token', 'https://example.invalid/twilio/status?o=self-test', { MessageSid: 'SM0', MessageStatus: 'delivered' }, 'bm90LXRoZS1zaWduYXR1cmU=')).toBe(false);
  });
});

describe('FetchTwilio sending and lookup', () => {
  it('send posts form-encoded fields with a whatsapp: prefix on both numbers, and returns sid and status', async () => {
    const { tw, calls } = stub([], { 'Messages.json': { sid: 'SM1', status: 'queued' } });
    const r = await tw.send(creds, { from: '+15550001', to: '+15550002', contentSid: 'HX1', variables: { '1': 'Amal' }, statusCallback: 'https://x/cb', channel: 'whatsapp' });
    expect(r).toEqual({ sid: 'SM1', status: 'queued' });
    const form = new URLSearchParams(calls[0]!.init.body as string);
    expect(Object.fromEntries(form)).toEqual({ From: 'whatsapp:+15550001', To: 'whatsapp:+15550002', ContentSid: 'HX1', ContentVariables: '{"1":"Amal"}', StatusCallback: 'https://x/cb' });
    expect((calls[0]!.init.headers as Record<string, string>)['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });
  it('send through a messaging service uses MessagingServiceSid, and an SMS number gets no prefix', async () => {
    const { tw, calls } = stub([], { 'Messages.json': { sid: 'SM1', status: 'queued' } });
    await tw.send(creds, { from: 'MG' + 'c'.repeat(32), to: '+15550002', contentSid: 'HX1', variables: {}, statusCallback: 'https://x/cb', channel: 'sms' });
    const form = new URLSearchParams(calls[0]!.init.body as string);
    expect(form.get('MessagingServiceSid')).toBe('MG' + 'c'.repeat(32));
    expect(form.has('From')).toBe(false);
    expect(form.get('To')).toBe('+15550002');
  });
  it('a free-text send posts Body and no ContentSid or ContentVariables', async () => {
    const { tw, calls } = stub([], { 'Messages.json': { sid: 'SM2', status: 'queued' } });
    await tw.send(creds, { from: '+15550001', to: '+15550002', body: 'مرحبا', statusCallback: 'https://x/cb', channel: 'whatsapp' });
    const form = new URLSearchParams(calls[0]!.init.body as string);
    expect(Object.fromEntries(form)).toEqual({ From: 'whatsapp:+15550001', To: 'whatsapp:+15550002', Body: 'مرحبا', StatusCallback: 'https://x/cb' });
  });
  it('the fake records a free-text send with its body and no template', async () => {
    const fake = new FakeTwilio();
    await fake.send(creds, { from: '+1', to: '+2', body: 'Hi', statusCallback: 'u', channel: 'sms' });
    expect(fake.sent[0]).toMatchObject({ body: 'Hi', variables: {} });
    expect(fake.sent[0]!.contentSid).toBeUndefined();
  });
  it('a refused send throws with the status and no body', async () => {
    const { tw } = stub([['Messages.json', 429]]);
    await expect(tw.send(creds, { from: '+1', to: '+2', contentSid: 'HX1', variables: {}, statusCallback: 'u', channel: 'sms' })).rejects.toMatchObject({ status: 429 });
  });
  it('fetchMedia GETs a Twilio media URL with the API key and returns its bytes and type; deleteMedia DELETEs it, a 404 counts as gone', async () => {
    const url = `https://api.twilio.com/2010-04-01/Accounts/${creds.accountSid}/Messages/MM1/Media/ME1`;
    const { tw, calls } = stub([['Media/ME404', 404]]);
    const got = await tw.fetchMedia(creds, url, 1000) as { body: Buffer; contentType: string | null };
    expect(got.body.toString()).toBe('{}');
    expect(got.contentType).toMatch(/^text\/plain/);
    expect(calls[0]!.init.headers).toMatchObject({ Authorization: `Basic ${Buffer.from(`${creds.apiKeySid}:${creds.apiKeySecret}`).toString('base64')}` });
    await tw.deleteMedia(creds, url);
    expect(calls[1]).toMatchObject({ url, init: { method: 'DELETE' } });
    await expect(tw.deleteMedia(creds, url.replace('ME1', 'ME404'))).resolves.toBeUndefined();
  });
  it('media calls refuse a URL that is not Twilio\'s API (the URL comes from the webhook) and throw on a refusal', async () => {
    const { tw, calls } = stub([['Media/ME5', 503]]);
    await expect(tw.fetchMedia(creds, 'https://evil.example/Media/ME1', 1000)).rejects.toThrow(/not a Twilio media URL/);
    await expect(tw.deleteMedia(creds, 'http://api.twilio.com/2010-04-01/x')).rejects.toThrow(/not a Twilio media URL/);
    expect(calls).toHaveLength(0);
    await expect(tw.fetchMedia(creds, 'https://api.twilio.com/2010-04-01/Accounts/AC/Messages/MM/Media/ME5', 1000)).rejects.toMatchObject({ status: 503 });
  });
  it('fetchMedia stops at the limit: a declared size over it is refused unread; a stream with no size is cut once it passes the limit', async () => {
    const url = 'https://api.twilio.com/2010-04-01/Accounts/AC/Messages/MM/Media/ME1';
    let pulled = 0;
    const big = (declared: boolean) => (() => {
      const stream = new ReadableStream<Uint8Array>({
        pull(ctl) { pulled += 1; if (pulled > 100) ctl.close(); else ctl.enqueue(new Uint8Array(1024)); },
      });
      return Promise.resolve(new Response(stream, { status: 200, headers: declared ? { 'content-length': String(11 * 1024 * 1024) } : {} }));
    }) as unknown as typeof fetch;
    expect(await new FetchTwilio(big(true)).fetchMedia(creds, url, 10 * 1024 * 1024)).toEqual({ tooLarge: true });
    expect(pulled).toBeLessThanOrEqual(1);
    pulled = 0;
    expect(await new FetchTwilio(big(false)).fetchMedia(creds, url, 10 * 1024)).toEqual({ tooLarge: true });
    expect(pulled).toBeLessThan(20);
  });
  it('a refused media call throws an error that does not carry the media URL', async () => {
    const url = 'https://api.twilio.com/2010-04-01/Accounts/ACsecret/Messages/MMsecret/Media/MEsecret';
    const { tw } = stub([['MEsecret', 500]]);
    for (const p of [tw.fetchMedia(creds, url, 100), tw.deleteMedia(creds, url)]) {
      const e = await p.catch((x: Error) => x) as Error & { url: string };
      expect(e).toMatchObject({ status: 500 });
      expect(`${e.message} ${e.url} ${e.stack}`).not.toMatch(/secret|api\.twilio\.com/);
    }
  });
  it('the fake serves media it holds, counts deletes and can fail them', async () => {
    const fake = new FakeTwilio();
    fake.media.set('https://api.twilio.com/m/1', { body: Buffer.from('x'), contentType: 'image/jpeg' });
    expect(await fake.fetchMedia(creds, 'https://api.twilio.com/m/1', 1000)).toEqual({ body: Buffer.from('x'), contentType: 'image/jpeg' });
    await fake.deleteMedia(creds, 'https://api.twilio.com/m/1');
    expect(fake.mediaDeleted).toEqual(['https://api.twilio.com/m/1']);
    expect(fake.media.size).toBe(0);
  });
  it('deleteMessage DELETEs the message record; one Twilio does not know is done, a refusal throws', async () => {
    const { tw, calls } = stub([['Messages/SM404', 404], ['Messages/SM500', 500]]);
    await tw.deleteMessage(creds, 'SM1');
    expect(calls[0]).toMatchObject({ url: `https://api.twilio.com/2010-04-01/Accounts/${creds.accountSid}/Messages/SM1.json`, init: { method: 'DELETE' } });
    await expect(tw.deleteMessage(creds, 'SM404')).resolves.toBeUndefined();
    await expect(tw.deleteMessage(creds, 'SM500')).rejects.toMatchObject({ status: 500 });
  });
  it('fetchMessage maps price, unit and error code', async () => {
    const { tw } = stub([], { 'Messages/SM1.json': { sid: 'SM1', status: 'delivered', price: '-0.0050', price_unit: 'USD', error_code: null } });
    expect(await tw.fetchMessage(creds, 'SM1')).toEqual({ sid: 'SM1', status: 'delivered', price: '-0.0050', priceUnit: 'USD', errorCode: null });
  });
  it('listTemplates maps approval states: received is pending, no approval request is not_submitted', async () => {
    const mk = (sid: string, whatsapp?: string) => ({ sid, friendly_name: sid, language: 'ar', variables: { '1': 'x' }, types: { 'twilio/text': { body: 'hi {{1}}' } }, approval_requests: whatsapp ? { whatsapp: { status: whatsapp } } : {} });
    const { tw } = stub([], { ContentAndApprovals: { contents: [mk('HX1', 'approved'), mk('HX2', 'received'), mk('HX3', 'rejected'), mk('HX4')], meta: { next_page_url: null } } });
    const t = await tw.listTemplates(creds);
    expect(t.map((x) => x.whatsappState)).toEqual(['approved', 'pending', 'rejected', 'not_submitted']);
    expect(t[0]).toMatchObject({ contentSid: 'HX1', language: 'ar', variables: ['1'], body: 'hi {{1}}' });
  });
});
