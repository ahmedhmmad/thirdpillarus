import { Duration, RemovalPolicy, Stack, StackProps } from 'aws-cdk-lib';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import * as cloudtrail from 'aws-cdk-lib/aws-cloudtrail';
import * as cw from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as guardduty from 'aws-cdk-lib/aws-guardduty';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subs from 'aws-cdk-lib/aws-sns-subscriptions';
import { Construct } from 'constructs';
import { CLOUDFRONT_REGION, MONTHLY_BUDGET_USD, type BmsConfig } from './config';
import type { ComputeStack } from './compute-stack';
import type { DataStack } from './data-stack';
import type { EdgeStack } from './edge-stack';

export interface MonitoringStackProps extends StackProps {
  config: BmsConfig;
  compute: ComputeStack;
  data: DataStack;
  edge: EdgeStack;
}

export class MonitoringStack extends Stack {
  readonly topic: sns.Topic;

  /**
   * Phase 4b application alarms, from JSON log lines `{"metric":"<name>"}` written by the API and worker to the container
   * log group (the line contract is in docs/runbooks/waf.md). Free metric filters plus six standard alarms. They work with
   * the WAF off. Count alarms use one line per event; the two with a number also carry `"value"`.
   */
  private addApplicationAlarms(logGroup: logs.ILogGroup, alarm: (name: string, a: cw.AlarmProps) => cw.Alarm): void {
    const metric = (name: string, value: string, statistic: string, period: Duration) =>
      new logs.MetricFilter(this, `${name}Filter`, {
        logGroup,
        filterPattern: logs.FilterPattern.literal(`{ $.metric = "${name}" }`),
        metricNamespace: 'BMS',
        metricName: name,
        metricValue: value,
      }).metric({ statistic, period });
    const gte = cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD;

    // One line per 5xx response served (also the rate: alarm on the count in a window).
    alarm('Api5xxRateAlarm', { metric: metric('Api5xxRate', '1', 'Sum', Duration.minutes(5)), threshold: 10, evaluationPeriods: 1, comparisonOperator: gte, alarmDescription: 'API returned 10 or more 5xx responses in 5 minutes' });
    // One line per request with "value" = milliseconds; p95 over the window.
    alarm('ApiLatencyP95Alarm', { metric: metric('ApiLatencyP95', '$.value', 'p95', Duration.minutes(5)), threshold: 2000, evaluationPeriods: 3, comparisonOperator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD, alarmDescription: 'API p95 latency above 2 s for 15 minutes' });
    // One line per refused public request (rate limit, Turnstile failure).
    alarm('PublicRefusalsAlarm', { metric: metric('PublicRefusals', '1', 'Sum', Duration.minutes(5)), threshold: 50, evaluationPeriods: 1, comparisonOperator: gte, alarmDescription: '50 or more public-form refusals in 5 minutes' });
    // One line per invalid or unknown token presented.
    alarm('InvalidTokenBurstAlarm', { metric: metric('InvalidTokenBurst', '1', 'Sum', Duration.minutes(5)), threshold: 30, evaluationPeriods: 1, comparisonOperator: gte, alarmDescription: '30 or more invalid-token requests in 5 minutes' });
    // One line per failed or undelivered message.
    alarm('MessagingFailureRateAlarm', { metric: metric('MessagingFailureRate', '1', 'Sum', Duration.minutes(15)), threshold: 5, evaluationPeriods: 1, comparisonOperator: gte, alarmDescription: '5 or more failed messages in 15 minutes' });
    // One line per send with "value" = cost in USD; daily sum.
    alarm('MessagingSpendDailyAlarm', { metric: metric('MessagingSpendDaily', '$.value', 'Sum', Duration.days(1)), threshold: MESSAGING_DAILY_SPEND_ALERT_USD, evaluationPeriods: 1, comparisonOperator: gte, alarmDescription: `Messaging spend reached USD ${MESSAGING_DAILY_SPEND_ALERT_USD} today` });
  }

