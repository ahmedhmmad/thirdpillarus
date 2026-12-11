import { describe, expect, it } from 'vitest';
import { MemoryFileStore, fileStoreFromEnv, presignUrl, S3FileStore } from './file-store';

const creds = { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' };

describe('presignUrl (SigV4 query signing)', () => {
  it("reproduces AWS's documented S3 presigned GET example", () => {
    const url = presignUrl({
      method: 'GET', host: 'examplebucket.s3.amazonaws.com', key: 'test.txt', region: 'us-east-1', credentials: creds,
      now: new Date('2013-05-24T00:00:00Z'), expiresSeconds: 86400,
    });
    expect(url).toBe(
      'https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request'
      + '&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404',
    );
  });

  it('signs content-type and content-length for a PUT, and the session token', () => {
    const url = presignUrl({
      method: 'PUT', host: 'b.s3.us-east-1.amazonaws.com', key: 'medical/c1/p1/d1', region: 'us-east-1', credentials: { ...creds, sessionToken: 'TOKEN/+=' },
      now: new Date('2026-12-11T10:00:00Z'), expiresSeconds: 300, signedHeaders: { 'content-type': 'application/pdf', 'content-length': '1234' },
    });
    const q = new URL(url).searchParams;
    expect(q.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host');
    expect(q.get('X-Amz-Expires')).toBe('300');
    expect(q.get('X-Amz-Security-Token')).toBe('TOKEN/+=');
    expect(q.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    expect(new URL(url).pathname).toBe('/medical/c1/p1/d1');
    // A different size is a different signature.
    const other = presignUrl({
      method: 'PUT', host: 'b.s3.us-east-1.amazonaws.com', key: 'medical/c1/p1/d1', region: 'us-east-1', credentials: { ...creds, sessionToken: 'TOKEN/+=' },
      now: new Date('2026-12-11T10:00:00Z'), expiresSeconds: 300, signedHeaders: { 'content-type': 'application/pdf', 'content-length': '1235' },
    });
    expect(new URL(other).searchParams.get('X-Amz-Signature')).not.toBe(q.get('X-Amz-Signature'));
  });

  it('S3FileStore presigns a five-minute PUT and a GET with a sanitised download name', async () => {
    const fake = { config: { credentials: async () => creds } } as never;
    const s = new S3FileStore('files-bkt', 'eu-west-1', fake);
    const put = new URL(await s.presignPut('docs/x/y', 'image/png', 10));
    expect(put.host).toBe('files-bkt.s3.eu-west-1.amazonaws.com');
    expect(put.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(put.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host');
    expect(put.searchParams.has('x-amz-server-side-encryption')).toBe(false);
    const get = new URL(await s.presignGet('docs/x/y', 'a"b\r\n.pdf'));
    expect(get.searchParams.get('response-content-disposition')).toBe('attachment; filename="a_b__.pdf"');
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
