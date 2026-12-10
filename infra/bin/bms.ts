import { App } from 'aws-cdk-lib';
import { buildApp } from '../lib/app';
import { configFromContext } from '../lib/cli-config';

const app = new App();
const ctx = (k: string): string | undefined => {
  const v = app.node.tryGetContext(k);
  return v === undefined || v === '' ? undefined : String(v);
};

// Context keys (cdk synth -c key=value): see lib/cli-config.ts. Offline synth uses the dummy account and makes no AWS calls.
buildApp(configFromContext(ctx), app);
