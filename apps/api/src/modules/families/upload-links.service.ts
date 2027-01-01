import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import { UPLOAD_LINK_DAYS } from '@bms/shared';
import type { DB } from '../../platform/db';
import { ID_NUMBERS, type IdNumbers } from '../../platform/id-number';

/**
 * The private link where a family sends its missing documents (migration 0125). The code itself is never returned: a message names it as
 * `upload:<id>`, and the worker unseals it when it sends. An older link keeps working until it runs out, so an earlier email stays true.
 */
@Injectable()
export class UploadLinksService {
  constructor(@Inject(ID_NUMBERS) private readonly ids: IdNumbers) {}

  /** A new link for the household; answers the reference for a message's `linkRef`. */
  async issue(tx: Kysely<DB>, householdId: string): Promise<string> {
    const id = randomUUID();
    const token = `tp1.${randomBytes(32).toString('base64url')}`;
    const sealed = await this.ids.sealSecret(token, `token:upload:${id}`);
    await sql`insert into upload_links (id, country_id, household_id, token_hash, token_ciphertext, expires_at)
      select ${id}::uuid, h.country_id, h.id, decode(${createHash('sha256').update(token, 'utf8').digest('hex')}, 'hex'), ${sealed}, now() + make_interval(days => ${UPLOAD_LINK_DAYS}::int)
      from households h where h.id = ${householdId}::uuid`.execute(tx);
    return `upload:${id}`;
  }
}
