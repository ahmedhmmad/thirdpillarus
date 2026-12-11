import { createHash, createHmac } from 'node:crypto';
import type { Readable } from 'node:stream';
import { GetObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';

/** Presigned URLs live five minutes: long enough to start an upload or open a file, short enough to leak harmlessly. */
export const PRESIGN_SECONDS = 300;

export const FILE_STORE = Symbol('FILE_STORE');

/**
 * The document files, behind a port so tests run without S3.
 * Keys are `docs/...` for general documents and `medical/...` for medical ones.
 */
export interface FileStore {
  /** A URL the browser PUTs the file to. Content-Type and Content-Length are part of the signature. */
  presignPut(key: string, contentType: string, size: number): Promise<string>;
  /** A URL that downloads the file as `filename`. */
  presignGet(key: string, filename: string): Promise<string>;
  /** The stored object's SHA-256 (hex), size and content type, or null when no object exists. */
  head(key: string): Promise<{ sha256: string; size: number; contentType?: string } | null>;
}

// ---- in-memory fake (tests)

export class MemoryFileStore implements FileStore {
  readonly objects = new Map<string, Buffer>();
  readonly puts: Array<{ key: string; contentType: string; size: number }> = [];
  /** Content type the stored object was uploaded with, by key (test helper: defaults to the last presigned PUT's). */
  readonly types = new Map<string, string>();
  readonly gets: Array<{ key: string; filename: string }> = [];

  presignPut(key: string, contentType: string, size: number): Promise<string> {
    this.puts.push({ key, contentType, size });
    return Promise.resolve(`memory://put/${encodeURIComponent(key)}?ct=${encodeURIComponent(contentType)}&size=${size}`);
  }
  presignGet(key: string, filename: string): Promise<string> {
    this.gets.push({ key, filename });
    return Promise.resolve(`memory://get/${encodeURIComponent(key)}?filename=${encodeURIComponent(filename)}`);
  }
  head(key: string): Promise<{ sha256: string; size: number; contentType?: string } | null> {
    const b = this.objects.get(key);
    if (!b) return Promise.resolve(null);
    const contentType = this.types.get(key) ?? this.puts.findLast((p) => p.key === key)?.contentType;
    return Promise.resolve({ sha256: createHash('sha256').update(b).digest('hex'), size: b.length, ...(contentType ? { contentType } : {}) });
  }
  /** Test helper: what the browser's PUT would do. */
  put(key: string, body: Buffer, contentType?: string): void {
    this.objects.set(key, body);
    if (contentType) this.types.set(key, contentType);
  }
}

// ---- Signature Version 4 query presigning (no payload hash: UNSIGNED-PAYLOAD)

export interface PresignInput {
  method: 'GET' | 'PUT';
  host: string;
  /** Object key without a leading slash. */
  key: string;
  region: string;
  credentials: { accessKeyId: string; secretAccessKey: string; sessionToken?: string | undefined };
  now: Date;
  expiresSeconds: number;
  /** Headers the browser must send exactly as signed, besides host. Names are lower-case. */
  signedHeaders?: Record<string, string>;
  query?: Record<string, string>;
}

/** RFC 3986 percent-encoding as S3 wants it; a slash in a key stays. */
const enc = (s: string): string => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const sha256hex = (s: string): string => createHash('sha256').update(s).digest('hex');
const hmac = (key: Buffer | string, data: string): Buffer => createHmac('sha256', key).update(data).digest();

export function presignUrl(i: PresignInput): string {
  const stamp = i.now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const day = stamp.slice(0, 8);
  const scope = `${day}/${i.region}/s3/aws4_request`;
  const headers: Record<string, string> = { host: i.host, ...(i.signedHeaders ?? {}) };
  const names = Object.keys(headers).sort();
  const query: Record<string, string> = {
    ...(i.query ?? {}),
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${i.credentials.accessKeyId}/${scope}`,
    'X-Amz-Date': stamp,
    'X-Amz-Expires': String(i.expiresSeconds),
    'X-Amz-SignedHeaders': names.join(';'),
    ...(i.credentials.sessionToken ? { 'X-Amz-Security-Token': i.credentials.sessionToken } : {}),
  };
  const canonicalQuery = Object.keys(query)
    .sort()
    .map((k) => `${enc(k)}=${enc(query[k]!)}`)
    .join('&');
  const path = `/${i.key.split('/').map(enc).join('/')}`;
  const canonical = [
    i.method,
    path,
    canonicalQuery,
    names.map((n) => `${n}:${headers[n]!.trim()}\n`).join(''),
    names.join(';'),
    'UNSIGNED-PAYLOAD',
  ].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256hex(canonical)].join('\n');
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${i.credentials.secretAccessKey}`, day), i.region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', signingKey).update(toSign).digest('hex');
  return `https://${i.host}${path}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

// ---- S3

/**
 * The files bucket. It encrypts every object with its own KMS key by default (bucket default SSE-KMS with a bucket key),
 * so the presigned PUT sends no x-amz-server-side-encryption header: a client cannot pick another key or turn it off,
 * and the host role already holds the S3-scoped grants on that key. Do not add SSE headers to the signature.
 */
export class S3FileStore implements FileStore {
  private readonly client: S3Client;
  private readonly host: string;

  constructor(
    private readonly bucket: string,
    private readonly region: string,
    client?: S3Client,
  ) {
    // WHEN_REQUIRED: the SDK's default CRC checksum would otherwise be baked into the query string of a presigned URL.
    this.client = client ?? new S3Client({ region, requestChecksumCalculation: 'WHEN_REQUIRED' });
    this.host = `${bucket}.s3.${region}.amazonaws.com`;
  }

  private async sign(method: 'GET' | 'PUT', key: string, signedHeaders?: Record<string, string>, query?: Record<string, string>): Promise<string> {
    const c = await this.client.config.credentials();
    return presignUrl({
      method, host: this.host, key, region: this.region, now: new Date(), expiresSeconds: PRESIGN_SECONDS,
      credentials: { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, sessionToken: c.sessionToken },
      ...(signedHeaders ? { signedHeaders } : {}),
      ...(query ? { query } : {}),
    });
  }

  presignPut(key: string, contentType: string, size: number): Promise<string> {
    return this.sign('PUT', key, { 'content-type': contentType, 'content-length': String(size) });
  }

  presignGet(key: string, filename: string): Promise<string> {
    const safe = filename.replace(/[^A-Za-z0-9._-]/g, '_');
    return this.sign('GET', key, undefined, { 'response-content-disposition': `attachment; filename="${safe}"` });
  }

  async head(key: string): Promise<{ sha256: string; size: number; contentType?: string } | null> {
    let head;
    try {
      head = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key, ChecksumMode: 'ENABLED' }));
    } catch (e) {
      const name = (e as { name?: string; $metadata?: { httpStatusCode?: number } });
      if (name.name === 'NotFound' || name.$metadata?.httpStatusCode === 404) return null;
      throw e;
    }
    const size = head.ContentLength ?? 0;
    const contentType = head.ContentType;
    // S3 only has a SHA-256 when the uploader supplied one; otherwise hash the stored bytes (10 MB at most).
    if (head.ChecksumSHA256 && head.ChecksumType !== 'COMPOSITE') {
      return { sha256: Buffer.from(head.ChecksumSHA256, 'base64').toString('hex'), size, ...(contentType ? { contentType } : {}) };
    }
    const obj = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    const h = createHash('sha256');
    for await (const chunk of obj.Body as Readable) h.update(chunk as Buffer);
    return { sha256: h.digest('hex'), size, ...(contentType ? { contentType } : {}) };
  }
}

/** S3 when FILES_BUCKET is set; the in-memory store only under NODE_ENV=test; anything else fails at boot. */
export function fileStoreFromEnv(env: NodeJS.ProcessEnv = process.env): FileStore {
  const bucket = env.FILES_BUCKET;
  if (bucket) return new S3FileStore(bucket, env.AWS_REGION ?? 'us-east-1');
  if (env.NODE_ENV === 'test') return new MemoryFileStore();
  throw new Error('FILES_BUCKET is required (the in-memory file store is only allowed when NODE_ENV=test)');
}
