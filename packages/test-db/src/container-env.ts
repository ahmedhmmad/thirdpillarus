// Podman defaults for local Windows runs. CI (Linux) uses its normal Docker.
export function applyContainerDefaults(): void {
  if (process.platform === 'win32') {
    process.env.DOCKER_HOST ??= 'npipe:////./pipe/podman-machine-default';
    process.env.TESTCONTAINERS_RYUK_DISABLED ??= 'true';
  }
}

/** Label on every test Postgres container: the run id set by the global setup, so its teardown can remove leftovers. */
export const RUN_LABEL = 'bms.test-run';
