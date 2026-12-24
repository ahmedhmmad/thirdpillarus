import { sql, type Kysely } from 'kysely';
import type { DB } from '../../platform/db';

const MAX_MATCHES = 20;

/** What the people of one application are looked up by: ID hashes (hex), phones (E.164), and names with a date of birth ('' for a missing name). */
export interface DuplicateKeys { hmacs: string[]; phones: string[]; people: Array<{ ar: string; en: string; dob: string }> }

export interface DuplicateHit { householdId: string; countryId: string; refCode: string | null; status: string; personName: string; matchedOn: 'id' | 'phone' | 'name_dob' }

/**
 * Registered people with the same ID, phone, or name and date of birth. id_hmac matches across every country in the session scope (RLS bounds
 * the rows to the user's countries) or only `idCountryIds`; phone and name+dob stay within `countryId`. `exclude` leaves households out
 * altogether, `excludePhone` only of the phone matches.
 */
export async function findDuplicates(tx: Kysely<DB>, countryId: string, keys: DuplicateKeys, opts: { idCountryIds?: string[]; exclude?: string[]; excludePhone?: string[] } = {}): Promise<DuplicateHit[]> {
  const { idCountryIds, exclude = [], excludePhone = [] } = opts;
  const rows = await sql<{ household_id: string; country_id: string; ref_code: string | null; status: string; person_name: string; matched_on: DuplicateHit['matchedOn'] }>`
    select household_id, country_id, ref_code, status, person_name, matched_on from (
      select p.household_id, p.country_id, h.ref_code, h.status, coalesce(p.name_ar, p.name_en) as person_name, 'id' as matched_on, 1 as rank, p.created_at, p.id
      from persons p join households h on h.id = p.household_id
      where p.id_hmac = any (select decode(x, 'hex') from unnest(${keys.hmacs}::text[]) as x)
        and p.household_id <> all (${exclude}::uuid[]) ${idCountryIds ? sql`and p.country_id = any (${idCountryIds}::uuid[])` : sql``}
      union all
      select p.household_id, p.country_id, h.ref_code, h.status, coalesce(p.name_ar, p.name_en), 'phone', 2, p.created_at, p.id
      from persons p join households h on h.id = p.household_id
        join person_contacts c on c.person_id = p.id join phone_numbers n on n.id = c.phone_number_id
      where p.country_id = ${countryId}::uuid and n.e164 = any (${keys.phones}::text[])
        and p.household_id <> all (${exclude}::uuid[]) and p.household_id <> all (${excludePhone}::uuid[])
      union all
      select p.household_id, p.country_id, h.ref_code, h.status, coalesce(p.name_ar, p.name_en), 'name_dob', 3, p.created_at, p.id
      from persons p join households h on h.id = p.household_id
        -- each normalized name exactly, against either column (as the import does): an Arabic-only or English-only member
        -- matches a bilingual person, which the combined name_search never did (RF1)
        join (select nullif(app.normalize_name(u.ar), '') as ar, nullif(app.normalize_name(u.en), '') as en, u.dob
              from unnest(${keys.people.map((x) => x.ar)}::text[], ${keys.people.map((x) => x.en)}::text[], ${keys.people.map((x) => x.dob)}::date[]) as u (ar, en, dob)) q
          on p.dob = q.dob
         and (q.ar in (app.normalize_name(p.name_ar), app.normalize_name(p.name_en))
              or q.en in (app.normalize_name(p.name_ar), app.normalize_name(p.name_en)))
      where p.country_id = ${countryId}::uuid and p.household_id <> all (${exclude}::uuid[])
    ) m order by rank, created_at, id`.execute(tx);

  const seen = new Set<string>();
  const out: DuplicateHit[] = [];
  for (const r of rows.rows) {
    const k = `${r.household_id}:${r.person_name}:${r.matched_on}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ householdId: r.household_id, countryId: r.country_id, refCode: r.ref_code, status: r.status, personName: r.person_name, matchedOn: r.matched_on });
    if (out.length >= MAX_MATCHES) break;
  }
  return out;
}
