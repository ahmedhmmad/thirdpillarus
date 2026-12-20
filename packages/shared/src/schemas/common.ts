import { z } from 'zod';

export const DEFAULT_PAGE_LIMIT = 50;
export const MAX_PAGE_LIMIT = 200;

/** `?cursor=&limit=`: limit defaults to 50 and is clamped to 200 (never an error). */
export const PageQuerySchema = z.object({
  cursor: z.string().min(1).max(200).optional(),
  limit: z.preprocess(
    (v) => {
      if (v === undefined || v === '') return DEFAULT_PAGE_LIMIT;
      const n = Number(v);
      if (!Number.isFinite(n)) return v;
      return Math.min(MAX_PAGE_LIMIT, Math.max(1, Math.trunc(n)));
    },
    z.number().int().min(1).max(MAX_PAGE_LIMIT),
  ),
});
export type PageQuery = z.output<typeof PageQuerySchema>;

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export const reasonSchema = z.string().trim().min(1, 'a reason is required').max(1000);
/** A reason the user may leave out: empty or blank counts as none. */
export const optionalReasonSchema = z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), reasonSchema.optional());
export const uuidSchema = z.string().uuid();
