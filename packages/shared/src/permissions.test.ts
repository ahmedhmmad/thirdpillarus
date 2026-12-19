import { describe, expect, it } from 'vitest';
import { LOCKED, PERMISSIONS, ROLE_PERMISSIONS } from './permissions';

describe('partners permission', () => {
  it('exists, held by system_admin and country_manager only, not locked', () => {
    expect(PERMISSIONS).toContain('partners');
    expect(ROLE_PERMISSIONS.system_admin).toContain('partners');
    expect(ROLE_PERMISSIONS.country_manager).toContain('partners');
    for (const r of ['case_worker', 'finance', 'intake_only', 'view_only', 'sharia_reviewer'] as const) expect(ROLE_PERMISSIONS[r]).not.toContain('partners');
    expect(LOCKED.partners).toBeUndefined();
  });
});

describe('Phase 4b permissions', () => {
  it('invitations: Intake Only, Case Worker, Country Manager and System Admin; not locked', () => {
    expect(PERMISSIONS).toContain('invitations');
    for (const r of ['intake_only', 'case_worker', 'country_manager', 'system_admin'] as const) expect(ROLE_PERMISSIONS[r]).toContain('invitations');
    for (const r of ['finance', 'view_only', 'sharia_reviewer'] as const) expect(ROLE_PERMISSIONS[r]).not.toContain('invitations');
    expect(LOCKED.invitations).toBeUndefined();
  });
  it('messaging_settings and consent_migration are System Admin only and locked to it', () => {
    for (const p of ['messaging_settings', 'consent_migration'] as const) {
      expect(PERMISSIONS).toContain(p);
      expect(LOCKED[p]).toEqual(['system_admin']);
      for (const r of ['country_manager', 'finance', 'case_worker', 'intake_only', 'view_only', 'sharia_reviewer'] as const) expect(ROLE_PERMISSIONS[r]).not.toContain(p);
      expect(ROLE_PERMISSIONS.system_admin).toContain(p);
    }
  });
});
