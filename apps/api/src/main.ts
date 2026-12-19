import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { fieldSettingsFromEnv, publicRateKeyFromEnv } from './config';
import { authOptionsFromEnv } from './modules/auth/auth.config';
import { SsmSecretSource } from './platform/origin.guard';

async function bootstrap(): Promise<void> {
  publicRateKeyFromEnv(); // refuses to start without PUBLIC_RATE_KEY (only NODE_ENV=test has a fixed fallback)
  fieldSettingsFromEnv(); // refuses to start without FIELD_SIGNING_KEY (only NODE_ENV=test has a fixed fallback)
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const app = await NestFactory.create(
    AppModule.register({ db: { url, role: process.env.DB_ROLE ?? 'app_api', max: 8 }, secrets: new SsmSecretSource(), auth: authOptionsFromEnv(),
      publicDb: { url: process.env.PUBLIC_DATABASE_URL ?? url, max: 4 } }),
  );
  await app.listen(Number(process.env.PORT ?? 3000));
}

void bootstrap();
