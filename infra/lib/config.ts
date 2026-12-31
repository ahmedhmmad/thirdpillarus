export type EnvName = 'prod' | 'staging';
export type OriginProtocol = 'http' | 'https';

export interface BmsConfig {
  envName: EnvName;
  account: string;
  /** Where the environment lives: a key of REGIONS. */
  region?: string;
  /**
   * How CloudFront reaches the EC2 origin. 'https' (default): TLS to `originDomain` on 443.
   * 'http': plain HTTP on 80 to the instance's public AWS DNS name. STAGING ONLY, before a real domain exists;
   * buildApp throws for prod. Switching is a context change only (docs/runbooks/switch-to-domain.md).
   */
  originProtocol?: OriginProtocol;
  /**
   * DNS name of the EC2 origin (A record to the instance Elastic IP). Required in https mode.
   * In http mode it may be omitted: the Elastic IP's public DNS name (ec2-a-b-c-d.<region's suffix>) is used.
   */
  originDomain?: string;
  /** Public app domain (a CNAME to the distribution); defaults to the CloudFront domain when omitted. */
  appDomain?: string;
  /**
   * ACM certificate for appDomain, in us-east-1 (CloudFront reads certificates only there). Required with appDomain:
   * the certificate is requested and DNS-validated out of band, because the domain's DNS is not in Route 53.
   */
  appCertificateArn?: string;
  /**
   * Second app address during a move to a new appDomain: CloudFront, Cognito sign-in and uploads accept both names, so nobody is
   * cut off. The certificate must cover both. Remove it when the move is over (docs/runbooks/production-launch.md, part 2):
   * CloudFront allows a name on one distribution only, in any account.
   */
  previousAppDomain?: string;
  /**
   * AMI of the API host (ami-...). Required for prod: without it the newest Amazon Linux image is looked up and remembered only in
   * the local cdk.context.json, so a deploy from another checkout could replace the host. Staging keeps its committed entry.
   */
  hostAmiId?: string;
  alertEmail: string;
  /**
   * SES sending domain (Cognito email). Required for prod. Staging may omit it before the domain exists: Cognito then
   * sends with its own default sender (no SES identity is created; Cognito would reject an unverified one).
   */
  sesDomain?: string;
  /**
   * Whether Cognito sends through the SES domain (default true when sesDomain is set). Set false to create the SES
   * identity only, publish its DKIM records and wait for "Verified" before wiring Cognito to it: Cognito rejects an
   * unverified source, so enabling both in one deploy fails. Prod needs this too on its first deploy; prod-preflight.sh
   * fails until Cognito sends through SES.
   */
  sesCognito?: boolean;
  /** Sender address for Cognito mail; defaults to no-reply@<sesDomain>. Must belong to the verified sesDomain. */
  emailFrom?: string;
  cognitoDomainPrefix?: string;
  /**
   * Optional custom sign-in address (e.g. auth.thirdpillar.us), added next to the prefix domain, which stays. Cognito
   * requires its parent domain to have an A record. Needs authCertificateArn, in us-east-1, DNS-validated out of band.
   */
  authDomain?: string;
  authCertificateArn?: string;
  googleClientId?: string;
  microsoftClientId?: string;
  microsoftTenantId?: string;
  /**
   * Optional cross-account copy target (vault ARN in the bms-backup account). Prod only; stays unset until the
   * Organization and the backup account exist (docs/runbooks/backup-account.md).
   */
  crossAccountCopyVaultArn?: string;
  /**
   * Create the account-wide monthly budget in this env. One budget per account: default true for prod, false for
   * staging. Set true on staging while prod is not deployed in the account.
   */
  accountBudget?: boolean;
  /** AWS Organizations id (o-xxxx), once the Organization exists: scopes cross-account policies with aws:PrincipalOrgID. */
  organizationId?: string;
  /** bms-backup member account id: when set, the BackupVaultAccountStack is synthesized for it (deploy separately). */
  backupAccountId?: string;
  /** GitHub `owner/repo` allowed to assume the deploy role (via environment `<env>`). */
  githubRepo?: string;
  /** Two more alarms (CloudFront 5xx rate, free database storage). Off by default: about 0.10 USD a month each. */
  extraAlarms?: boolean;
  /** Existing GitHub OIDC provider ARN (one per account); created when omitted. */
  githubOidcProviderArn?: string;
  enableGuardDuty?: boolean;
  /** Enable once the files bucket receives uploads (Phase 2). */
  enableMalwareProtection?: boolean;
  /**
   * Optional AWS WAF on the app CloudFront distribution (default false: no WAFv2 resource exists while off).
   * Activation is a deliberate, costed step: docs/runbooks/waf.md.
   */
  enableWaf?: boolean;
  /** Optional REGIONAL WAF on the Cognito user pool (default false; same runbook). */
  enableCognitoWaf?: boolean;
  /** 'count' (default) records matches without blocking; 'block' enforces. Run 'count' first. */
  wafMode?: WafMode;
}

export type WafMode = 'count' | 'block';

/**
 * Where an environment can live, with what AWS names differently per region:
 * - drRegion: the second backup copy, on the same continent (data of an EU environment stays in the EU);
 * - cloudFrontPrefixList: the managed list com.amazonaws.global.cloudfront.origin-facing;
 * - ec2DnsSuffix: the public DNS names of EC2 addresses.
 */
