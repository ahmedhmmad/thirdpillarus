import { randomBytes } from 'node:crypto';

const HEADER = 'x-origin-secret';
export const PLACEHOLDER = 'unset-run-rotation-lambda';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Retries fn with exponential backoff (sleep is injectable for tests). */
export async function retry(fn, { attempts = 4, baseMs = 500, sleep = wait } = {}) {
  let last;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (i < attempts - 1) await sleep(baseMs * 2 ** i);
    }
  }
  throw last;
}

function findOrigin(config, originDomain) {
  return config.Origins.Items.find((o) => o.DomainName === originDomain);
}

function headerOf(config, originDomain) {
  const origin = findOrigin(config, originDomain);
  if (!origin) throw new Error(`Origin ${originDomain} not found in distribution`);
  return origin.CustomHeaders?.Items?.find((h) => h.HeaderName === HEADER)?.HeaderValue;
}

/** Sets (adding if absent) the header on the API origin only. */
function withHeader(config, originDomain, value) {
  const origin = findOrigin(config, originDomain);
  const items = (origin.CustomHeaders?.Items ?? []).filter((h) => h.HeaderName !== HEADER);
  items.push({ HeaderName: HEADER, HeaderValue: value });
  origin.CustomHeaders = { Quantity: items.length, Items: items };
  return config;
}

async function pushToCloudFront({ cf, distributionId, originDomain, value, retryOpts }) {
  await retry(async () => {
    const { etag, config } = await cf.getConfig(distributionId); // fresh ETag each attempt
    await cf.update(distributionId, withHeader(config, originDomain, value), etag);
  }, retryOpts);
}

/**
 * Makes CloudFront carry the CURRENT SSM value (creating the first real value if the parameter is
 * missing or still the placeholder). Used on every stack deploy, because CloudFormation does not
 * manage the header value, and as the repair step of rotation.
 */
export async function sync({ ssm, cf, param, distributionId, originDomain, generate = () => randomBytes(32).toString('hex'), retryOpts }) {
  let current = await ssm.getCurrent(param);
  let created = false;
  if (!current || current === PLACEHOLDER) {
    current = generate();
    await ssm.put(param, current);
    created = true;
  }
  const { config } = await cf.getConfig(distributionId);
  const onEdge = headerOf(config, originDomain);
  if (onEdge === current) return { synced: false, created };
  await pushToCloudFront({ cf, distributionId, originDomain, value: current, retryOpts });
  return { synced: true, created };
}

/**
 * Rotation. Invariant: CloudFront's value is always in {SSM current, SSM previous}, which is what the API accepts.
 * If CloudFront != SSM current (an earlier run wrote SSM but failed to update CloudFront), do not rotate:
 * repair by pushing SSM current, then stop.
 */
export async function rotate(deps) {
  const { ssm, cf, param, distributionId, originDomain, generate = () => randomBytes(32).toString('hex'), retryOpts } = deps;
  const current = await ssm.getCurrent(param);
  if (!current || current === PLACEHOLDER) {
    return { rotated: false, ...(await sync(deps)) };
  }
  const { config } = await cf.getConfig(distributionId);
  if (headerOf(config, originDomain) !== current) {
    await pushToCloudFront({ cf, distributionId, originDomain, value: current, retryOpts });
    return { rotated: false, repaired: true };
  }
  const next = generate();
  await ssm.put(param, next); // previous := current (parameter history)
  await pushToCloudFront({ cf, distributionId, originDomain, value: next, retryOpts });
  return { rotated: true };
}

/** Handles both the scheduled rotation event and CloudFormation custom-resource events. */
export async function handler(event) {
  const { SSMClient, GetParameterCommand, PutParameterCommand } = await import('@aws-sdk/client-ssm');
  const { CloudFrontClient, GetDistributionConfigCommand, UpdateDistributionCommand } = await import('@aws-sdk/client-cloudfront');
  const ssmClient = new SSMClient({});
  const cfClient = new CloudFrontClient({});
  const deps = {
    param: process.env.ORIGIN_SECRET_PARAM,
    distributionId: process.env.DISTRIBUTION_ID,
    originDomain: process.env.ORIGIN_DOMAIN,
    ssm: {
      getCurrent: async (Name) => {
        try {
          const r = await ssmClient.send(new GetParameterCommand({ Name, WithDecryption: true }));
          return r.Parameter?.Value;
        } catch (e) {
          if (e.name === 'ParameterNotFound') return undefined;
          throw e;
        }
      },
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
  };
  if (event?.RequestType) {
    if (event.RequestType === 'Delete') return { PhysicalResourceId: 'origin-secret-sync' };
    await sync(deps);
    return { PhysicalResourceId: 'origin-secret-sync' };
  }
  return rotate(deps);
}
