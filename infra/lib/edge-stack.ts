import { CustomResource, Duration, RemovalPolicy, Stack, StackProps } from 'aws-cdk-lib';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as cr from 'aws-cdk-lib/custom-resources';
import * as s3 from 'aws-cdk-lib/aws-s3';
import { Construct } from 'constructs';
import * as path from 'node:path';
import { ec2PublicDnsName, type ComputeStack } from './compute-stack';
import { ORIGIN_SECRET_PARAM, resolveOriginProtocol, type BmsConfig } from './config';
import type { DataStack } from './data-stack';

export interface EdgeStackProps extends StackProps {
  config: BmsConfig;
  data: DataStack;
  /** Supplies the Elastic IP whose public DNS name is, the http-mode origin when no originDomain is configured. */
  compute: ComputeStack;
}

// Viewer-request function for the S3 behavior only: extensionless paths are client-side routes.
// (A distribution-level 403/404 error response would also rewrite API errors, so it is not used.)
const SPA_FUNCTION = `function handler(event) {
  var r = event.request;
  var last = r.uri.split('/').pop();
  if (last.indexOf('.') === -1) r.uri = '/index.html';
  return r;
}`;

export class EdgeStack extends Stack {
  readonly webBucket: s3.Bucket;
  readonly distribution: cloudfront.Distribution;

  constructor(scope: Construct, id: string, props: EdgeStackProps) {
    super(scope, id, props);
    const { config, data } = props;

    // Lives here (not in the data stack) so the OAC bucket policy does not create a cross-stack cycle.
    this.webBucket = new s3.Bucket(this, 'WebBucket', {
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: data.dataKey,
      bucketKeyEnabled: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      // Staging: deleted with the stack (and its data key); prod keeps it.
      removalPolicy: config.envName === 'staging' ? RemovalPolicy.DESTROY : RemovalPolicy.RETAIN,
      autoDeleteObjects: config.envName === 'staging',
    });

    const s3Origin = origins.S3BucketOrigin.withOriginAccessControl(this.webBucket);
    const protocol = resolveOriginProtocol(config);
    // https: the configured origin domain (required). http (staging only): originDomain if given, else the EIP's DNS name.
    const originDomain = config.originDomain ?? ec2PublicDnsName(props.compute.publicIp);
    const apiOrigin = new origins.HttpOrigin(originDomain, {
      ...(protocol === 'https'
        ? { protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY, originSslProtocols: [cloudfront.OriginSslPolicy.TLS_V1_2], httpsPort: 443 }
        : { protocolPolicy: cloudfront.OriginProtocolPolicy.HTTP_ONLY, httpPort: 80 }),
      // x-origin-secret is deliberately NOT declared here: CloudFormation re-applies the whole distribution config
      // on every update, which would reset a rotated value. The OriginSecretSync custom resource below owns it.
      readTimeout: Duration.seconds(60),
    });

    // The field app sends Authorization (its bearer token), X-Device-Id and X-App-Version. CloudFront does not accept Authorization
    // in an origin request policy's own allow list; it forwards it only with the viewer-headers policy (here with caching disabled).
    // The managed AllViewerExceptHostHeader policy forwards every viewer header, all cookies and query strings, and not Host
    // (the origin keeps its own host, as before), so x-csrf-token, Idempotency-Key, x-country-id, Content-Type, Authorization,
    // X-Device-Id and X-App-Version all reach the API.
    const apiRequestPolicy = cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER;
    const apiBehavior: cloudfront.BehaviorOptions = {
      origin: apiOrigin,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      originRequestPolicy: apiRequestPolicy,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      compress: true,
    };

    const immutable = new cloudfront.ResponseHeadersPolicy(this, 'ImmutableAssets', {
      customHeadersBehavior: { customHeaders: [{ header: 'Cache-Control', value: 'public, max-age=31536000, immutable', override: true }] },
    });
    const noCache = new cloudfront.ResponseHeadersPolicy(this, 'NoCacheHtml', {
      customHeadersBehavior: { customHeaders: [{ header: 'Cache-Control', value: 'no-cache', override: true }] },
    });
    const spaFn = new cloudfront.Function(this, 'SpaRewrite', {
      code: cloudfront.FunctionCode.fromInline(SPA_FUNCTION),
      runtime: cloudfront.FunctionRuntime.JS_2_0,
    });
    const staticBase = {
      origin: s3Origin,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
      compress: true,
    };

    this.distribution = new cloudfront.Distribution(this, 'Cdn', {
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      defaultRootObject: 'index.html',
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      // Custom app address (config guards require both together). The CloudFront domain keeps working as well.
      ...(config.appDomain && config.appCertificateArn
        ? { domainNames: [config.appDomain], certificate: acm.Certificate.fromCertificateArn(this, 'AppCert', config.appCertificateArn) }
        : {}),
      // HTML shell and SPA routes: never cached, so a deploy is visible immediately.
      defaultBehavior: {
        ...staticBase,
        cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
        responseHeadersPolicy: noCache,
        functionAssociations: [{ function: spaFn, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
      },
      additionalBehaviors: {
        '/api/*': apiBehavior,
        '/hooks/*': apiBehavior,
        // Vite emits content-hashed files under /assets/.
        '/assets/*': { ...staticBase, cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED, responseHeadersPolicy: immutable },
      },
    });

    // --- origin-secret rotation ---
    const fn = new lambda.Function(this, 'RotateOriginSecret', {
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '..', 'lambda', 'rotate-origin-secret')),
      timeout: Duration.seconds(60),
      environment: { ORIGIN_SECRET_PARAM, DISTRIBUTION_ID: this.distribution.distributionId, ORIGIN_DOMAIN: originDomain },
    });
    fn.addToRolePolicy(new iam.PolicyStatement({
      actions: ['ssm:GetParameter', 'ssm:PutParameter'],
      resources: [`arn:${this.partition}:ssm:${this.region}:${this.account}:parameter${ORIGIN_SECRET_PARAM}`],
    }));
    fn.addToRolePolicy(new iam.PolicyStatement({
      actions: ['cloudfront:GetDistributionConfig', 'cloudfront:UpdateDistribution'],
      resources: [`arn:${this.partition}:cloudfront::${this.account}:distribution/${this.distribution.distributionId}`],
    }));
    new events.Rule(this, 'RotateSchedule', {
      schedule: events.Schedule.rate(Duration.days(30)),
      targets: [new targets.LambdaFunction(fn)],
    });
    // Runs on every edge deploy (the token changes each synth): sets the header from the CURRENT SSM value,
    // creating the first real value if only the placeholder/nothing exists.
    const provider = new cr.Provider(this, 'OriginSecretSyncProvider', { onEventHandler: fn });
    const sync = new CustomResource(this, 'OriginSecretSync', {
      serviceToken: provider.serviceToken,
      properties: { Token: this.node.tryGetContext('deployToken') ?? String(Date.now()) },
    });
    sync.node.addDependency(this.distribution);
  }
}
