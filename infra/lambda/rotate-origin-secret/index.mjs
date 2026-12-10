import { randomBytes } from 'node:crypto';

/**
 * Rotates the CloudFront -> origin shared secret.
 * Order matters: SSM first (the API accepts the two newest versions of the parameter via
 * GetParameterHistory), then CloudFront. If SSM fails, CloudFront is untouched.
 * @param {{ssm:{put:(name:string,value:string)=>Promise<void>},
 *          cf:{getConfig:(id:string)=>Promise<{etag:string,config:any}>, update:(id:string,config:any,etag:string)=>Promise<void>},
 *          param:string, distributionId:string, generate?:()=>string}} deps
 */
export async function rotate({ ssm, cf, param, distributionId, generate = () => randomBytes(32).toString('hex') }) {
  const secret = generate();
  const { etag, config } = await cf.getConfig(distributionId);
  let found = false;
  for (const origin of config.Origins.Items) {
    for (const h of origin.CustomHeaders?.Items ?? []) {
      if (h.HeaderName === 'x-origin-secret') {
        h.HeaderValue = secret;
        found = true;
      }
    }
  }
  if (!found) throw new Error('No origin carries the x-origin-secret header');
  await ssm.put(param, secret);
  await cf.update(distributionId, config, etag);
  return { rotated: true };
}

export async function handler() {
  const { SSMClient, PutParameterCommand } = await import('@aws-sdk/client-ssm');
  const { CloudFrontClient, GetDistributionConfigCommand, UpdateDistributionCommand } = await import('@aws-sdk/client-cloudfront');
  const ssmClient = new SSMClient({});
  const cfClient = new CloudFrontClient({});
  return rotate({
    param: process.env.ORIGIN_SECRET_PARAM,
    distributionId: process.env.DISTRIBUTION_ID,
    ssm: {
      put: async (Name, Value) => {
        await ssmClient.send(new PutParameterCommand({ Name, Value, Type: 'SecureString', Overwrite: true }));
      },
    },
    cf: {
      getConfig: async (Id) => {
        const r = await cfClient.send(new GetDistributionConfigCommand({ Id }));
        return { etag: r.ETag, config: r.DistributionConfig };
      },
      update: async (Id, DistributionConfig, IfMatch) => {
        await cfClient.send(new UpdateDistributionCommand({ Id, DistributionConfig, IfMatch }));
      },
    },
  });
}
