import { SecretVersionNotFound, SSM_MAX_VERSIONS, type SecretName, type SecretStore } from './secret-store';

/** In-memory store with SSM's rules: versions count up from 1, only the newest 100 stay readable, "latest" does not exist. */
export class FakeSecretStore implements SecretStore {
  private readonly versions = new Map<SecretName, Map<number, string>>();
  private readonly counters = new Map<SecretName, number>();
  /** Every get, in order, for tests that check reads are by explicit version. */
  readonly reads: Array<{ name: SecretName; version: number }> = [];
  /** Set to make the next calls fail like an unreachable SSM; null = healthy. */
  unavailable: Error | null = null;

  put(name: SecretName, value: string): Promise<number> {
    if (this.unavailable) return Promise.reject(this.unavailable);
    const version = (this.counters.get(name) ?? 0) + 1;
    this.counters.set(name, version);
    const byVersion = this.versions.get(name) ?? new Map<number, string>();
    byVersion.set(version, value);
    byVersion.delete(version - SSM_MAX_VERSIONS);
    this.versions.set(name, byVersion);
    return Promise.resolve(version);
  }

  get(name: SecretName, version: number): Promise<string> {
    if (this.unavailable) return Promise.reject(this.unavailable);
    this.reads.push({ name, version });
    const value = this.versions.get(name)?.get(version);
    return value === undefined ? Promise.reject(new SecretVersionNotFound(name, version)) : Promise.resolve(value);
  }

  /** Forget everything, as a new parameter store (version numbers start again at 1). */
  reset(): void {
    this.versions.clear();
    this.counters.clear();
    this.reads.length = 0;
    this.unavailable = null;
  }

  /** How many versions of the secret were ever written (the newest version number). */
  latestVersion(name: SecretName): number {
    return this.counters.get(name) ?? 0;
  }
}
