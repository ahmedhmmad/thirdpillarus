import { z } from 'zod';
import { IsoDateSchema } from './families';
import { reasonSchema, uuidSchema } from './common';
import { NOT_NOW_REASONS, type FitExtras } from './program-fit';
import { ZAKAT_OUTCOMES } from './zakat';

export const DENY_REASONS = ['criteria', 'duplicate', 'unverified', 'moved', 'other'] as const;
export const REVIEW_KINDS = ['application', 'safeguarding_visit', 'missing_documents', 'zakat_review', 'message_problem', 'reply', 'outside_aid', 'program_suggestion', 'application_needed'] as const;
export type DenyReason = (typeof DENY_REASONS)[number];
export type ReviewKind = (typeof REVIEW_KINDS)[number];

const MeetingSchema = z.object({ date: IsoDateSchema, method: z.enum(['in_person', 'video']) });
/** May be empty only when program fit was sent with no program confirmed or waitlisted; the API checks that. */
const programIds = z.array(uuidSchema).max(100);
const comment = z.string().trim().max(2000).optional();

export const ReviewDecisionSchema = z
  .discriminatedUnion('decision', [
    z.object({ decision: z.literal('approve'), programIds, meeting: MeetingSchema, comment }),
    z.object({ decision: z.literal('waiting_list'), programIds, meeting: MeetingSchema, comment }),
    z.object({ decision: z.literal('deny'), reason: z.enum(DENY_REASONS), comment }),
  ])
  .superRefine((v, ctx) => {
    if (v.decision === 'deny' && v.reason === 'other' && !v.comment) {
      ctx.addIssue({ code: 'custom', path: ['comment'], message: 'a comment is required when the reason is other' });
    }
  });
export type ReviewDecisionInput = z.output<typeof ReviewDecisionSchema>;

/** Deciding a Program suggestion: into the program, on its waiting list, or no (with the reasons of program fit's "Not now"). */
export const SuggestionDecisionSchema = z
  .discriminatedUnion('decision', [
    z.object({ decision: z.literal('approve') }),
    z.object({ decision: z.literal('waiting_list') }),
    z.object({ decision: z.literal('deny'), reason: z.enum(NOT_NOW_REASONS), comment }),
  ])
  .superRefine((v, ctx) => {
    if (v.decision === 'deny' && v.reason === 'other' && !v.comment) {
      ctx.addIssue({ code: 'custom', path: ['comment'], message: 'a comment is required when the reason is other' });
    }
  });
export type SuggestionDecisionInput = z.output<typeof SuggestionDecisionSchema>;

/** Staff note on the profile that a person needs their own application (it is never guessed from age). */
export const ApplicationNeededSchema = z.object({ personId: uuidSchema, note: z.string().trim().max(500).optional() }).strict();
export type ApplicationNeededInput = z.output<typeof ApplicationNeededSchema>;

/** A call to a family on a message_problem ("Call needed") item: reached closes it. The note is private: never in a message or an audit entry. */
export const CallLogSchema = z.object({ reached: z.boolean(), note: z.string().trim().max(500).optional() }).strict();
export type CallLogInput = z.output<typeof CallLogSchema>;

export const SafeguardingSchema = z
  .object({ visitedOn: IsoDateSchema, outcome: z.enum(['no_concerns', 'concerns']), comment })
  .refine((v) => v.outcome !== 'concerns' || (v.comment !== undefined && v.comment.length > 0), {
    path: ['comment'],
    message: 'a comment is required when there are concerns',
  });
export type SafeguardingInput = z.output<typeof SafeguardingSchema>;

export const ZakatReviewSchema = z.object({
  outcome: z.enum(ZAKAT_OUTCOMES).exclude(['needs_review']),
  reason: reasonSchema,
});
export type ZakatReviewInput = z.output<typeof ZakatReviewSchema>;

/** Query of GET /api/review. `view` defaults to open; `mine` keeps the items assigned to me or on households I am case worker of. */
export const ReviewListQuerySchema = z.object({
  view: z.enum(['open', 'done']).default('open'),
  kind: z.enum(REVIEW_KINDS).optional(),
  mine: z.enum(['true', 'false']).optional(),
  /** ISO timestamp: open items created at or after it, done items decided at or after it. */
  since: z.string().datetime({ offset: true }).optional(),
  /** ISO timestamp, exclusive: the other end of `since`. */
  until: z.string().datetime({ offset: true }).optional(),
});
export type ReviewListQuery = z.output<typeof ReviewListQuerySchema>;

/** On outside_aid items: the last review and the next one's due date (days from today, negative once past), and what the family receives now (null without `records`). */
export interface OutsideAidReview { reviewedOn: string | null; dueOn: string; days: number; current: Array<{ organisation: string; aidType: string }> | null }

/** On program_suggestion items: the program, and whether what it asks on approval (children, cash details) is already saved at program fit. */
export interface SuggestedProgram { id: string; nameEn: string; nameAr: string; extras: FitExtras; ready: boolean }

/** On message_problem items: the calls made so far, newest first (`note` null without `records`). */
export interface CallLog { id: string; at: string; by: { nameAr: string | null; nameEn: string | null } | null; reached: boolean; note: string | null }

/** On message_problem items: the family's next scheduled distribution, still to collect; what the caller tells them. */
export interface NextDistribution { title: string; date: string; startTime: string | null; endTime: string | null; lateUntil: string | null; place: string; address: string }

/** GET /api/review/counts: open items per kind (only the kinds the caller may see); `same_home` counts possible-same-home pairs. */
export interface ReviewCounts { total: number; kinds: Partial<Record<ReviewKind | 'same_home', number>> }

/** GET /api/review/done-counts: decided items in the period; the outcomes count applications and program suggestions, `total` every kind the caller may see. */
export interface ReviewDoneCounts { total: number; approve: number; waiting_list: number; deny: number }
