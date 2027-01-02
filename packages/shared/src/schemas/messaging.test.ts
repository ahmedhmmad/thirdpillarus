import { describe, expect, it } from 'vitest';
import { CountryReachSettingsSchema } from './countries';
import { CHANNELS, CONSENT_PURPOSES } from './consent';
import { HOLDER_ROLES, TOKEN_KINDS } from './distributions';
import { MESSAGE_PURPOSES, MessageTypeSettingSchema, PURPOSE_CONSENT, purposeDefaultEnabled, purposeTimings, REMINDER_REPEATS, REMINDER_TIMINGS } from './messaging';

describe('Phase 4b shared constants', () => {
  it('have the exact values the database and later tasks rely on', () => {
    expect([...MESSAGE_PURPOSES]).toEqual(['invitation', 'application_received', 'approval_digital_id', 'waiting_list', 'not_approved', 'additional_document', 'distribution_reminder']);
    expect([...CONSENT_PURPOSES]).toEqual(['invitation', 'application_updates', 'digital_id', 'assistance_notifications', 'distribution_reminders']);
    expect([...CHANNELS]).toEqual(['whatsapp', 'sms', 'email']);
    expect([...TOKEN_KINDS]).toEqual(['family', 'distribution', 'digital']);
    expect([...HOLDER_ROLES]).toEqual(['head', 'spouse', 'representative']);
  });
  it('PURPOSE_CONSENT maps every purpose to its consent purposes', () => {
    expect(Object.keys(PURPOSE_CONSENT).sort()).toEqual([...MESSAGE_PURPOSES].sort());
    expect(PURPOSE_CONSENT.approval_digital_id).toEqual(['application_updates', 'digital_id']);
    expect(PURPOSE_CONSENT.invitation).toEqual(['invitation']);
    expect(PURPOSE_CONSENT.distribution_reminder).toEqual(['distribution_reminders']);
    for (const p of ['application_received', 'waiting_list', 'not_approved', 'additional_document'] as const) expect(PURPOSE_CONSENT[p]).toEqual(['application_updates']);
  });
});

describe('message types (Phase 4c)', () => {
  it('timings and repeats have the exact values', () => {
    expect([...REMINDER_TIMINGS]).toEqual(['immediate', 'd7', 'd3', 'd2', 'd1']);
    expect([...REMINDER_REPEATS]).toEqual(['none', 'day', 'late']);
  });
  it('purposeTimings are the mockup options, the default first', () => {
    expect(purposeTimings('not_approved')).toEqual(['next_morning', 'immediate']);
    expect(purposeTimings('distribution_reminder')).toEqual(REMINDER_TIMINGS);
    expect(purposeTimings('application_received')).toEqual(['immediate', 'one_hour']);
  });
  it('the four 4c purposes start off; the 4b ones on (call 1)', () => {
    expect(MESSAGE_PURPOSES.filter(purposeDefaultEnabled)).toEqual(['invitation', 'application_received', 'approval_digital_id']);
  });
  it("the schema allows only the purpose's timings, and repeat only on the reminder", () => {
    expect(MessageTypeSettingSchema.safeParse({ purpose: 'waiting_list', enabled: true, timing: 'next_morning' }).success).toBe(true);
    expect(MessageTypeSettingSchema.safeParse({ purpose: 'waiting_list', enabled: true, timing: 'd7' }).success).toBe(false);
    expect(MessageTypeSettingSchema.safeParse({ purpose: 'waiting_list', enabled: true, timing: 'immediate', repeat: 'none' }).success).toBe(false);
    expect(MessageTypeSettingSchema.safeParse({ purpose: 'distribution_reminder', enabled: true, timing: 'd3', repeat: 'late' }).success).toBe(true);
  });
});

describe('country messaging settings', () => {
  it('fills every default', () => {
    expect(CountryReachSettingsSchema.parse({})).toEqual({
      applicationsOpen: false, applicationsPausedMessage: { ar: '', en: '' }, invitationExpiryDays: 30,
      quietStart: '21:00', quietEnd: '07:00', fallbackHours: 6, familyEmailAllowed: false, digitalIdOnApproval: true, spouseCards: false,
      idDisplay: { photo: false, coveredMembers: true, programs: true, distributionDates: true, distributionLocations: true, beneficiarySince: true },
      messagingPaused: false, monthlyBudgetUsd: null, warnPercent: 80, hourlyCap: 200, helpline: '',
      postalAddress: '', contactEmail: '', privacyUrl: '', termsUrl: '', familyEmailWordingApproved: false,
      staffIntakeOpen: true, formLanguage: 'ar', displacedHousing: true, allowUsd: true,
    });
  });
  it('keeps other keys and rejects bad values', () => {
    expect(CountryReachSettingsSchema.parse({ other: 1 })).toMatchObject({ other: 1 });
    expect(CountryReachSettingsSchema.safeParse({ quietStart: '25:00' }).success).toBe(false);
  });
});
