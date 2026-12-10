// Podman defaults for local Windows runs. CI (Linux) uses its normal Docker.
export function applyContainerDefaults(): void {
  if (process.platform === 'win32') {
    process.env.DOCKER_HOST ??= 'npipe:////./pipe/podman-machine-default';
    process.env.TESTCONTAINERS_RYUK_DISABLED ??= 'true';
  }
}
