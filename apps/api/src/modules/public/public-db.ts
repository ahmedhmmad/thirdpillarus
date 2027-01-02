import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { FormOverrides } from '@bms/shared';
import type { DB } from '../../platform/db';

export const PUBLIC_DB = Symbol('BMS_PUBLIC_DB');

/** The card, as app.public_digital_id returns it (a public view: see migration 0061). */
export interface PublicCard {
  household: { refCode: string | null; displayName: string; size: number; country: { code: string; nameAr: string; nameEn: string } };
  holder: { name: string; nameAr?: string; nameEn?: string; role: string };
  members?: Array<{ nameAr?: string; nameEn?: string }>;
  programs?: Array<{ nameAr: string; nameEn: string }>;
  beneficiarySince?: string;
  photoKey?: string;
  nextDistributions: Array<{ name: string; date?: string; start?: string; end?: string; location?: { name: string; address: string } }>;
}

export interface WakalahShown { version: string; ar: string; en: string }

/** What the application page needs to start (app.public_apply_config). */
export interface ApplyConfigRow {
  countryId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  phoneCode: string;
  currency: string;
  familyEmailAllowed: boolean;
  applicationsOpen: boolean;
  pausedMessage: { ar: string; en: string };
  formLanguage: 'ar' | 'en';
  gazaArrival: boolean;
  displacedHousing: boolean;
  /** settings.helpline, null when none is set. */
  helpline: string | null;
  turnstileSiteKey: string | null;
  /** The wakalah wording in use: its version and the statement the form shows. */
  wakalah: WakalahShown;
}

/** app.public_draft_get: the draft's state, and its payload while it is live. */
export type DraftRead =
  | { state: 'ok'; payload: Record<string, unknown>; lastSavedAt: string; formVersion?: number | null }
  | { state: 'expired' | 'gone' }
  | { state: 'submitted'; submitKey: string | null; householdIds: string[] };

/** app.public_invitation_open: what a link is, without ever saying more than the family may know. */
export type InvitationOpen =
  | { state: 'unknown' }
  | { state: 'replaced' }
  | { state: 'expired' }
  | { state: 'submitted' }
  | { state: 'ok'; countryId: string; countryCode: string; name: string; phone: string | null; email: string | null; language: 'ar' | 'en'; draftId: string | null; lastStep: number | null };

/** app.public_upload_link (0125). The ids stay on the server. */
export type UploadLinkOpen =
  | { state: 'unknown' }
  | { state: 'expired' | 'paused'; language: 'ar' | 'en'; helpline: string | null }
  | {
    state: 'ok'; countryId: string; householdId: string; language: 'ar' | 'en'; helpline: string | null;
    documents: Array<{ id: string; personId: string; documentTypeId: string; name: { ar: string; en: string }; person: { ar: string; en: string } }>;
  };

/** app.public_draft_save: what became of the write. */
export type DraftWrite = { state: 'saved'; id: string } | { state: 'expired' | 'gone' | 'submitted' };

/**
 * The anonymous pool. It connects as `app_public`, a role with no table privilege, and this class is the only code that uses it:
 * it calls definer functions and nothing else (see db/migrations/0061_public_digital_id.sql).
 */
@Injectable()
export class PublicDb implements OnModuleDestroy {
  constructor(@Inject(PUBLIC_DB) private readonly db: Kysely<DB>) {}

  /** The card for a token hash (hex), or null for an unknown, revoked or wrong-kind token. One lookup either way. */
  async card(tokenHashHex: string): Promise<PublicCard | null> {
    const r = await sql<{ r: PublicCard | null }>`select app.public_digital_id(decode(${tokenHashHex}, 'hex')) as r`.execute(this.db);
    return r.rows[0]?.r ?? null;
  }

  /** The country behind a public application link, or null for an unknown code. */
  async applyConfig(code: string): Promise<ApplyConfigRow | null> {
    const r = await sql<{ r: ApplyConfigRow | null }>`select app.public_apply_config(${code}) as r`.execute(this.db);
    return r.rows[0]?.r ?? null;
  }

