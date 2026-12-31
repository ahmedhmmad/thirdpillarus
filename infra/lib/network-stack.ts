import { Stack, StackProps } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { Construct } from 'constructs';
import { REGIONS, regionOf, resolveOriginProtocol, type BmsConfig } from './config';

export interface NetworkStackProps extends StackProps {
  config: BmsConfig;
}

export class NetworkStack extends Stack {
  readonly vpc: ec2.Vpc;
  readonly hostSg: ec2.SecurityGroup;
  readonly dbSg: ec2.SecurityGroup;

  /** Fixed AZs: the default getter performs an AWS context lookup, which synth must not do. */
  override get availabilityZones(): string[] {
    return [`${this.region}a`, `${this.region}b`];
  }

  constructor(scope: Construct, id: string, props: NetworkStackProps) {
    super(scope, id, props);
    // No NAT gateway: the host sits in a public subnet (public IP, SG-locked); RDS is isolated.
    this.vpc = new ec2.Vpc(this, 'Vpc', {
      natGateways: 0,
      availabilityZones: this.availabilityZones,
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
    this.hostSg.addIngressRule(ec2.Peer.prefixList(REGIONS[regionOf(props.config)].cloudFrontPrefixList), ec2.Port.tcp(port), 'CloudFront origin-facing');

    this.dbSg = new ec2.SecurityGroup(this, 'DbSg', { vpc: this.vpc, description: 'BMS RDS', allowAllOutbound: false });
    this.dbSg.addIngressRule(this.hostSg, ec2.Port.tcp(5432), 'Postgres from API host');
  }
}
