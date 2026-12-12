import { generateTemporaryPassword, TemporaryPasswordSchema } from '@bms/shared';

/** A strong temporary password that meets the Cognito pool policy, from crypto.getRandomValues. */
export const newTemporaryPassword = (): string => generateTemporaryPassword(16, (a) => globalThis.crypto.getRandomValues(a as never) as never);

/** Whether the pool policy (mirrored in TemporaryPasswordSchema) accepts the password. */
export const isPolicyPassword = (p: string): boolean => TemporaryPasswordSchema.safeParse(p).success;
