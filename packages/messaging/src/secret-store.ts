import { GetParameterCommand, PutParameterCommand, SSMClient } from '@aws-sdk/client-ssm';

export type SecretName = '/bms/twilio/api-key-secret' | '/bms/twilio/auth-token' | '/bms/turnstile/secret';

/** SSM keeps this many versions per parameter; an older one cannot be read any more. */
export const SSM_MAX_VERSIONS = 100;

/** The version asked for no longer exists (SSM keeps only the newest 100). */
export class SecretVersionNotFound extends Error {
  constructor(readonly secret: SecretName, readonly version: number) {
    super(`secret ${secret} version ${version} is not available`);
    this.name = 'SecretVersionNotFound';
  }
}

/**
 * Secrets are written as new versions and read back by explicit version, never "latest": a half-finished save cannot be
 * used by a reader, because nothing refers to its versions until the database activates them.
 */
export interface SecretStore {
  /** Writes a new version and returns its number. Nothing refers to it yet. */
  put(name: SecretName, value: string): Promise<number>;
  /** Throws SecretVersionNotFound when that version no longer exists; any other error means the store is unavailable. */
  get(name: SecretName, version: number): Promise<string>;
}

type SsmLike = Pick<SSMClient, 'send'>;

export class SsmSecretStore implements SecretStore {
  /** `keyAlias` is the messaging key, e.g. `alias/bms-prod-messaging`. */
  constructor(private readonly ssm: SsmLike, private readonly keyAlias: string) {}

  async put(name: SecretName, value: string): Promise<number> {
    const out = await this.ssm.send(new PutParameterCommand({ Name: name, Value: value, Type: 'SecureString', KeyId: this.keyAlias, Overwrite: true }));
    if (!out.Version) throw new Error(`SSM returned no version for ${name}`);
    return out.Version;
  }

  async get(name: SecretName, version: number): Promise<string> {
    try {
      const out = await this.ssm.send(new GetParameterCommand({ Name: `${name}:${version}`, WithDecryption: true }));
      const value = out.Parameter?.Value;
      if (value === undefined) throw new Error(`SSM returned no value for ${name}:${version}`);
      return value;
    } catch (e) {
      if ((e as { name?: string }).name === 'ParameterVersionNotFound') throw new SecretVersionNotFound(name, version);
      throw e;
    }
  }
}

/** The SSM store the deployed processes use: one client for the region, the customer-managed key by alias. */
export const ssmSecretStore = (region: string | undefined, keyAlias: string): SecretStore => new SsmSecretStore(new SSMClient({ region }), keyAlias);
