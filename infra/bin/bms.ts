import { App } from 'aws-cdk-lib';
import { buildApp } from '../lib/app';
import type { EnvName, OriginProtocol } from '../lib/config';

const app = new App();
const ctx = (k: string): string | undefined => {
  const v = app.node.tryGetContext(k);
  return v === undefined || v === '' ? undefined : String(v);
};

// Context keys (cdk synth -c key=value). Synth works with the dummy defaults and makes no AWS calls.
buildApp(
  {
    envName: (ctx('env') ?? 'staging') as EnvName,
    account: ctx('account') ?? '000000000000',
    // originProtocol=http is staging-only (synth throws for prod). In http mode originDomain may be omitted.
    originProtocol: (ctx('originProtocol') ?? 'https') as OriginProtocol,
    originDomain: ctx('originDomain') ?? (ctx('originProtocol') === 'http' ? undefined : 'origin.example.org'),
    appDomain: ctx('appDomain'),
    alertEmail: ctx('alertEmail') ?? 'alerts@example.org',
    // Staging in http mode may omit sesDomain (Cognito default sender) until the domain exists.
    sesDomain: ctx('sesDomain') ?? (ctx('originProtocol') === 'http' ? undefined : 'example.org'),
    emailFrom: ctx('emailFrom'),
    cognitoDomainPrefix: ctx('cognitoDomainPrefix'),
    googleClientId: ctx('googleClientId'),
    microsoftClientId: ctx('microsoftClientId'),
    microsoftTenantId: ctx('microsoftTenantId'),
    crossAccountCopyVaultArn: ctx('crossAccountCopyVaultArn'),
    githubRepo: ctx('githubRepo'),
    githubOidcProviderArn: ctx('githubOidcProviderArn'),
    enableGuardDuty: ctx('enableGuardDuty') === 'true',
    enableMalwareProtection: ctx('enableMalwareProtection') === 'true',
  },
  app,
);
