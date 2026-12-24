import { z } from 'zod';
import { PERMISSIONS, ROLES } from '../permissions';
import { optionalReasonSchema, uuidSchema } from './common';

/** The admin has seen "This person could register, approve and pay a family alone." and saves anyway; it is logged. */
const confirmDutiesSchema = z.boolean().optional();

const roleGrantSchema = z.object({ countryId: uuidSchema, role: z.enum(ROLES) });

export const InviteUserSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  nameEn: z.string().trim().min(1).max(200),
  nameAr: z.string().trim().min(1).max(200).optional(),
  locale: z.enum(['ar', 'en']).default('ar'),
  /** Given together with the invitation. A holder of `staff_accounts` must send at least one (422 `staff_role_required`). */
  roles: z.array(roleGrantSchema).max(50).optional(),
  confirmDuties: confirmDutiesSchema,
});
export type InviteUserInput = z.output<typeof InviteUserSchema>;

const countryAccessSchema = z.object({
  countryId: uuidSchema,
  roles: z.array(z.enum(ROLES)).min(1).max(ROLES.length),
  permissions: z.array(z.enum(PERMISSIONS)).max(PERMISSIONS.length),
}).strict();
/**
 * Everything one person may do (the Edit user form): their role or roles and their ticked permissions per country. It replaces
 * what they had: a country left out loses its roles. System Admin in one country means System Admin in all of them.
 */
export const UserAccessSchema = z.object({
  access: z.array(countryAccessSchema).min(1).max(50).refine((a) => new Set(a.map((x) => x.countryId)).size === a.length, { message: 'Send each country once.' }),
  /** What the form showed when it was opened. When the person has changed since, the save is refused (`access_changed`). */
  opened: z.array(countryAccessSchema).max(50).optional(),
  confirmDuties: confirmDutiesSchema,
  reason: optionalReasonSchema,
}).strict();
export type UserAccessInput = z.output<typeof UserAccessSchema>;

export const GrantRoleSchema = z.object({
  countryId: uuidSchema,
  role: z.enum(ROLES),
  confirmDuties: confirmDutiesSchema,
  reason: optionalReasonSchema,
});
export type GrantRoleInput = z.output<typeof GrantRoleSchema>;

export const RevokeRoleSchema = z.object({ reason: optionalReasonSchema });
export type RevokeRoleInput = z.output<typeof RevokeRoleSchema>;

export const OverrideSchema = z.object({
  countryId: uuidSchema,
  permission: z.enum(PERMISSIONS),
  effect: z.enum(['grant', 'revoke']),
  confirmDuties: confirmDutiesSchema,
  reason: optionalReasonSchema,
});
export type OverrideInput = z.output<typeof OverrideSchema>;

/** System Admin in every country for an existing user. */
export const GrantSystemAdminSchema = z.object({ confirmDuties: confirmDutiesSchema, reason: optionalReasonSchema });
export type GrantSystemAdminInput = z.output<typeof GrantSystemAdminSchema>;

/** `confirmFamilies`: the admin has seen how many families this person is the case worker of, and deactivates anyway. */
export const DeactivateSchema = z.object({ reason: optionalReasonSchema, confirmFamilies: z.boolean().optional() });
export type DeactivateInput = z.output<typeof DeactivateSchema>;

/** `opened`: the access the admin was shown. The person gets back exactly that, or the request is refused (`access_changed`). */
export const ReactivateSchema = z.object({ opened: z.array(countryAccessSchema).max(50), reason: optionalReasonSchema }).strict();
export type ReactivateInput = z.output<typeof ReactivateSchema>;

/**
 * Direct creation by an admin: the invite fields, the role grants, and a temporary password. The password is only
 * checked for type and length here; the pool policy (TemporaryPasswordSchema) is applied by the API so a weak one
 * answers 422 `weak_password`.
 */
export const CreateUserSchema = InviteUserSchema.extend({
  roles: z.array(roleGrantSchema).min(0).max(50),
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
