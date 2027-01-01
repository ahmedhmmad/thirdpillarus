import { DUMMY_ACCOUNT, REGIONS, type BmsConfig, type EnvName, type OriginProtocol, type WafMode } from './config';

// Placeholder addresses are filled in only for the dummy account (offline synth).
export { DUMMY_ACCOUNT };
const ENV_NAMES: readonly EnvName[] = ['prod', 'staging'];
const PROTOCOLS: readonly OriginProtocol[] = ['http', 'https'];
const WAF_MODES: readonly WafMode[] = ['count', 'block'];

/**
 * Builds BmsConfig from CDK context (`cdk synth -c key=value`); bin/bms.ts is a thin wrapper around this so tests run
 * the exact CLI path. `ctx` returns undefined for unset or empty keys.
 */
export function configFromContext(ctx: (k: string) => string | undefined): BmsConfig {
  const envName = ctx('env') ?? 'staging';
  if (!(ENV_NAMES as readonly string[]).includes(envName)) {
    throw new Error(`-c env must be one of ${ENV_NAMES.join(', ')} (got ${envName})`);
  }
  const originProtocol = ctx('originProtocol') ?? 'https';
  if (!(PROTOCOLS as readonly string[]).includes(originProtocol)) {
    throw new Error(`-c originProtocol must be http or https (got ${originProtocol})`);
  }
  /** Optional boolean context: exactly 'true' or 'false'; anything else is rejected. */
  const bool = (k: string): boolean | undefined => {
    const v = ctx(k);
    if (v === undefined) return undefined;
    if (v !== 'true' && v !== 'false') throw new Error(`-c ${k} must be true or false (got ${v})`);
    return v === 'true';
  };
  const wafMode = ctx('wafMode') ?? 'count';
  if (!(WAF_MODES as readonly string[]).includes(wafMode)) throw new Error(`-c wafMode must be count or block (got ${wafMode})`);
  const account = ctx('account') ?? DUMMY_ACCOUNT;
  // Placeholders only for offline synth against the dummy account, never for a real account (prod or staging):
  // a real deploy must state its domains, and the prod guards in config.ts then apply as written.
  const dummy = account === DUMMY_ACCOUNT;
  const https = originProtocol === 'https';
  // Never guessed: a forgotten region would build a second environment on another continent.
  const region = ctx('region');
  if (!region && !dummy) throw new Error(`-c region is required: ${Object.keys(REGIONS).join(' or ')}`);
  return {
    envName: envName as EnvName,
    account,
    region,
    originProtocol: originProtocol as OriginProtocol,
    originDomain: ctx('originDomain') ?? (dummy && https ? 'origin.example.org' : undefined),
    appDomain: ctx('appDomain'),
    appCertificateArn: ctx('appCertificateArn'),
    previousAppDomain: ctx('previousAppDomain'),
    hostAmiId: ctx('hostAmiId'),
    // No placeholder for a real prod account: config.ts then refuses, instead of sending prod's alarms to nobody.
    alertEmail: ctx('alertEmail') ?? (envName === 'prod' && !dummy ? '' : 'alerts@example.org'),
    sesDomain: ctx('sesDomain') ?? (dummy && https ? 'example.org' : undefined),
    sesCognito: bool('sesCognito'),
    accountBudget: bool('accountBudget'),
    backupAccountId: ctx('backupAccountId'),
    organizationId: ctx('organizationId'),
    emailFrom: ctx('emailFrom'),
    cognitoDomainPrefix: ctx('cognitoDomainPrefix'),
    authDomain: ctx('authDomain'),
    authCertificateArn: ctx('authCertificateArn'),
    googleClientId: ctx('googleClientId'),
    microsoftClientId: ctx('microsoftClientId'),
    microsoftTenantId: ctx('microsoftTenantId'),
    crossAccountCopyVaultArn: ctx('crossAccountCopyVaultArn'),
    githubRepo: ctx('githubRepo'),
    githubOidcProviderArn: ctx('githubOidcProviderArn'),
    enableGuardDuty: bool('enableGuardDuty') ?? false,
    enableMalwareProtection: bool('enableMalwareProtection') ?? false,
    extraAlarms: bool('extraAlarms') ?? false,
    enableWaf: bool('enableWaf') ?? false,
    enableCognitoWaf: bool('enableCognitoWaf') ?? false,
    wafMode: wafMode as WafMode,
  };
}
