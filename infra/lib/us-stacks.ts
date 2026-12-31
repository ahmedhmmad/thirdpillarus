import { Stack, StackProps } from 'aws-cdk-lib';
import * as cw from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subs from 'aws-cdk-lib/aws-sns-subscriptions';
import { Construct } from 'constructs';
import type { BmsConfig } from './config';
import { alertEmails, edge5xxAlarm } from './monitoring-stack';
import { addOptionalWaf } from './waf';

/**
 * Two optional stacks for an environment outside us-east-1. AWS accepts CloudFront's web ACL and an alarm on CloudFront's metrics only in
 * us-east-1. Neither holds personal data. Each exists only when its setting (enableWaf, extraAlarms) is on.
 */
export class EdgeWafStack extends Stack {
  readonly webAclArn: string;
  constructor(scope: Construct, id: string, props: StackProps & { config: BmsConfig }) {
    super(scope, id, props);
    const { config } = props;
    this.webAclArn = addOptionalWaf(this, { enabled: true, mode: config.wafMode ?? 'count', name: `bms-${config.envName}`, detached: true })!.attrArn;
  }
}

export class EdgeAlarmStack extends Stack {
  constructor(scope: Construct, id: string, props: StackProps & { config: BmsConfig; distributionId: string }) {
    super(scope, id, props);
    const topic = new sns.Topic(this, 'Alerts', { displayName: 'BMS alerts' });
    for (const email of alertEmails(props.config.alertEmail)) topic.addSubscription(new subs.EmailSubscription(email));
    new cw.Alarm(this, 'Edge5xxAlarm', { treatMissingData: cw.TreatMissingData.NOT_BREACHING, ...edge5xxAlarm(props.distributionId) })
      .addAlarmAction(new cwActions.SnsAction(topic));
  }
}
