import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { ObjectStore } from './jobs/audit-export';

/** Thin S3 adapter for the Object Lock audit bucket. Not unit-tested. */
export class S3ObjectStore implements ObjectStore {
  private readonly client: S3Client;
  constructor(private readonly bucket: string, region?: string) {
    this.client = new S3Client(region ? { region } : {});
  }
  async get(key: string): Promise<Buffer | null> {
    try {
      const out = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      return Buffer.from(await out.Body!.transformToByteArray());
    } catch (e) {
      if ((e as { name?: string }).name === 'NoSuchKey') return null;
      throw e;
    }
  }
  async put(key: string, body: Buffer): Promise<void> {
    // IfNoneMatch: '*' makes S3 refuse to overwrite an existing object.
    await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, IfNoneMatch: '*' }));
  }
  async list(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const out = await this.client.send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token }));
      for (const o of out.Contents ?? []) if (o.Key) keys.push(o.Key);
      token = out.NextContinuationToken;
    } while (token);
    return keys.sort();
  }
}

/** S3 adapter for the files bucket (PDF exports under exports/). Unlike the audit store, a put overwrites: a retried job rewrites its own key. Not unit-tested. */
export class S3FileStore {
  private readonly client: S3Client;
  constructor(private readonly bucket: string, region?: string) {
    this.client = new S3Client(region ? { region } : {});
  }
  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType }));
  }
  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}
