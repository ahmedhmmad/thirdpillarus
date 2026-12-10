import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { authOptionsFromEnv } from './modules/auth/auth.config';
import { SsmSecretSource } from './platform/origin.guard';

async function bootstrap(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const app = await NestFactory.create(
    AppModule.register({ db: { url, role: process.env.DB_ROLE ?? 'app_api', max: 8 }, secrets: new SsmSecretSource(), auth: authOptionsFromEnv() }),
  );
  await app.listen(Number(process.env.PORT ?? 3000));
}

void bootstrap();
