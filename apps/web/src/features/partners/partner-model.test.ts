import { describe, expect, it } from 'vitest';
import { docTypeField, draftReady, EMPTY_PARTNER, initials, isDriveUrl, partnerBody, partnerReady, type PartnerForm } from './partner-model';

const full: PartnerForm = {
  name: 'Masjid Al-Noor', type: 'masjid', registrationId: '', country: 'United States', address: '1200 Main St', mediaUrl: '',
  contactName: 'Imam Khalid', contactEmail: 'k@alnoor.org', contactPhone: '+1 214 555 0182',
};

describe('isDriveUrl', () => {
  it('accepts https Google Drive and Docs links', () => {
    expect(isDriveUrl('https://drive.google.com/drive/folders/1AbCd')).toBe(true);
    expect(isDriveUrl('https://docs.google.com/document/d/x')).toBe(true);
  });
  it('rejects http, other hosts, look-alikes and non-urls', () => {
    expect(isDriveUrl('http://drive.google.com/drive/folders/1')).toBe(false);
    expect(isDriveUrl('https://example.com/drive.google.com/')).toBe(false);
    expect(isDriveUrl('https://drive.google.com.evil.example/x')).toBe(false);
    expect(isDriveUrl('javascript:alert(1)')).toBe(false);
    expect(isDriveUrl('')).toBe(false);
  });
});

describe('partnerReady', () => {
  it('is ok when the seven required fields are filled (the registration id and media folder are optional)', () => {
    expect(partnerReady(full)).toEqual({ ok: true, missing: [] });
  });
  it('names every missing field, by the API names', () => {
    expect(partnerReady(EMPTY_PARTNER).missing).toEqual(['name', 'type', 'country', 'address', 'contactName', 'contactEmail', 'contactPhone']);
    expect(partnerReady({ ...full, address: '  ', contactPhone: '' }).missing).toEqual(['address', 'contactPhone']);
  });
  it('counts an email that is not an email as missing', () => {
    expect(partnerReady({ ...full, contactEmail: 'not-an-email' })).toEqual({ ok: false, missing: ['contactEmail'] });
  });
});

describe('draft and body', () => {
  it('a draft needs a name and a type', () => {
    expect(draftReady({ ...EMPTY_PARTNER, name: 'Ummah' })).toBe(false);
    expect(draftReady({ ...EMPTY_PARTNER, name: 'Ummah', type: 'community_group' })).toBe(true);
  });
  it('the body leaves out empty fields and carries the status', () => {
    expect(partnerBody({ ...EMPTY_PARTNER, name: ' Ummah ', type: 'other' }, 'draft')).toEqual({ status: 'draft', name: 'Ummah', type: 'other' });
  });
  it('an update sends null for an emptied optional field, a create leaves it out', () => {
    const f = { ...full, registrationId: '', mediaUrl: '' };
    expect(partnerBody(f, 'active', true)).toMatchObject({ registrationId: null, mediaUrl: null });
    expect(partnerBody(f, 'active')).not.toHaveProperty('registrationId');
  });
  it('initials skip "of", "the" and "Al"', () => {
    expect(initials('Masjid Al-Noor')).toBe('MA');
    expect(initials('The Ihsan Relief Foundation')).toBe('IR');
    expect(initials('')).toBe('?');
  });
  it('MOUs use the MOU type, other documents the legal type', () => {
    expect(docTypeField('mou')).toBe('partner_mou');
    expect(docTypeField('tax_exemption')).toBe('partner_legal');
  });
});
