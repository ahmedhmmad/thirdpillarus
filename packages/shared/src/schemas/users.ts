import { z } from 'zod';
import { PERMISSIONS, ROLES } from '../permissions';
import { reasonSchema, uuidSchema } from './common';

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
  reason: reasonSchema,
});
export type GrantRoleInput = z.output<typeof GrantRoleSchema>;

export const RevokeRoleSchema = z.object({ reason: reasonSchema });
export type RevokeRoleInput = z.output<typeof RevokeRoleSchema>;

export const OverrideSchema = z.object({
  countryId: uuidSchema,
  permission: z.enum(PERMISSIONS),
  effect: z.enum(['grant', 'revoke']),
  reason: reasonSchema,
});
export type OverrideInput = z.output<typeof OverrideSchema>;

export const DeactivateSchema = z.object({ reason: reasonSchema });
export type DeactivateInput = z.output<typeof DeactivateSchema>;
