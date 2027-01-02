import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import {
  HOUSEHOLD_FIELDS, asksCash, asksChildren, evaluate, fitExtrasOf,
  type Condition, type FitDecision, type FitProgram, type FitReason, type NotNowReason, type ProgramFit, type SaveProgramFitInput,
} from '@bms/shared';
import type { DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';
import { OutsideAidService } from './outside-aid.service';
import { programMatches } from './program-matches';
import { householdRuleFacts } from './tagging';

type Tx = Kysely<DB>;

const APPROVED = ['active', 'active_imported'];
const OPS: Record<string, [string, string]> = {
  is: ['is', 'هو'], includes: ['includes', 'يشمل'], does_not_include: ['does not include', 'لا يشمل'],
  is_one_of: ['is one of', 'أحد'], at_most: ['is at most', 'على الأكثر'], more_than: ['is more than', 'أكثر من'],
};
const NO_RULES: FitReason = { textEn: 'No eligibility rules: open to every household', textAr: 'لا توجد قواعد أهلية: متاح لكل أسرة', met: true };
const BY_HAND: FitReason = { textEn: 'Added by staff; the rules did not suggest it', textAr: 'أضافه الموظف؛ لم تقترحه القواعد', met: true };

interface ProgramRow { id: string; code: string; name_en: string; name_ar: string; rules: Condition[] | null; choose_children: boolean; choose_any_member: boolean; extra_cash_details: boolean; one_off: boolean }
interface DecisionRow { program_id: string; decision: FitDecision; reason: NotNowReason | null; reason_text: string | null; extra: { purpose?: string; amount?: string }; child_person_ids: string[]; added_by_hand: boolean; submitted_at: Date | null }
type Enrolment = NonNullable<FitProgram['enrolment']>;
interface Suggestion { program: ProgramRow; strength: FitProgram['strength']; reasons: FitReason[] }

const extrasOf = (p: ProgramRow) => fitExtrasOf({ chooseChildren: p.choose_children, extraCashDetails: p.extra_cash_details });
const notFound = () => new NotFoundException({
  error: 'household_not_found', message: 'This household is not in your countries. Check the family, or ask a Country Manager if it should be listed.',
});
const fitError = (error: string, message: string, params?: Record<string, unknown>) => new BadRequestException({ error, message, ...(params ? { params } : {}) });

/**
 * Program fit: suggestions are computed on read from program_rules and never stored, and they never enrol anyone (ruling C11).
 * Strong = every condition met; Possible = none failed and at least one unknown (a ?); Available = no rules, or added by hand.
 * A program whose rules fail is not suggested; staff may still add it by hand. Decisions are saved per program; "Send for
 * approval" (submit) needs a decision on every suggested program, and the approval then enrols the confirmed and waitlisted ones.
 * For an approved family the page is where a match recorded by the nightly job, or a program without rules, is put forward (Needs review
 * decides) or told "Not now".
 */
@Injectable()
export class ProgramFitService {
  constructor(@Inject(OutsideAidService) private readonly aid: OutsideAidService) {}

  async get(ctx: RequestCtx, countryId: string, householdId: string): Promise<ProgramFit> {
    const fit = await withTx(ctx, async (tx) => {
      const hh = await this.household(tx, countryId, householdId, false);
      const { suggested, programs } = await this.suggestions(tx, ctx, countryId, householdId);
      const decisions = await this.decisions(tx, householdId);
      const enrolments = await this.enrolments(tx, householdId);
      const openSuggestions = await this.openSuggestions(tx, householdId, hh.status);
      const decidable = await this.decidable(tx, householdId, hh.status, suggested, enrolments, openSuggestions);
      // An answer from before the approval was carried out then: only a "Not now" still speaks for a program that can be decided again.
      const answer = (id: string) => { const d = decisions.get(id); return d && decidable.includes(id) && d.decision !== 'not_now' ? undefined : d; };
      const names = await this.tagNames(tx);
      const snap = (await sql<{ family_type: string | null; governorate: string | null; housing: string | null; members: number }>`
        select family_type, address ->> 'governorate' as governorate, housing ->> 'type' as housing,
          (select count(*)::int from persons p where p.household_id = h.id and not p.deceased) as members
        from households h where h.id = ${householdId}::uuid`.execute(tx)).rows[0]!;
      const tagKeys = (await sql<{ key: string }>`
        select distinct t.key, t.sort_order from person_tags pt join tags t on t.id = pt.tag_id join persons p on p.id = pt.person_id
        where p.household_id = ${householdId}::uuid and not p.deceased order by t.sort_order`.execute(tx)).rows.map((r) => r.key);

      const list: FitProgram[] = [];
      const listed = new Set<string>();
      for (const s of suggested) {
        listed.add(s.program.id);
        list.push(this.shape(s.program, s.strength, s.reasons, false, answer(s.program.id), enrolments.get(s.program.id)));
      }
      for (const d of decisions.values()) {
        if (listed.has(d.program_id)) continue;
        const p = programs.get(d.program_id);
        if (!p) continue;
        listed.add(p.id);
        list.push(this.shape(p, 'available', [BY_HAND], true, d, enrolments.get(p.id)));
      }
      // Waited for since before the rules changed, or put there without program fit: listed too, so its details can be filled in.
      if (APPROVED.includes(hh.status)) {
        for (const id of this.waitingForDetails(programs, enrolments)) {
          if (listed.has(id)) continue;
          listed.add(id);
          list.push(this.shape(programs.get(id)!, 'available', [BY_HAND], true, undefined, 'waiting_list'));
        }
      }
      const people = await this.peopleIn(tx, householdId);
      const person = (c: (typeof people)[number]) => ({ personId: c.id, nameEn: c.name_en, nameAr: c.name_ar, ageYears: c.age });
      const submitted = [...decisions.values()].find((d) => d.submitted_at)?.submitted_at ?? null;
      return {
        householdId, householdStatus: hh.status, submittedAt: submitted ? submitted.toISOString() : null,
        snapshot: {
          familyType: snap.family_type, memberCount: snap.members, governorate: snap.governorate, housing: snap.housing,
          tags: tagKeys.map((key) => ({ key, nameEn: names.get(key)?.[0] ?? key, nameAr: names.get(key)?.[1] ?? key })),
        },
        programs: list,
        others: [...programs.values()].filter((p) => !listed.has(p.id)).map((p) => ({ programId: p.id, nameEn: p.name_en, nameAr: p.name_ar })),
        openSuggestions,
        decidable,
        orphanChildren: people.filter((c) => c.orphan).map(person),
        members: people.map(person),
      };
    });
    const outsideAid = (await this.aid.list(ctx, countryId, householdId)).items;
    return { ...fit, outsideAid };
  }

  /**
   * Replaces the household's decisions with the list sent (a program left out is open again). Any change takes back "Send for approval".
   * For an approved family only three kinds of program can be saved, and its other decisions stay as they are: one with an open suggestion
   * (only Confirm with what it asks: the suggestion itself is decided in Needs review), one it waits for that asks for children or cash
   * details (only Confirm with them: an approver enrols it under By program), and one that can be put forward (see `decidable`).
   * There Confirm opens the suggestion for an approver, and "Not now" keeps the program from being suggested until it is taken back (left out).
   */
  async save(ctx: RequestCtx, countryId: string, householdId: string, input: SaveProgramFitInput): Promise<ProgramFit> {
    await withTx(ctx, async (tx) => {
      const hh = await this.household(tx, countryId, householdId, true, true);
      const only = hh.status === 'pending_review' ? null : await this.openSuggestions(tx, householdId, hh.status);
      const { suggested, programs } = await this.suggestions(tx, ctx, countryId, householdId);
      const enrolments = await this.enrolments(tx, householdId);
      const decidable = await this.decidable(tx, householdId, hh.status, suggested, enrolments, only ?? []);
      if (only) {
        if (!APPROVED.includes(hh.status)) throw this.closed(hh.status);
        const waiting = this.waitingForDetails(programs, enrolments);
        const allowed = (d: { programId: string; decision: FitDecision }) => ([...only, ...waiting].includes(d.programId) ? d.decision === 'confirm' : decidable.includes(d.programId) && d.decision !== 'waitlist');
        if ((only.length + decidable.length === 0 && !(waiting.length && input.decisions.length)) || !input.decisions.every(allowed)) throw this.notOpen();
      }
      const suggestedIds = new Set(suggested.map((s) => s.program.id));
      const people = await this.peopleIn(tx, householdId);
      for (const d of input.decisions) {
        const p = programs.get(d.programId);
        if (!p) {
          throw fitError('program_fit_program_unavailable', 'This program is not active in this country. Reload the page; a System Admin can switch the program on for this country.', { programId: d.programId });
        }
        const extras = extrasOf(p);
        if (d.decision === 'confirm' && asksCash(extras) && !d.extra) {
          throw fitError('program_fit_cash_details', 'Confirming General Cash needs what the cash is for and the amount requested. Fill both in, then save.', { program: p.name_en });
        }
        if (d.decision === 'confirm' && asksChildren(extras)) {
          const kids = d.childPersonIds ?? [];
          const offered = new Set(people.filter((c) => p.choose_any_member || c.orphan).map((c) => c.id));
          if (kids.length === 0 || kids.some((k) => !offered.has(k))) {
            if (p.choose_any_member) {
              throw fitError('program_fit_any_member', `Confirming ${p.name_en} needs at least one living member of this family. Choose the people to put forward; if someone is missing, a staff member who can edit records can add them on the family profile.`, { program: p.name_en });
            }
            throw fitError('program_fit_children', `Confirming ${p.name_en} needs at least one child under 18 with the Orphan tag. Choose the children to put forward; if a child is missing, check their father's status on the profile.`, { program: p.name_en });
          }
        }
      }
      await sql`delete from program_fit_decisions where household_id = ${householdId}::uuid
        and not (program_id = any (${input.decisions.map((d) => d.programId)}::uuid[]))
        and (${only === null}::boolean or program_id = any (${only ?? []}::uuid[]) or (decision = 'not_now' and program_id = any (${decidable}::uuid[])))`.execute(tx);
      // A changed answer was not sent, on an approved family too: if its approval is undone the same day, it must be sent again first.
      for (const d of input.decisions) {
        const extras = extrasOf(programs.get(d.programId)!);
        const extra = d.decision === 'confirm' && asksCash(extras) ? d.extra ?? {} : {};
        const kids = d.decision === 'confirm' && asksChildren(extras) ? d.childPersonIds ?? [] : [];
        const reason = d.decision === 'not_now' ? d.reason ?? null : null;
        const reasonText = reason === 'other' ? d.reasonText || null : null;
        await sql`
          insert into program_fit_decisions (household_id, program_id, country_id, decision, reason, reason_text, extra, child_person_ids, added_by_hand)
          values (${householdId}::uuid, ${d.programId}::uuid, ${countryId}::uuid, ${d.decision}, ${reason}, ${reasonText}, ${JSON.stringify(extra)}::jsonb,
            ${kids}::uuid[], ${!suggestedIds.has(d.programId)})
          on conflict (household_id, program_id) do update set decision = excluded.decision, reason = excluded.reason, reason_text = excluded.reason_text,
            extra = excluded.extra, child_person_ids = excluded.child_person_ids, added_by_hand = excluded.added_by_hand,
            decided_by = app.setting_uuid('app.user_id'), decided_at = now(), submitted_at = null
          where (program_fit_decisions.decision, program_fit_decisions.reason, program_fit_decisions.reason_text, program_fit_decisions.extra,
                 program_fit_decisions.child_person_ids, program_fit_decisions.added_by_hand)
            is distinct from (excluded.decision, excluded.reason, excluded.reason_text, excluded.extra, excluded.child_person_ids, excluded.added_by_hand)`.execute(tx);
      }
      for (const d of input.decisions) {
        if (d.decision !== 'confirm' || !decidable.includes(d.programId)) continue;
        await sql`insert into review_items (country_id, kind, household_id, program_id) values (${countryId}::uuid, 'program_suggestion', ${householdId}::uuid, ${d.programId}::uuid) on conflict do nothing`.execute(tx);
      }
      if (!only) await sql`update program_fit_decisions set submitted_at = null where household_id = ${householdId}::uuid and submitted_at is not null`.execute(tx);
    });
    return this.get(ctx, countryId, householdId);
  }

  /** "Send for approval": every suggested program has a decision. With none confirmed or waitlisted, approval adds the family with no enrolments. */
  async submit(ctx: RequestCtx, countryId: string, householdId: string, lang: 'ar' | 'en' = 'en'): Promise<ProgramFit> {
    await withTx(ctx, async (tx) => {
      await this.household(tx, countryId, householdId, true);
      const { suggested } = await this.suggestions(tx, ctx, countryId, householdId);
      const decisions = await this.decisions(tx, householdId);
      // a program without rules is offered, not suggested: staff add families to it when they choose to
      const open = suggested.filter((s) => (s.program.rules ?? []).length > 0 && !decisions.has(s.program.id));
      if (open.length) {
        throw fitError('program_fit_incomplete', 'Every suggested program needs a decision (Confirm, Waitlist or Not now) before sending for approval.', {
          programs: open.map((s) => (lang === 'ar' ? s.program.name_ar : s.program.name_en)).join(lang === 'ar' ? '، ' : ', '),
        });
      }
      await sql`update program_fit_decisions set submitted_at = now() where household_id = ${householdId}::uuid`.execute(tx);
    });
    return this.get(ctx, countryId, householdId);
  }

  // ---- helpers

  private async household(tx: Tx, countryId: string, householdId: string, forWrite: boolean, approvedToo = false): Promise<{ status: string }> {
    const h = (await sql<{ status: string }>`
      select status from households where id = ${householdId}::uuid and country_id = ${countryId}::uuid ${forWrite ? sql`for update` : sql``}`.execute(tx)).rows[0];
    if (!h) throw notFound();
    if (forWrite && !approvedToo && h.status !== 'pending_review') throw this.closed(h.status);
    return h;
  }

  private closed(status: string): ConflictException {
    return new ConflictException({ error: 'program_fit_closed', params: { status }, message: 'Program fit can only change while the application waits for approval. The Country Manager who decided can undo the decision on the same day. If the family is on the waiting list, a Country Manager or System Admin can press "Review again" on the family profile.' });
  }

  private notOpen(): ConflictException {
    return new ConflictException({ error: 'program_fit_not_open', message: 'This family is already approved. Here you can put forward, or mark Not now, only a program it matches in the nightly check, or a program without a rule that families are enrolled in. This one was decided already, waits for an approver in Needs review, no longer matches, has rules that use medical answers, or is a one-time program without a rule, which takes families directly on its distribution. Reload the page to see where it stands.' });
  }

  /**
   * What staff can put forward for an approved family, and nobody has yet. Empty until it is approved.
   *   * What it matches: recorded by the nightly job, and still suggested by the rules now.
   *   * A program without rules, which the job never looks at: staff add families to it by hand. Not a one-time program: that one takes
   *     the family on its distribution without an enrolment.
   */
  private async decidable(tx: Tx, householdId: string, status: string, suggested: Suggestion[], enrolments: Map<string, Enrolment>, openSuggestions: string[]): Promise<string[]> {
    if (!APPROVED.includes(status)) return [];
    const matches = (await programMatches(sql`s.household_id = ${householdId}::uuid`).execute(tx)).rows.filter((m) => !m.in_review).map((m) => m.program_id);
    return suggested.map((s) => s.program)
      .filter((p) => ((p.rules ?? []).length > 0 ? matches.includes(p.id) : !p.one_off && !enrolments.has(p.id) && !openSuggestions.includes(p.id)))
      .map((p) => p.id);
  }

  private async enrolments(tx: Tx, householdId: string): Promise<Map<string, Enrolment>> {
    const rows = (await sql<{ program_id: string; status: Enrolment }>`
      select program_id, status from enrollments where household_id = ${householdId}::uuid and status in ('active', 'waiting_list')`.execute(tx)).rows;
    return new Map(rows.map((r) => [r.program_id, r.status]));
  }

  /** Programs the family waits for that ask for children or cash details, which an approver needs before enrolling it. */
  private waitingForDetails(programs: Map<string, ProgramRow>, enrolments: Map<string, Enrolment>): string[] {
    return [...enrolments].filter(([id, status]) => status === 'waiting_list' && programs.has(id) && extrasOf(programs.get(id)!)).map(([id]) => id);
  }

  private async openSuggestions(tx: Tx, householdId: string, status: string): Promise<string[]> {
    if (!APPROVED.includes(status)) return [];
    return (await sql<{ id: string }>`
      select program_id as id from review_items where household_id = ${householdId}::uuid and kind = 'program_suggestion' and status = 'open'`.execute(tx)).rows.map((r) => r.id);
  }

  /** Active programs of the country, and the ones the rules suggest (no condition failed), in name order. */
  private async suggestions(tx: Tx, ctx: RequestCtx, countryId: string, householdId: string): Promise<{ suggested: Suggestion[]; programs: Map<string, ProgramRow> }> {
    const rows = (await sql<ProgramRow>`
      select p.id, p.code, p.name_en, p.name_ar, r.rules, p.choose_children, p.choose_any_member, p.extra_cash_details, p.one_off from programs p
      join program_countries pc on pc.program_id = p.id and pc.country_id = ${countryId}::uuid
      left join program_rules r on r.program_id = p.id
      where p.active order by p.name_en, p.id`.execute(tx)).rows;
    const programs = new Map(rows.map((r) => [r.id, r]));
    const loaded = await householdRuleFacts(tx, ctx, householdId);
    if (!loaded) throw notFound();
    const labels = await this.valueLabels(tx);
    const suggested: Suggestion[] = [];
    for (const p of rows) {
      const rules = p.rules ?? [];
      if (rules.length === 0) {
        suggested.push({ program: p, strength: 'available', reasons: [NO_RULES] });
        continue;
      }
      const r = evaluate(rules, loaded.facts);
      if (r.results.some((x) => x.met === false)) continue;
      suggested.push({
        program: p,
        strength: r.ok ? 'strong' : 'possible',
        reasons: r.results.map((x) => ({ ...this.text(x.cond, labels), met: x.met as true | 'unknown' })),
      });
    }
    return { suggested, programs };
  }

  private shape(p: ProgramRow, strength: FitProgram['strength'], reasons: FitReason[], addedByHand: boolean, d: DecisionRow | undefined, enrolment: Enrolment | undefined): FitProgram {
    return {
      programId: p.id, code: p.code, nameEn: p.name_en, nameAr: p.name_ar, strength, addedByHand, extras: extrasOf(p), anyMember: p.choose_children && p.choose_any_member, reasons, enrolment: enrolment ?? null,
      decision: d ? { decision: d.decision, reason: d.reason, reasonText: d.reason_text, extra: d.extra ?? {}, childPersonIds: d.child_person_ids } : null,
    };
  }

  private async decisions(tx: Tx, householdId: string): Promise<Map<string, DecisionRow>> {
    const rows = (await sql<DecisionRow>`
      select program_id, decision, reason, reason_text, extra, child_person_ids::text[] as child_person_ids, added_by_hand, submitted_at
      from program_fit_decisions where household_id = ${householdId}::uuid`.execute(tx)).rows;
    return new Map(rows.map((r) => [r.program_id, r]));
  }

  /** The living members. `orphan`: under 18 with the Orphan tag. */
  private async peopleIn(tx: Tx, householdId: string) {
    return (await sql<{ id: string; name_en: string | null; name_ar: string | null; age: number | null; orphan: boolean }>`
      select p.id, p.name_en, p.name_ar, date_part('year', age((now() at time zone 'utc')::date, p.dob))::int as age,
        coalesce(p.dob > ((now() at time zone 'utc')::date - interval '18 years'), false)
          and exists (select 1 from person_tags pt join tags t on t.id = pt.tag_id where pt.person_id = p.id and t.key = 'orphan') as orphan
      from persons p where p.household_id = ${householdId}::uuid and not p.deceased
      order by p.dob, p.id`.execute(tx)).rows;
  }

  private async tagNames(tx: Tx): Promise<Map<string, [string, string]>> {
    const rows = (await sql<{ key: string; name_en: string; name_ar: string }>`select key, name_en, name_ar from tags`.execute(tx)).rows;
    return new Map(rows.map((r) => [r.key, [r.name_en, r.name_ar]]));
  }

  /** Words for rule values: tag keys and program ids read as their names. */
  private async valueLabels(tx: Tx): Promise<Map<string, [string, string]>> {
    const tags = await this.tagNames(tx);
    const progs = (await sql<{ id: string; name_en: string; name_ar: string }>`select id, name_en, name_ar from programs`.execute(tx)).rows;
    for (const p of progs) tags.set(p.id, [p.name_en, p.name_ar]);
    return tags;
  }

  private text(c: Condition, labels: Map<string, [string, string]>): { textEn: string; textAr: string } {
    const f = HOUSEHOLD_FIELDS.find((x) => x.id === c.field);
    const op = OPS[c.op] ?? [c.op, c.op];
    const one = (v: unknown, i: 0 | 1): string => (typeof v === 'boolean' ? (v ? ['yes', 'نعم'][i]! : ['no', 'لا'][i]!) : labels.get(String(v))?.[i] ?? String(v));
    const val = (i: 0 | 1) => (Array.isArray(c.value) ? c.value.map((v) => one(v, i)).join(i ? '، ' : ', ') : one(c.value, i));
    return { textEn: `${f?.labelEn ?? c.field} ${op[0]} ${val(0)}`, textAr: `${f?.labelAr ?? c.field} ${op[1]} ${val(1)}` };
  }
}
