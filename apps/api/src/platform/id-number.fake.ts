import { randomBytes } from 'node:crypto';
import { DecryptCommand, GenerateDataKeyCommand } from '@aws-sdk/client-kms';
import { KmsIdNumbers } from './id-number';

const LOCAL_KEY = Buffer.alloc(32, 7);

/** In-memory KMS stand-in: wraps data keys with a prefix. Test use only. */
const fakeKms = {
  send(cmd: unknown): Promise<unknown> {
    if (cmd instanceof GenerateDataKeyCommand) {
      const plain = randomBytes(32);
      return Promise.resolve({ Plaintext: new Uint8Array(plain), CiphertextBlob: new Uint8Array(Buffer.concat([Buffer.from('FAKE'), plain])) });
    }
    if (cmd instanceof DecryptCommand) {
      return Promise.resolve({ Plaintext: new Uint8Array(Buffer.from(cmd.input.CiphertextBlob as Uint8Array).subarray(4)) });
    }
    return Promise.reject(new Error('unsupported fake KMS command'));
  },
};

/** Same format and behaviour as KmsIdNumbers with a fixed local HMAC key and no network. Tests only. */
export class FakeIdNumbers extends KmsIdNumbers {
  constructor() {
    super(fakeKms as never, 'fake-key', LOCAL_KEY.toString('hex'));
  }
}
