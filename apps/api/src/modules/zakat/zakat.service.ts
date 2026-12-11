import { Inject, Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { Answers, Assessment, ZakatOutcome } from '@bms/shared';
import type { DB } from '../../platform/db';
import type { RequestCtx } from '../../platform/tx';
import { AssessmentsService, type ChangeKind } from './assessments.service';
import { SettingsService, type SettingsRow } from './settings.service';

/** What families (intake, import, edits) and the worker's daily recheck call. */
@Injectable()
export class ZakatService {
  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(AssessmentsService) private readonly assessments: AssessmentsService,
  ) {}

  /** The country's own newest version if it has one, else the newest global version, else null. */
  currentSettings(tx: Kysely<DB>, countryId: string | null): Promise<SettingsRow | null> {
    return this.settings.currentSettings(tx, countryId);
  }

  /**
   * Assesses the person, closes their open determination and opens a new one. A needs_review result opens a zakat_review item (once per person). Re-assesses the children who follow an adult whose determination changed.
   */
  assess(tx: Kysely<DB>, ctx: RequestCtx, personId: string, answers: Answers, kind: ChangeKind, detail?: string): Promise<Assessment> {
    return this.assessments.assess(tx, ctx, personId, answers, kind, detail);
  }

  /** A reviewer's decision as a staff reassessment (valid_to from the settings' reassess months). Used by the review queue. */
  decideReview(tx: Kysely<DB>, ctx: RequestCtx, personId: string, outcome: Exclude<ZakatOutcome, 'needs_review'>, reason: string) {
    return this.assessments.decideReview(tx, ctx, personId, outcome, reason);
  }
}
