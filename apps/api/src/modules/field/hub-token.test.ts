import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { TEST_FIELD_SIGNING_KEY } from '../../config';
import { issueHubToken, verifyHubToken } from './hub-token';
import { publicKeyFromSeed } from './signing';

const scope = {
  countryId: randomUUID(), distributionId: randomUUID(), userId: randomUUID(),
  deviceId: randomUUID(), packageId: randomUUID(),
};
const key = publicKeyFromSeed(TEST_FIELD_SIGNING_KEY);
const hour = 3600000;

it('limits staff access to the original scope, distribution end and 72 hours', () => {
  const token = issueHubToken(scope, 1, 100 * hour, TEST_FIELD_SIGNING_KEY)!;
  expect(verifyHubToken(token, scope, 1, key)).toBe(true);
  for (const field of Object.keys(scope)) {
    expect(verifyHubToken(token, { ...scope, [field]: randomUUID() }, 2, key)).toBe(false);
  }
  expect(verifyHubToken(token, scope, 0, key)).toBe(false);
  expect(verifyHubToken(token, scope, 72 * hour + 1, key)).toBe(false);
  expect(verifyHubToken(token + 'x', scope, 2, key)).toBe(false);
  expect(issueHubToken(scope, 2, 2, TEST_FIELD_SIGNING_KEY)).toBeUndefined();
  const short = issueHubToken(scope, 1, hour, TEST_FIELD_SIGNING_KEY)!;
  expect(verifyHubToken(short, scope, hour, key)).toBe(false);
});
