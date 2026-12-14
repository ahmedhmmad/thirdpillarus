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