export const REGIONS = {
  'eu-central-1': { drRegion: 'eu-west-1', cloudFrontPrefixList: 'pl-a3a144ca', ec2DnsSuffix: 'eu-central-1.compute.amazonaws.com' },
  'us-east-1': { drRegion: 'us-west-2', cloudFrontPrefixList: 'pl-3b927c52', ec2DnsSuffix: 'compute-1.amazonaws.com' },
} as const;
export type Region = keyof typeof REGIONS;
/** CloudFront's certificates, web ACL and metrics exist only here, wherever the environment lives. */
export const CLOUDFRONT_REGION = 'us-east-1';

/** The environment's region. A real account must state it (cli-config.ts); offline synth falls back to us-east-1. */
export function regionOf(config: Pick<BmsConfig, 'region'>): Region {
  const r = config.region ?? 'us-east-1';
  if (!(r in REGIONS)) throw new Error(`region must be one of ${Object.keys(REGIONS).join(', ')} (got ${r})`);
  return r as Region;
}
export const SSM_PREFIX = '/bms';
export const ORIGIN_SECRET_PARAM = `${SSM_PREFIX}/origin-secret`;
export const MONTHLY_BUDGET_USD = 83;
/** Dummy account for offline synth (lib/cli-config.ts). */
export const DUMMY_ACCOUNT = '000000000000';
/**
 * Android package of the field app per environment, also its sign-in redirect scheme (`<id>://auth`). They differ so both apps fit on
 * one phone. Keep equal to apps/field/android/app/build.gradle.kts (debug and release builds).
 */
export const FIELD_APP_ID: Record<EnvName, string> = { staging: 'us.thirdpillar.field.test', prod: 'us.thirdpillar.field' };

/** Effective origin protocol (default https). Throws for any combination production must never deploy with. */
export function resolveOriginProtocol(config: BmsConfig): OriginProtocol {
  const p = config.originProtocol ?? 'https';
  if (p !== 'http' && p !== 'https') throw new Error(`originProtocol must be 'http' or 'https' (got ${String(p)})`);
  if (config.envName === 'prod' && p !== 'https') {
    throw new Error('Production must use originProtocol=https: the HTTP origin mode is a staging-only exception');
  }
  if (config.envName === 'prod' && !config.sesDomain) throw new Error('sesDomain is required for prod');
  if (config.envName === 'staging' && config.crossAccountCopyVaultArn) {
    throw new Error('crossAccountCopyVaultArn is prod-only: staging does not copy cross-account');
  }
  if (config.appDomain && !config.appCertificateArn) throw new Error('appCertificateArn is required with appDomain');
  if (config.appCertificateArn && !config.appDomain) throw new Error('appCertificateArn requires appDomain');
  if (config.appCertificateArn && !config.appCertificateArn.startsWith('arn:aws:acm:us-east-1:')) {
    throw new Error('appCertificateArn must be an ACM certificate in us-east-1 (CloudFront)');
  }
  if (config.previousAppDomain && !config.appDomain) throw new Error('previousAppDomain requires appDomain');
  if (config.hostAmiId && !/^ami-[0-9a-f]{8,17}$/.test(config.hostAmiId)) throw new Error('hostAmiId must look like ami-0123456789abcdef0');
  if (config.authDomain && !config.authCertificateArn) throw new Error('authCertificateArn is required with authDomain');
  if (config.authCertificateArn && !config.authDomain) throw new Error('authCertificateArn requires authDomain');
  if (config.authCertificateArn && !config.authCertificateArn.startsWith('arn:aws:acm:us-east-1:')) {
    throw new Error('authCertificateArn must be an ACM certificate in us-east-1 (Cognito custom domains read certificates only there)');
  }
  if (p === 'https' && !config.originDomain) {
    throw new Error('originDomain is required when originProtocol=https');
  }
  requireRealProdSettings(config);
  return p;
}

/**
 * A real prod account must state every setting whose default is wrong for prod: alarms to a placeholder address, a deploy role that
 * trusts a placeholder repository, the CloudFront address as the app address, and an unpinned host image.
 */
function requireRealProdSettings(config: BmsConfig): void {
  if (config.envName !== 'prod' || config.account === DUMMY_ACCOUNT) return;
  const missing = [
    ...(config.appDomain ? [] : ['appDomain (and appCertificateArn)']),
    ...(config.alertEmail ? [] : ['alertEmail']),
    ...(config.githubRepo ? [] : ['githubRepo']),
    ...(config.hostAmiId ? [] : ['hostAmiId']),
  ];
  if (missing.length > 0) {
    throw new Error(`Production needs these settings before anything is deployed: ${missing.join(', ')}. The operator adds them to the prod settings file (infra/prod.env.example, docs/runbooks/production-launch.md)`);
  }
}

/** Cognito sender on the SES domain, or undefined when no sesDomain is configured (Cognito default sender). */
export function resolveEmailFrom(config: BmsConfig): string | undefined {
  if (!config.sesDomain) {
    if (config.emailFrom) throw new Error('emailFrom requires sesDomain');
    return undefined;
  }
  const from = config.emailFrom ?? `no-reply@${config.sesDomain}`;
  if (!from.toLowerCase().endsWith(`@${config.sesDomain.toLowerCase()}`)) {
    throw new Error(`emailFrom (${from}) must be an address on sesDomain (${config.sesDomain})`);
  }
  return from;
}
