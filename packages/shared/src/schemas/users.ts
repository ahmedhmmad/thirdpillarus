import { z } from 'zod';
import { PERMISSIONS, ROLES } from '../permissions';
import { optionalReasonSchema, uuidSchema } from './common';

export const InviteUserSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  nameEn: z.string().trim().min(1).max(200),
  nameAr: z.string().trim().min(1).max(200).optional(),
  locale: z.enum(['ar', 'en']).default('ar'),
});
export type InviteUserInput = z.output<typeof InviteUserSchema>;

export const GrantRoleSchema = z.object({
  countryId: uuidSchema,
  role: z.enum(ROLES),
  reason: optionalReasonSchema,
});
export type GrantRoleInput = z.output<typeof GrantRoleSchema>;

export const RevokeRoleSchema = z.object({ reason: optionalReasonSchema });
export type RevokeRoleInput = z.output<typeof RevokeRoleSchema>;

export const OverrideSchema = z.object({
  countryId: uuidSchema,
  permission: z.enum(PERMISSIONS),
  effect: z.enum(['grant', 'revoke']),
  reason: optionalReasonSchema,
});
export type OverrideInput = z.output<typeof OverrideSchema>;

/** System Admin in every country for an existing user. */
export const GrantSystemAdminSchema = z.object({ reason: optionalReasonSchema });
export type GrantSystemAdminInput = z.output<typeof GrantSystemAdminSchema>;

export const DeactivateSchema = z.object({ reason: optionalReasonSchema });
export type DeactivateInput = z.output<typeof DeactivateSchema>;

/**
 * Direct creation by an admin: the invite fields, the role grants, and a temporary password. The password is only
 * checked for type and length here; the pool policy (TemporaryPasswordSchema) is applied by the API so a weak one
 * answers 422 `weak_password`.
 */
export const CreateUserSchema = InviteUserSchema.extend({
  roles: z.array(z.object({ countryId: uuidSchema, role: z.enum(ROLES) })).min(0).max(50),
  /** System Admin in every country, on top of any per-country roles. */
  systemAdmin: z.boolean().default(false),
  temporaryPassword: z.string().max(1024),
}).refine((v) => v.roles.length > 0 || v.systemAdmin, {
  path: ['roles'],
  message: 'Choose at least one role, or make the person a System Admin.',
});
export type CreateUserInput = z.output<typeof CreateUserSchema>;

/** The signed-in person's own editable profile fields. Strict: email, id and anything else is refused, not ignored. */
export const UpdateMeSchema = z
  .object({
    nameEn: z.string().trim().min(1).max(200).optional(),
    nameAr: z.string().trim().min(1).max(200).nullable().optional(),
    locale: z.enum(['ar', 'en']).optional(),
  })
  .strict()
  .refine((v) => v.nameEn !== undefined || v.nameAr !== undefined || v.locale !== undefined, {
    message: 'Send at least one of nameEn, nameAr or locale.',
  });
export type UpdateMeInput = z.output<typeof UpdateMeSchema>;
