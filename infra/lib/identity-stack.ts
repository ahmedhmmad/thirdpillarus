import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CfnOutput, Duration, RemovalPolicy, SecretValue, Stack, StackProps } from 'aws-cdk-lib';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as ses from 'aws-cdk-lib/aws-ses';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import { Construct } from 'constructs';
import { FIELD_APP_ID, SSM_PREFIX, resolveEmailFrom, type BmsConfig } from './config';
import { addOptionalWaf } from './waf';

export interface IdentityStackProps extends StackProps {
  config: BmsConfig;
  /** CloudFront domain name (used when no custom appDomain is configured). */
  cloudFrontDomain: string;
  /** The API host role (compute stack): gets AdminCreateUser/AdminGetUser/AdminDeleteUser/AdminSetUserMFAPreference/AdminResetUserPassword/AdminUserGlobalSignOut on this pool only. */
  hostRole: iam.IRole;
}

export class IdentityStack extends Stack {
  readonly userPool: cognito.UserPool;
  readonly client: cognito.UserPoolClient;
  /** The Flutter field app's client (Authorization Code + PKCE through the system browser, custom-scheme redirect). */
  readonly fieldClient: cognito.UserPoolClient;

  constructor(scope: Construct, id: string, props: IdentityStackProps) {
    super(scope, id, props);
    const { config } = props;
    const appDomain = config.appDomain ?? props.cloudFrontDomain;
    // Both addresses can sign in while the app moves from one to the other.
    const loginUrls = [appDomain, ...(config.previousAppDomain ? [config.previousAppDomain] : [])].map((d) => `https://${d}/login`);
    const fieldRedirect = `${FIELD_APP_ID[config.envName]}://auth`;

    // Verified sending domain with Easy DKIM: publish the three DKIM CNAMEs from the console/outputs.
    const fromEmail = resolveEmailFrom(config);
    const identity = config.sesDomain
      ? new ses.EmailIdentity(this, 'SesDomain', { identity: ses.Identity.domain(config.sesDomain) })
      : undefined;

    this.userPool = new cognito.UserPool(this, 'Pool', {
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      autoVerify: { email: true },
      // An email change only takes effect once the new address is verified, so a stolen access token cannot move the
      // account to an address the attacker controls.
      keepOriginal: { email: true },
      mfa: cognito.Mfa.OPTIONAL,
      mfaSecondFactor: { otp: true, sms: false },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      passwordPolicy: { minLength: 12, requireDigits: true, requireLowercase: true, requireUppercase: true, requireSymbols: true, tempPasswordValidity: Duration.days(3) },
      // No sesDomain (staging before the domain exists): Cognito's default sender, sandbox-limited volume.
      // sesCognito=false: identity is created (for DKIM verification) but Cognito keeps its default sender.
      email: config.sesDomain && fromEmail && config.sesCognito !== false
        ? cognito.UserPoolEmail.withSES({ fromEmail, fromName: 'Third Pillar', sesVerifiedDomain: config.sesDomain })
        : cognito.UserPoolEmail.withCognito(),
      // The invitation Cognito sends for a new user and for "Resend invite" (MessageAction RESEND): the temporary password
      // is {####}. Neutral, English and Arabic in one message, with the app address.
      userInvitation: {
        emailSubject: 'You have been invited to the BMS | تمت دعوتك إلى نظام إدارة المستفيدين',
        // With the email sign-in alias {username} is Cognito's internal id, not the email, so it is shown only as a reference.
        emailBody: `Hello, you have been invited to the Beneficiary Management System.\nSign in at https://${appDomain} with your email address and the temporary password {####}. You will be asked to choose a new password.\nAccount reference: {username}\n\nمرحباً، تمت دعوتك إلى نظام إدارة المستفيدين.\nسجّل الدخول عبر https://${appDomain} باستخدام عنوان بريدك الإلكتروني وكلمة المرور المؤقتة {####}، وسيُطلب منك اختيار كلمة مرور جديدة.\nمرجع الحساب: {username}`,
      },
      deletionProtection: config.envName === 'prod',
      removalPolicy: RemovalPolicy.RETAIN,
    });
    if (identity) this.userPool.node.addDependency(identity);
    // Optional REGIONAL web ACL on the pool (enableCognitoWaf, default off: creates nothing).
    addOptionalWaf(this, { enabled: config.enableCognitoWaf ?? false, mode: config.wafMode ?? 'count', name: `bms-${config.envName}`, userPool: this.userPool });

    // The API's identity module creates users (invite and direct creation), looks them up, and deletes one again when
    // its database step fails. The policy lives in this stack and only references the role (identity -> compute).
    new iam.Policy(this, 'HostUserAdmin', {
      roles: [props.hostRole],
      statements: [new iam.PolicyStatement({
        actions: ['cognito-idp:AdminCreateUser', 'cognito-idp:AdminGetUser', 'cognito-idp:AdminDeleteUser', 'cognito-idp:AdminSetUserMFAPreference', 'cognito-idp:AdminResetUserPassword', 'cognito-idp:AdminUserGlobalSignOut'],
        resources: [this.userPool.userPoolArn],
      })],
    });

    // Staff and family email: the worker, on the same host, sends from this account's own verified addresses, in this region. Nothing else in SES.
    new iam.Policy(this, 'HostSendEmail', {
      roles: [props.hostRole],
      statements: [new iam.PolicyStatement({ actions: ['ses:SendEmail'], resources: [`arn:${this.partition}:ses:${this.region}:${this.account}:identity/*`] })],
    });

    const providers: cognito.UserPoolClientIdentityProvider[] = [cognito.UserPoolClientIdentityProvider.COGNITO];
    const idpDeps: Construct[] = [];
    if (config.googleClientId) {
      const google = new cognito.UserPoolIdentityProviderGoogle(this, 'Google', {
        userPool: this.userPool,
        clientId: config.googleClientId,
        // Secret created out-of-band in Secrets Manager (never in the template or repo).
        clientSecretValue: SecretValue.secretsManager('/bms/idp/google-client-secret'),
        scopes: ['openid', 'email', 'profile'],
        attributeMapping: { email: cognito.ProviderAttribute.GOOGLE_EMAIL },
      });
      providers.push(cognito.UserPoolClientIdentityProvider.GOOGLE);
      idpDeps.push(google);
    }
    if (config.microsoftClientId) {
      if (!config.microsoftTenantId) throw new Error('microsoftTenantId is required with microsoftClientId');
      const ms = new cognito.UserPoolIdentityProviderOidc(this, 'Microsoft', {
        userPool: this.userPool,
        name: 'Microsoft',
        clientId: config.microsoftClientId,
        // unsafeUnwrap yields a CloudFormation dynamic reference ({{resolve:secretsmanager:...}}), not the secret itself;
        // the value never appears in the template (the OIDC provider L2 only accepts a string).
        clientSecret: SecretValue.secretsManager('/bms/idp/microsoft-client-secret').unsafeUnwrap(),
        issuerUrl: `https://login.microsoftonline.com/${config.microsoftTenantId}/v2.0`,
        scopes: ['openid', 'email', 'profile'],
        attributeMapping: { email: cognito.ProviderAttribute.other('email') },
      });
      providers.push(cognito.UserPoolClientIdentityProvider.custom('Microsoft'));
      idpDeps.push(ms);
    }

    this.client = this.userPool.addClient('WebClient', {
      generateSecret: false, // public client: Authorization Code + PKCE
      supportedIdentityProviders: providers,
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE, cognito.OAuthScope.COGNITO_ADMIN],
        callbackUrls: loginUrls,
        logoutUrls: loginUrls,
      },
      preventUserExistenceErrors: true,
      accessTokenValidity: Duration.minutes(60),
      idTokenValidity: Duration.minutes(60),
      refreshTokenValidity: Duration.days(30),
    });
    for (const d of idpDeps) this.client.node.addDependency(d);

    // Field app: public client, no secret, same identity providers. The redirect is the app's custom scheme (never a web URL).
    this.fieldClient = this.userPool.addClient('FieldClient', {
      generateSecret: false,
      supportedIdentityProviders: providers,
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
        callbackUrls: [fieldRedirect],
        logoutUrls: [fieldRedirect],
      },
      preventUserExistenceErrors: true,
      accessTokenValidity: Duration.minutes(60),
      idTokenValidity: Duration.minutes(60),
      refreshTokenValidity: Duration.days(30),
    });
    for (const d of idpDeps) this.fieldClient.node.addDependency(d);

    // Minimum field app version the API accepts. Rendered into the API env by infra/scripts/render-env.sh; the operator may
    // raise it in SSM (CloudFormation only rewrites it when this template value changes). The signing key
    // (/bms/field-signing-key, SecureString) is created by the operator with scripts/field-signing-key.ts, never by CDK.
    // The field app client's id, rendered into the API env (COGNITO_FIELD_CLIENT_ID) so the API accepts the app's ID tokens, whose audience differs from the web client's.
    new ssm.StringParameter(this, 'FieldClientIdParam', { parameterName: `${SSM_PREFIX}/cognito/field-client-id`, stringValue: this.fieldClient.userPoolClientId });
    new ssm.StringParameter(this, 'FieldAppMinVersionParam', { parameterName: `${SSM_PREFIX}/field-app-min-version`, stringValue: '0.0.0' });

    const prefix = config.cognitoDomainPrefix ?? `bms-${config.envName}-${this.account}`;
    // Same construct id and prefix as before, so the domain is updated in place (not replaced) to managed login v2.
    // Managed login needs the Essentials or Plus feature plan; staging's pool is on Essentials.
    const domain = this.userPool.addDomain('HostedUi', {
      cognitoDomain: { domainPrefix: prefix },
      managedLoginVersion: cognito.ManagedLoginVersion.NEWER_MANAGED_LOGIN,
    });

    // Brand the sign-in page: colours from assets/managed-login/settings.json, logo from logo.webp (read at synth time).
    // Fonts cannot be set in managed login (accepted).
    const assetsDir = join(__dirname, '..', 'assets', 'managed-login');
    const brandingSettings = JSON.parse(readFileSync(join(assetsDir, 'settings.json'), 'utf8'));
    const brandingLogo = readFileSync(join(assetsDir, 'logo.webp')).toString('base64');
    // Branding is per app client: a client without it gets "Login pages unavailable". The web client keeps the
    // original construct id (no replacement on deploy); the field app's client gets its own, with the same look.
    for (const [id, client] of [['LoginBranding', this.client], ['FieldLoginBranding', this.fieldClient]] as const) {
      const branding = new cognito.CfnManagedLoginBranding(this, id, {
        userPoolId: this.userPool.userPoolId,
        clientId: client.userPoolClientId,
        useCognitoProvidedValues: false,
        settings: brandingSettings,
        assets: [{ category: 'FORM_LOGO', colorMode: 'LIGHT', extension: 'WEBP', bytes: brandingLogo }],
      });
      branding.node.addDependency(domain);
      branding.node.addDependency(client);
    }

    // Optional custom sign-in address (auth.<domain>), added next to the prefix domain, which stays: a pool may have
    // one of each, so the old address keeps working until the web build moves to the new one. Branding is per app
    // client, so it applies on both addresses. DNS: a CNAME from authDomain to AuthDomainCloudFrontTarget (DNS only).
    let signInHost = domain.baseUrl().replace('https://', '');
    if (config.authDomain && config.authCertificateArn) {
      const custom = this.userPool.addDomain('AuthDomain', {
        customDomain: {
          domainName: config.authDomain,
          certificate: acm.Certificate.fromCertificateArn(this, 'AuthCert', config.authCertificateArn),
        },
        managedLoginVersion: cognito.ManagedLoginVersion.NEWER_MANAGED_LOGIN,
      });
      // Cognito allows one domain change on a pool at a time; create the custom one after the prefix domain.
      custom.node.addDependency(domain);
      new CfnOutput(this, 'AuthDomainCloudFrontTarget', {
        value: (custom.node.defaultChild as cognito.CfnUserPoolDomain).attrCloudFrontDistribution,
      });
      signInHost = config.authDomain;
    }

    // Values for the web build (apps/web reads VITE_COGNITO_DOMAIN and VITE_COGNITO_CLIENT_ID).
    // Logical ids drop the underscores: VITECOGNITOUSERPOOLID etc.
    new CfnOutput(this, 'VITE_COGNITO_USER_POOL_ID', { value: this.userPool.userPoolId });
    new CfnOutput(this, 'VITE_COGNITO_CLIENT_ID', { value: this.client.userPoolClientId });
    new CfnOutput(this, 'VITE_COGNITO_DOMAIN', { value: signInHost });
    new CfnOutput(this, 'VITE_COGNITO_REGION', { value: this.region });
    // Field app build (flutter build apk --dart-define=COGNITO_CLIENT_ID=...).
    new CfnOutput(this, 'FieldClientId', { value: this.fieldClient.userPoolClientId });
  }
}
