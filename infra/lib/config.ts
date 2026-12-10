export type EnvName = 'prod' | 'staging';

export interface BmsConfig {
  envName: EnvName;
  account: string;
  /** Primary region. */
  region?: string;
  /** DNS name of the EC2 origin (A record to the instance Elastic IP). CloudFront connects to it over HTTPS. */
  originDomain: string;
  /** Public app domain; defaults to the CloudFront domain when omitted. */
  appDomain?: string;
  alertEmail: string;
  /** SES sending domain (Cognito email). */
  sesDomain: string;
  cognitoDomainPrefix?: string;
  googleClientId?: string;
  microsoftClientId?: string;
  microsoftTenantId?: string;
  /** Optional cross-account copy target (vault ARN in another account). */
  crossAccountCopyVaultArn?: string;
  /** GitHub `owner/repo` allowed to assume the deploy role (via environment `<env>`). */
  githubRepo?: string;
  /** Existing GitHub OIDC provider ARN (one per account); created when omitted. */
  githubOidcProviderArn?: string;
  enableGuardDuty?: boolean;
  /** Enable once the files bucket receives uploads (Phase 2). */
  enableMalwareProtection?: boolean;
}

export const PRIMARY_REGION = 'us-east-1';
export const DR_REGION = 'us-west-2';
export const SSM_PREFIX = '/bms';
export const ORIGIN_SECRET_PARAM = `${SSM_PREFIX}/origin-secret`;
export const MONTHLY_BUDGET_USD = 83;
