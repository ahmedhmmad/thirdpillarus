import { Stack, StackProps } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { Construct } from 'constructs';
import { PRIMARY_REGION, resolveOriginProtocol, type BmsConfig } from './config';

export interface NetworkStackProps extends StackProps {
  config: BmsConfig;
}

/** Managed prefix list com.amazonaws.global.cloudfront.origin-facing in us-east-1. */
export const CLOUDFRONT_ORIGIN_FACING_PREFIX_LIST = 'pl-3b927c52';

export class NetworkStack extends Stack {
  readonly vpc: ec2.Vpc;
  readonly hostSg: ec2.SecurityGroup;
  readonly dbSg: ec2.SecurityGroup;

  /** Fixed AZs: the default getter performs an AWS context lookup, which synth must not do. */
  override get availabilityZones(): string[] {
    return [`${PRIMARY_REGION}a`, `${PRIMARY_REGION}b`];
  }

  constructor(scope: Construct, id: string, props: NetworkStackProps) {
    super(scope, id, props);
    // No NAT gateway: the host sits in a public subnet (public IP, SG-locked); RDS is isolated.
    this.vpc = new ec2.Vpc(this, 'Vpc', {
      natGateways: 0,
      availabilityZones: [`${PRIMARY_REGION}a`, `${PRIMARY_REGION}b`],
      gatewayEndpoints: { S3: { service: ec2.GatewayVpcEndpointAwsService.S3 } },
      subnetConfiguration: [
        { name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        { name: 'isolated', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
    });

    this.hostSg = new ec2.SecurityGroup(this, 'HostSg', {
      vpc: this.vpc,
      description: 'BMS API host: origin port from CloudFront only',
      allowAllOutbound: true,
    });
    // Exactly one inbound rule: the origin port of the current mode (80 for http, 443 for https), CloudFront only.
    const port = resolveOriginProtocol(props.config) === 'http' ? 80 : 443;
    this.hostSg.addIngressRule(ec2.Peer.prefixList(CLOUDFRONT_ORIGIN_FACING_PREFIX_LIST), ec2.Port.tcp(port), 'CloudFront origin-facing');

    this.dbSg = new ec2.SecurityGroup(this, 'DbSg', { vpc: this.vpc, description: 'BMS RDS', allowAllOutbound: false });
    this.dbSg.addIngressRule(this.hostSg, ec2.Port.tcp(5432), 'Postgres from API host');
  }
}
