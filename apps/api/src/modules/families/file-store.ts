import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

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
  /** A URL that shows the file inside the page instead of saving it. `contentType` is the one checked at confirm. */
  presignView(key: string, contentType: string): Promise<string>;
  /** The stored object's SHA-256 (hex), size and content type, or null when no object exists. */
  head(key: string): Promise<{ sha256: string; size: number; contentType?: string } | null>;
  /** The stored object's bytes, or null when no object exists (server-side reads: thumbnails). */
  get(key: string): Promise<Buffer | null>;
  /** Stores an object from the server (derived files such as thumbnails), replacing any with the same key. */
  putObject(key: string, body: Buffer, contentType: string): Promise<void>;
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
  presignView(key: string, contentType: string): Promise<string> {
    return Promise.resolve(`memory://view/${encodeURIComponent(key)}?ct=${encodeURIComponent(contentType)}`);
  }
  head(key: string): Promise<{ sha256: string; size: number; contentType?: string } | null> {
    const b = this.objects.get(key);
    if (!b) return Promise.resolve(null);
    const contentType = this.types.get(key) ?? this.puts.findLast((p) => p.key === key)?.contentType;
    return Promise.resolve({ sha256: createHash('sha256').update(b).digest('hex'), size: b.length, ...(contentType ? { contentType } : {}) });
  }
  get(key: string): Promise<Buffer | null> {
    return Promise.resolve(this.objects.get(key) ?? null);
  }
  putObject(key: string, body: Buffer, contentType: string): Promise<void> {
    this.put(key, body, contentType);
    return Promise.resolve();
  }
  /** Test helper: what the browser's PUT would do. */
  put(key: string, body: Buffer, contentType?: string): void {
    this.objects.set(key, body);
    if (contentType) this.types.set(key, contentType);
  }
}

// ---- S3

/**
 * The files bucket. It encrypts every object with its own KMS key by default (bucket default SSE-KMS with a bucket key),
 * so the presigned PUT sends no x-amz-server-side-encryption header: a client cannot pick another key or turn it off,
 * and the host role already holds the S3-scoped grants on that key. Do not add SSE headers to the signature.
 */
export class S3FileStore implements FileStore {
  private readonly client: S3Client;

  constructor(
    private readonly bucket: string,
    region: string,
    client?: S3Client,
  ) {
    // WHEN_REQUIRED: the SDK's default CRC checksum would otherwise be baked into the query string of a presigned URL.
    // Credentials come from the client's default chain (the instance role).
    this.client = client ?? new S3Client({ region, requestChecksumCalculation: 'WHEN_REQUIRED' });
  }

  presignPut(key: string, contentType: string, size: number): Promise<string> {
    return getSignedUrl(this.client, new PutObjectCommand({ Bucket: this.bucket, Key: key, ContentType: contentType, ContentLength: size }), {
      expiresIn: PRESIGN_SECONDS,
      // Content-Length is not signed by default; the browser must send exactly the declared size.
      signableHeaders: new Set(['content-type', 'content-length']),
    });
  }

  presignGet(key: string, filename: string): Promise<string> {
    const safe = filename.replace(/[^A-Za-z0-9._-]/g, '_');
    return getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: this.bucket, Key: key, ResponseContentDisposition: `attachment; filename="${safe}"` }),
      { expiresIn: PRESIGN_SECONDS },
    );
  }

  presignView(key: string, contentType: string): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: this.bucket, Key: key, ResponseContentDisposition: 'inline', ResponseContentType: contentType }),
      { expiresIn: PRESIGN_SECONDS },
    );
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

  async get(key: string): Promise<Buffer | null> {
    try {
      const obj = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      return Buffer.from(await obj.Body!.transformToByteArray());
    } catch (e) {
      const name = (e as { name?: string; $metadata?: { httpStatusCode?: number } });
      if (name.name === 'NoSuchKey' || name.name === 'NotFound' || name.$metadata?.httpStatusCode === 404) return null;
      throw e;
    }
  }

  async putObject(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType }));
  }
}

/** S3 when FILES_BUCKET is set; the in-memory store only under NODE_ENV=test; anything else fails at boot. */
export function fileStoreFromEnv(env: NodeJS.ProcessEnv = process.env): FileStore {
  const bucket = env.FILES_BUCKET;
  if (bucket) return new S3FileStore(bucket, env.AWS_REGION ?? 'us-east-1');
  if (env.NODE_ENV === 'test') return new MemoryFileStore();
  throw new Error('FILES_BUCKET is required (the in-memory file store is only allowed when NODE_ENV=test)');
}
