import { defaultPermissions, ROLES, type PermissionName } from '@bms/shared';
import { describe, expect, it } from 'vitest';
import { canAnswerReplies, canDecideHomes } from './me';

const WRITERS = ['system_admin', 'country_manager', 'case_worker'];

describe('who may answer a family and decide a possible same home', () => {
  it.each([['answer', canAnswerReplies], ['decide', canDecideHomes]] as const)('%s: System Admin, Country Manager and Case Worker, not View Only', (_, can) => {
    expect(ROLES.filter((r) => can(defaultPermissions([r])))).toEqual(WRITERS);
  });

  it('a write permission without beneficiaries is not enough', () => {
    const perms: PermissionName[] = ['records', 'records_edit', 'messages', 'approve_applications'];
    expect([canAnswerReplies(perms), canDecideHomes(perms)]).toEqual([false, false]);
  });
});