  constructor(scope: Construct, id: string, props: MonitoringStackProps) {
    super(scope, id, props);
    const { config, compute } = props;

    this.topic = new sns.Topic(this, 'Alerts', { displayName: 'BMS alerts' });
    for (const email of alertEmails(config.alertEmail)) this.topic.addSubscription(new subs.EmailSubscription(email));
    const action = new cwActions.SnsAction(this.topic);
    const alarm = (name: string, a: cw.AlarmProps) => {
      const al = new cw.Alarm(this, name, { treatMissingData: cw.TreatMissingData.NOT_BREACHING, ...a });
      al.addAlarmAction(action);
      return al;
    };

    // Every alert is one JSON log line {"alert":"<kind>",...}.
    const alertMetric = new logs.MetricFilter(this, 'AlertFilter', {
      logGroup: compute.containerLogGroup,
      filterPattern: logs.FilterPattern.exists('$.alert'),
      metricNamespace: 'BMS',
      metricName: 'AlertLines',
      metricValue: '1',
    });
    alarm('AlertLinesAlarm', {
      metric: alertMetric.metric({ statistic: 'Sum', period: Duration.minutes(5) }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      alarmDescription: 'An application alert line was logged',
    });

    this.addApplicationAlarms(compute.containerLogGroup, alarm);

    const instanceId = compute.instance.instanceId;
    alarm('HealthAlarm', {
      metric: new cw.Metric({
        namespace: 'AWS/EC2',
        metricName: 'StatusCheckFailed',
        dimensionsMap: { InstanceId: instanceId },
        statistic: 'Maximum',
        period: Duration.minutes(1),
      }),
      threshold: 1,
      evaluationPeriods: 3,
      comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      alarmDescription: 'Host health: EC2 status checks failing',
    });
    alarm('MemoryAlarm', {
      metric: new cw.Metric({
        namespace: 'CWAgent',
        metricName: 'mem_used_percent',
        dimensionsMap: { InstanceId: instanceId },
        statistic: 'Average',
        period: Duration.minutes(5),
      }),
      threshold: 80,
      evaluationPeriods: 2,
      comparisonOperator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
      alarmDescription: 'Host memory above 80%',
    });
    const oom = new logs.MetricFilter(this, 'OomFilter', {
      logGroup: compute.systemLogGroup,
      filterPattern: logs.FilterPattern.anyTerm('Out of memory', 'oom-kill', 'oom_reaper'),
      metricNamespace: 'BMS',
      metricName: 'OomKills',
      metricValue: '1',
    });
    alarm('OomAlarm', {
      metric: oom.metric({ statistic: 'Sum', period: Duration.minutes(5) }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      alarmDescription: 'Kernel OOM kill on the host',
    });

    if (config.extraAlarms) {
      // The alarms above live on the host. This one also sees what families and staff see: an origin that CloudFront cannot reach
      // (an expired origin certificate, a stopped proxy). CloudFront publishes its metrics in us-east-1 only, and an alarm must be
      // where its metric is: elsewhere the alarm is in its own stack there (us-stacks.ts).
      if (this.region === CLOUDFRONT_REGION) alarm('Edge5xxAlarm', edge5xxAlarm(props.edge.distribution.distributionId));
      // 20 GB with no automatic growth: a full disk stops every write.
      alarm('DbStorageAlarm', {
        metric: props.data.db.metricFreeStorageSpace({ statistic: 'Minimum', period: Duration.minutes(5) }),
        threshold: 4 * 1024 ** 3, evaluationPeriods: 3, comparisonOperator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
        alarmDescription: 'Less than 4 GB of database storage left',
      });
    }

    // Budgets publishes to the same topic.
    this.topic.addToResourcePolicy(new iam.PolicyStatement({
      actions: ['sns:Publish'],
      resources: [this.topic.topicArn],
      principals: [new iam.ServicePrincipal('budgets.amazonaws.com')],
      conditions: { StringEquals: { 'aws:SourceAccount': this.account } },
    }));
    // Budgets cover the whole account (no filters), so exactly one env creates it (default prod; staging with
    // -c accountBudget=true while prod is not in the account). Measured BEFORE credits and refunds: with nonprofit
    // credits the net cost is ~0 and alerts would never fire.
    if (config.accountBudget ?? config.envName === 'prod') {
      new budgets.CfnBudget(this, 'MonthlyBudget', {
        budget: {
          budgetName: 'bms-account-monthly',
          budgetType: 'COST',
          timeUnit: 'MONTHLY',
          budgetLimit: { amount: MONTHLY_BUDGET_USD, unit: 'USD' },
          costTypes: { includeCredit: false, includeRefund: false },
        },
        notificationsWithSubscribers: [
          ...[50, 80, 100].map((threshold) => ({ type: 'ACTUAL', threshold })),
          { type: 'FORECASTED', threshold: 100 },
        ].map(({ type, threshold }) => ({
          notification: { notificationType: type, comparisonOperator: 'GREATER_THAN', thresholdType: 'PERCENTAGE', threshold },
          subscribers: [{ subscriptionType: 'SNS', address: this.topic.topicArn }],
        })),
      });
    }

    // CloudTrail: management events (first trail per account is free). Encrypted with the env's data key.
    const trailKey = props.data.dataKey;
    const trailBucket = new s3.Bucket(this, 'TrailBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: trailKey,
      bucketKeyEnabled: true,
      removalPolicy: config.envName === 'staging' ? RemovalPolicy.DESTROY : RemovalPolicy.RETAIN,
      // Staging keeps 30 days of trail logs (cost, deletability); prod 7 years.
      lifecycleRules: [{ expiration: Duration.days(config.envName === 'staging' ? 30 : 365 * 7) }],
    });
    new cloudtrail.Trail(this, 'Trail', {
      bucket: trailBucket,
      encryptionKey: trailKey,
      isMultiRegionTrail: true,
      includeGlobalServiceEvents: true,
      enableFileValidation: true,
      managementEvents: cloudtrail.ReadWriteType.ALL,
    });

    if (config.enableGuardDuty) {
      new guardduty.CfnDetector(this, 'GuardDuty', { enable: true, findingPublishingFrequency: 'SIX_HOURS' });
    }
  }
}

/** CloudFront's own failure rate; the alarm must be created in CLOUDFRONT_REGION. */
export const edge5xxAlarm = (distributionId: string): cw.AlarmProps => ({
  metric: new cw.Metric({
    namespace: 'AWS/CloudFront', metricName: '5xxErrorRate', statistic: 'Average', period: Duration.minutes(5),
    dimensionsMap: { DistributionId: distributionId, Region: 'Global' },
  }),
  threshold: 20, evaluationPeriods: 3, comparisonOperator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
  alarmDescription: 'More than 20% of requests through CloudFront failed for 15 minutes',
});

/** Messaging spend (USD) per day that raises MessagingSpendDaily. Placeholder ceiling; per-country budgets live in the database. */
export const MESSAGING_DAILY_SPEND_ALERT_USD = 25;

/** Comma-separated alert addresses; each must look like an email address. */
export function alertEmails(value: string): string[] {
  const list = value.split(',').map((e) => e.trim()).filter(Boolean);
  if (list.length === 0) throw new Error('alertEmail: at least one address is required');
  for (const e of list) {
    if (!/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(e)) throw new Error(`alertEmail: invalid address ${e}`);
  }
  return list;
}
