import { createHash, randomBytes } from 'node:crypto';
import type { startHarness } from '../../../test/harness';

export type H = Awaited<ReturnType<typeof startHarness>>;

export const sha256 = (t: string): string => createHash('sha256').update(t).digest('hex');
/** A well-formed token: tp1. and 43 base64url characters. */
export const newToken = (): string => `tp1.${randomBytes(32).toString('base64url')}`;

export interface Family { hh: string; head: string; token: string }

/** A household with a head and an unrevoked digital ID of the head, written directly (the token is returned so the test can present it). */
export async function family(h: H, country: string, over: { status?: string; nameAr?: string | null; nameEn?: string | null; kind?: 'digital' | 'family'; revoked?: boolean } = {}): Promise<Family> {
  const [hh] = await h.admin<{ id: string }>(
    `insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code, approved_at)
     values ($1,$2,'single_mother','staff','ar',$3,'2026-02-14T10:00:00Z') returning id`,
    [country, over.status ?? 'active', `TP-X-${randomBytes(4).toString('hex')}`]);
  const [p] = await h.admin<{ id: string }>(
    `insert into persons (country_id, household_id, role_in_household, name_ar, name_en, id_last4, id_number_enc) values ($1,$2,'head',$3,$4,'7788','\\x00') returning id`,
    [country, hh!.id, over.nameAr === undefined ? 'فاطمة أبو حسن' : over.nameAr, over.nameEn === undefined ? 'Fatima Abu Hasan' : over.nameEn]);
  const token = newToken();
  const [issuer] = await h.admin<{ id: string }>(`select id from users where is_system limit 1`);
  await h.admin(
    `insert into digital_ids (country_id, household_id, kind, token_hash, issued_by, holder_person_id, holder_role, revoked_at, revoked_by, revoke_reason)
     values ($1,$2,$3,decode($4,'hex'),$5,$6,'head',$7,$8,$9)`,
    [country, hh!.id, over.kind ?? 'digital', sha256(token), issuer!.id, p!.id, over.revoked ? new Date() : null, over.revoked ? issuer!.id : null, over.revoked ? 'lost' : null]);
  return { hh: hh!.id, head: p!.id, token };
}

/** Many families, written a few at a time (each `h.admin` call opens its own connection). */
export async function families(h: H, country: string, n: number): Promise<Family[]> {
  const out: Family[] = [];
  for (let i = 0; i < n; i += 5) out.push(...(await Promise.all(Array.from({ length: Math.min(5, n - i) }, () => family(h, country)))));
  return out;
}
