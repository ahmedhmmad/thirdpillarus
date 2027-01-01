import { describe, expect, it } from 'vitest';
import { sesInput } from './ses-email-sender';

const msg = { to: 'a@example.org', subject: 's', html: '<p>h</p>', text: 't' };

describe('sesInput', () => {
  it('staff mail keeps the server address, with no reply address or attachment', () => {
    const i = sesInput(msg, { from: 'no-reply@example.org', familyFrom: 'office@example.org' });
    expect(i.FromEmailAddress).toBe('no-reply@example.org');
    expect(i.ReplyToAddresses).toBeUndefined();
    expect(i.Content?.Simple?.Attachments).toBeUndefined();
  });

  it('family mail comes from, and is answered to, the family address; without one it falls back to the server address', () => {
    const i = sesInput({ ...msg, family: true }, { from: 'no-reply@example.org', familyFrom: 'office@example.org' });
    expect(i).toMatchObject({ FromEmailAddress: 'Third Pillar Charity <office@example.org>', ReplyToAddresses: ['office@example.org'] });
    const j = sesInput({ ...msg, family: true }, { from: 'no-reply@example.org' });
    expect(j.FromEmailAddress).toBe('Third Pillar Charity <no-reply@example.org>');
    expect(j.ReplyToAddresses).toBeUndefined();
  });

  it('a family email names where the mail program can unsubscribe with one press; other mail has no such header', () => {
    expect(sesInput({ ...msg, unsubscribe: 'https://x.org/stop/1' }, { from: 'x@example.org' }).Content?.Simple?.Headers)
      .toEqual([{ Name: 'List-Unsubscribe', Value: '<https://x.org/stop/1>' }, { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' }]);
    expect(sesInput(msg, { from: 'x@example.org' }).Content?.Simple?.Headers).toBeUndefined();
  });

  it('an inline image is attached under its content id', () => {
    const data = new Uint8Array([1, 2]);
    expect(sesInput({ ...msg, inline: [{ cid: 'qr', fileName: 'qr.png', contentType: 'image/png', data }] }, { from: 'x@example.org' }).Content?.Simple?.Attachments)
      .toEqual([{ RawContent: data, ContentDisposition: 'INLINE', ContentId: 'qr', FileName: 'qr.png', ContentType: 'image/png', ContentTransferEncoding: 'BASE64' }]);
  });
});
