import { KMSClient } from '@aws-sdk/client-kms';
import { KmsIdNumbers, type IdNumbers } from './id-number';
import { FakeIdNumbers } from './id-number.fake';

/** Real KMS when ID_NUMBER_KEY_ID is set; the fake only under NODE_ENV=test; anything else fails at boot. */
export function idNumbersFromEnv(env: NodeJS.ProcessEnv = process.env): IdNumbers {
  const keyId = env.ID_NUMBER_KEY_ID;
  if (keyId) {
    if (!env.ID_HMAC_KEY) throw new Error('ID_HMAC_KEY is required when ID_NUMBER_KEY_ID is set');
    return new KmsIdNumbers(new KMSClient({ region: env.AWS_REGION }), keyId, env.ID_HMAC_KEY);
  }
  if (env.NODE_ENV === 'test') return new FakeIdNumbers();
  throw new Error('ID_NUMBER_KEY_ID is required (the fake ID number service is only allowed when NODE_ENV=test)');
}