  /** The form settings of a country: the published version, or that published or archived version by number. Null: unknown country or version. */
  async form(code: string, version?: number): Promise<{ version: number | null; overrides: FormOverrides } | null> {
    const r = await sql<{ r: { version: number | null; overrides: FormOverrides } | null }>`select app.public_form(${code}, ${version ?? null}::int) as r`.execute(this.db);
    return r.rows[0]?.r ?? null;
  }

  async draftGet(id: string, countryId: string): Promise<DraftRead> {
    const r = await sql<{ r: DraftRead }>`select app.public_draft_get(${id}::uuid, ${countryId}::uuid) as r`.execute(this.db);
    return r.rows[0]!.r;
  }

  /** A null id starts a draft, with the form version the page loaded (an existing draft keeps its own). The payload holds sealed ID numbers only. */
  async draftSave(id: string | null, countryId: string, payload: Record<string, unknown>, formVersion: number | null = null): Promise<DraftWrite> {
    const r = await sql<{ r: DraftWrite }>`select app.public_draft_save(${id}::uuid, ${countryId}::uuid, ${JSON.stringify(payload)}::jsonb, ${formVersion}::int) as r`.execute(this.db);
    return r.rows[0]!.r;
  }

  /** The link behind a token hash (hex). `ok` records the visit. */
  async invitationOpen(tokenHashHex: string): Promise<InvitationOpen> {
    const r = await sql<{ r: InvitationOpen }>`select app.public_invitation_open(decode(${tokenHashHex}, 'hex')) as r`.execute(this.db);
    return r.rows[0]!.r;
  }

  /** Records a visit (opened_count, `opened`), after the request passed its limits and the country's applications are open. */
  async invitationVisit(tokenHashHex: string): Promise<void> {
    await sql`select app.public_invitation_visit(decode(${tokenHashHex}, 'hex'))`.execute(this.db);
  }

  /** Points the link at a new draft if it still points at `old`; returns the draft it points at afterwards. */
  async invitationAttachDraft(tokenHashHex: string, draftId: string, old: string | null): Promise<string | null> {
    const r = await sql<{ r: string | null }>`select app.public_invitation_attach_draft(decode(${tokenHashHex}, 'hex'), ${draftId}::uuid, ${old}::uuid) as r`.execute(this.db);
    return r.rows[0]?.r ?? null;
  }

  /** A saved draft moves its invitation (if any) to started. */
  async invitationProgress(draftId: string, step: number): Promise<void> {
    await sql`select app.public_invitation_progress(${draftId}::uuid, ${step}::integer)`.execute(this.db);
  }

  /** The upload page behind a token hash (hex). */
  async uploadLink(tokenHashHex: string): Promise<UploadLinkOpen> {
    const r = await sql<{ r: UploadLinkOpen }>`select app.public_upload_link(decode(${tokenHashHex}, 'hex')) as r`.execute(this.db);
    return r.rows[0]!.r;
  }

  /** The email behind an unsubscribe code's hash (hex); `stop` stops its address (0127). */
  async emailStop(tokenHashHex: string, stop: boolean): Promise<{ state: 'unknown' } | { state: 'ok'; language: 'ar' | 'en'; stopped: boolean }> {
    const r = await sql<{ r: { state: 'unknown' } | { state: 'ok'; language: 'ar' | 'en'; stopped: boolean } }>`select app.public_email_stop(decode(${tokenHashHex}, 'hex'), ${stop}::boolean) as r`.execute(this.db);
    return r.rows[0]!.r;
  }

  /** Counts one hit on a hashed key; 0 while within the limit, else the seconds to wait. */
  async rateHit(keyHex: string, windowSeconds: number, limit: number): Promise<number> {
    const r = await sql<{ r: number }>`select app.public_rate_hit(${keyHex}, ${windowSeconds}::integer, ${limit}::integer) as r`.execute(this.db);
    return Number(r.rows[0]?.r ?? 0);
  }

  async onModuleDestroy(): Promise<void> {
    await this.db.destroy();
  }
}
