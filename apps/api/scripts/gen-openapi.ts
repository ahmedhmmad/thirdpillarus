import 'reflect-metadata';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { buildOpenApi } from '../src/platform/openapi';

async function main(): Promise<void> {
  // No DB connection is made until a query runs (pool is lazy); secrets are never read.
  const app = await NestFactory.create(
    AppModule.register({
      db: { url: 'postgres://unused@localhost/unused' },
      secrets: { get: () => Promise.resolve([]) },
      auth: { userPoolId: 'eu-west-1_unused', clientId: 'unused', region: 'eu-west-1' },
    }),
    { logger: false },
  );
  await app.init();
  const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'openapi.json');
  writeFileSync(out, JSON.stringify(buildOpenApi(app), null, 2) + '\n');
  await app.close();
}

void main();
