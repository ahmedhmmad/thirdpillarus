export type EnvName = 'prod' | 'staging';
export type OriginProtocol = 'http' | 'https';

export interface BmsConfig {
  envName: EnvName;
  account: string;
  /** Primary region. */
  region?: string;
  /**
   * How CloudFront reaches the EC2 origin. 'https' (default): TLS to `originDomain` on 443.
   * 'http': plain HTTP on 80 to the instance's public AWS DNS name. STAGING ONLY, before a real domain exists;
   * buildApp throws for prod. Switching is a context change only (docs/runbooks/switch-to-domain.md).
   */
  originProtocol?: OriginProtocol;
  /**
   * DNS name of the EC2 origin (A record to the instance Elastic IP). Required in https mode.
   * In http mode it may be omitted: the Elastic IP's public DNS name (ec2-a-b-c-d.compute-1.amazonaws.com) is used.
   */
  originDomain?: string;
  /** Public app domain (a CNAME to the distribution); defaults to the CloudFront domain when omitted. */
  appDomain?: string;
  /**
   * ACM certificate for appDomain, in us-east-1 (CloudFront reads certificates only there). Required with appDomain:
   * the certificate is requested and DNS-validated out of band, because the domain's DNS is not in Route 53.
   */
  appCertificateArn?: string;
  alertEmail: string;
  /**
   * SES sending domain (Cognito email). Required for prod. Staging may omit it before the domain exists: Cognito then
   * sends with its own default sender (no SES identity is created; Cognito would reject an unverified one).
   */
  sesDomain?: string;
  /**
   * Whether Cognito sends through the SES domain (default true when sesDomain is set). Set false to create the SES
   * identity only, publish its DKIM records and wait for "Verified" before wiring Cognito to it: Cognito rejects an
   * unverified source, so enabling both in one deploy fails. Prod must not set false.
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

export const PRIMARY_REGION = 'us-east-1';
export const DR_REGION = 'us-west-2';
export const SSM_PREFIX = '/bms';
export const ORIGIN_SECRET_PARAM = `${SSM_PREFIX}/origin-secret`;
export const MONTHLY_BUDGET_USD = 83;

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
  if (config.envName === 'prod' && config.sesCognito === false) throw new Error('sesCognito=false is not allowed for prod');
  if (config.appDomain && !config.appCertificateArn) throw new Error('appCertificateArn is required with appDomain');
  if (config.appCertificateArn && !config.appDomain) throw new Error('appCertificateArn requires appDomain');
  if (config.appCertificateArn && !config.appCertificateArn.startsWith('arn:aws:acm:us-east-1:')) {
    throw new Error('appCertificateArn must be an ACM certificate in us-east-1 (CloudFront)');
  }
  if (config.authDomain && !config.authCertificateArn) throw new Error('authCertificateArn is required with authDomain');
  if (config.authCertificateArn && !config.authDomain) throw new Error('authCertificateArn requires authDomain');
  if (config.authCertificateArn && !config.authCertificateArn.startsWith('arn:aws:acm:us-east-1:')) {
    throw new Error('authCertificateArn must be an ACM certificate in us-east-1 (Cognito custom domains read certificates only there)');
  }
  if (p === 'https' && !config.originDomain) {
    throw new Error('originDomain is required when originProtocol=https');
  }
  return p;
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
