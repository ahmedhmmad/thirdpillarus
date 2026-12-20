import { describe, expect, it } from 'vitest';
import { CountryReachSettingsSchema } from './countries';
import { CHANNELS, CONSENT_PURPOSES } from './consent';
import { HOLDER_ROLES, TOKEN_KINDS } from './distributions';
import { MESSAGE_PURPOSES, PHASE_4B_PURPOSES, PURPOSE_CONSENT } from './messaging';

describe('Phase 4b shared constants', () => {
  it('have the exact values the database and later tasks rely on', () => {
    expect([...MESSAGE_PURPOSES]).toEqual(['invitation', 'application_received', 'approval_digital_id', 'waiting_list', 'not_approved', 'additional_document', 'distribution_reminder']);
    expect([...PHASE_4B_PURPOSES]).toEqual(['invitation', 'application_received', 'approval_digital_id']);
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

describe('country messaging settings', () => {
  it('fills every default', () => {
    expect(CountryReachSettingsSchema.parse({})).toEqual({
      applicationsOpen: false, applicationsPausedMessage: { ar: '', en: '' }, invitationExpiryDays: 30,
      quietStart: '21:00', quietEnd: '07:00', fallbackHours: 6, familyEmailAllowed: false, digitalIdOnApproval: true, spouseCards: false,
      idDisplay: { photo: false, coveredMembers: true, programs: true, distributionDates: true, distributionLocations: true, beneficiarySince: true },
      messagingPaused: false, monthlyBudgetUsd: null, warnPercent: 80, hourlyCap: 200, helpline: '',
    });
  });
  it('keeps other keys and rejects bad values', () => {
    expect(CountryReachSettingsSchema.parse({ other: 1 })).toMatchObject({ other: 1 });
    expect(CountryReachSettingsSchema.safeParse({ quietStart: '25:00' }).success).toBe(false);
  });
});
