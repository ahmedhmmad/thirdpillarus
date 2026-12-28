import { describe, expect, it } from 'vitest';
import { S3Client } from '@aws-sdk/client-s3';
import { MemoryFileStore, fileStoreFromEnv, S3FileStore } from './file-store';

describe('S3FileStore presigning (AWS SDK presigner)', () => {
  const store = () =>
    new S3FileStore('files-bkt', 'eu-west-1', new S3Client({
      region: 'eu-west-1', requestChecksumCalculation: 'WHEN_REQUIRED',
      credentials: { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', sessionToken: 'TOKEN' },
    }));

  it('presigns a five-minute PUT that signs content-type and content-length and sends no SSE header', async () => {
    const put = new URL(await store().presignPut('docs/x/y', 'image/png', 10));
    expect(put.host).toBe('files-bkt.s3.eu-west-1.amazonaws.com');
    expect(put.pathname).toBe('/docs/x/y');
    expect(put.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(put.searchParams.get('X-Amz-Security-Token')).toBe('TOKEN');
    const signed = put.searchParams.get('X-Amz-SignedHeaders')!.split(';');
    expect(signed).toEqual(expect.arrayContaining(['content-type', 'content-length', 'host']));
    expect([...put.searchParams.keys()].map((k) => k.toLowerCase())).not.toContain('x-amz-server-side-encryption');
    expect([...put.searchParams.keys()].map((k) => k.toLowerCase())).not.toContain('x-amz-checksum-crc32');
  });

  it('presigns a five-minute GET with an attachment name made of safe characters only', async () => {
    const get = new URL(await store().presignGet('docs/x/y', 'a"b\r\n.pdf'));
    expect(get.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(get.searchParams.get('response-content-disposition')).toBe('attachment; filename="a_b__.pdf"');
  });

  it('presigns a five-minute GET that the browser shows in the page, with the content type we recorded', async () => {
    const get = new URL(await store().presignView('docs/x/y', 'application/pdf'));
    expect(get.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(get.searchParams.get('response-content-disposition')).toBe('inline');
    expect(get.searchParams.get('response-content-type')).toBe('application/pdf');
  });
});

describe('MemoryFileStore and the production binding', () => {
  it('head is null until the object exists, then reports its SHA-256 and size', async () => {
    const m = new MemoryFileStore();
    expect(await m.head('k')).toBeNull();
    m.put('k', Buffer.from('abc'));
    expect(await m.head('k')).toEqual({ sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', size: 3 });
  });

  it('refuses to start without FILES_BUCKET, except under NODE_ENV=test', () => {
    expect(() => fileStoreFromEnv({})).toThrow(/FILES_BUCKET is required/);
    expect(() => fileStoreFromEnv({ NODE_ENV: 'production' })).toThrow(/FILES_BUCKET is required/);
    expect(fileStoreFromEnv({ NODE_ENV: 'test' })).toBeInstanceOf(MemoryFileStore);
    expect(fileStoreFromEnv({ FILES_BUCKET: 'b', AWS_REGION: 'us-east-1' })).toBeInstanceOf(S3FileStore);
  });
});
