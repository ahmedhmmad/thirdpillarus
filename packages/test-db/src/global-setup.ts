import { randomUUID } from 'node:crypto';
import { getContainerRuntimeClient } from 'testcontainers';
import { applyContainerDefaults, RUN_LABEL } from './container-env';

/**
 * Tags every Postgres container of this run (startTestDb labels them with BMS_TEST_RUN) and removes them all in teardown.
 * Ryuk is disabled on Podman, so a test file that fails before its own stop() would otherwise leak its container.
 */
export default function setup(): () => Promise<void> {
  applyContainerDefaults();
  const run = (process.env.BMS_TEST_RUN ??= randomUUID());
  return async () => {
    const client = await getContainerRuntimeClient();
    const leaked = (await client.container.list()).filter((c) => c.Labels?.[RUN_LABEL] === run);
    await Promise.allSettled(leaked.map((c) => client.container.getById(c.Id).remove({ force: true, v: true })));
  };
}
