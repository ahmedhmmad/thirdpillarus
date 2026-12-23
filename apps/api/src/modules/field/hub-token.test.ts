import { randomBytes, randomUUID, sign } from 'node:crypto';
import { expect, it } from 'vitest';
import { TEST_FIELD_SIGNING_KEY } from '../../config';
import { issueHubToken, verifyHubToken } from './hub-token';
import { privateKeyFromSeed, publicKeyFromSeed } from './signing';

const scope = {
  countryId: randomUUID(), distributionId: randomUUID(), userId: randomUUID(),
  deviceId: randomUUID(), packageId: randomUUID(),
};
const key = publicKeyFromSeed(TEST_FIELD_SIGNING_KEY);
const hour = 3600000;

it('limits staff access to the original scope, distribution end and 72 hours, and tells the window it was valid in', () => {
  const token = issueHubToken(scope, 1, 100 * hour, TEST_FIELD_SIGNING_KEY)!;
  expect(verifyHubToken(token, scope, key)).toEqual({ issued: 1, expires: 72 * hour + 1 });
  const short = issueHubToken(scope, 1, hour, TEST_FIELD_SIGNING_KEY)!;
  expect(verifyHubToken(short, scope, key)).toEqual({ issued: 1, expires: hour });
  expect(issueHubToken(scope, 2, 2, TEST_FIELD_SIGNING_KEY)).toBeUndefined();
});

it('refuses another scope, a changed text, another key and a lifetime over 72 hours even when it is signed', () => {
  const token = issueHubToken(scope, 1, 100 * hour, TEST_FIELD_SIGNING_KEY)!;
  for (const field of Object.keys(scope)) {
    expect(verifyHubToken(token, { ...scope, [field]: randomUUID() }, key)).toBeNull();
  }
  const parts = token.split('.');
  expect(verifyHubToken(token + 'x', scope, key)).toBeNull();
  expect(verifyHubToken([...parts.slice(0, 7), String(71 * hour), parts[8]].join('.'), scope, key)).toBeNull();
  expect(verifyHubToken(token, scope, publicKeyFromSeed(randomBytes(32).toString('base64')))).toBeNull();
  const signed = (issued: number, expires: number) => {
    const body = [...parts.slice(0, 6), issued, expires].join('.');
    return `${body}.${sign(null, Buffer.from(body), privateKeyFromSeed(TEST_FIELD_SIGNING_KEY)).toString('base64')}`;
  };
  expect(verifyHubToken(signed(1, hour), scope, key)).not.toBeNull();
  expect(verifyHubToken(signed(1, 72 * hour + 2), scope, key)).toBeNull();
  expect(verifyHubToken(signed(hour, hour), scope, key)).toBeNull();
});
