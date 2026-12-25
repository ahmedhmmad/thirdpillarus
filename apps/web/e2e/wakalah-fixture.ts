import { readFileSync } from 'node:fs';
import type { WakalahText, WakalahWordingVersion } from '@bms/shared';

/** The seeded text itself (migration 0112), so the pictures show what the forms show. Read when a spec needs it, not on import. */
function seeded(): { textEn: WakalahText; textAr: WakalahText } {
  const sql = readFileSync(new URL('../../../db/migrations/0112_wakalah_wordings.sql', import.meta.url), 'utf8');
  const [textEn, textAr] = [...sql.matchAll(/\$t\$(\{[\s\S]*?\})\$t\$::jsonb/g)].map((m) => JSON.parse(m[1]!) as WakalahText);
  return { textEn: textEn!, textAr: textAr! };
}
const REVIEWER = 'b0000000-0000-4000-8000-00000000000a';
const reviewerName = { nameEn: 'Sample Reviewer', nameAr: 'مراجع تجريبي' };

/** v0.1: in use since the start, and nobody approved it. */
export const wordingV01 = (): WakalahWordingVersion => ({
  id: 'b0000000-0000-4000-8000-000000000001', label: 'v0.1', ...seeded(), editedBy: null, editedByName: null, editedAt: '2026-12-01T09:00:00.000Z',
  inUseFrom: null, approvedBy: null, approvedByName: null, approvedAt: null, reference: null,
});
/** A saved draft: only the statement differs. */
export const wordingDraft = (): WakalahWordingVersion => {
  const { textEn, textAr } = seeded();
  return {
    ...wordingV01(), id: 'b0000000-0000-4000-8000-000000000002', label: null, editedBy: REVIEWER, editedByName: reviewerName, editedAt: '2026-12-10T09:00:00.000Z',
    textEn: { ...textEn, statement: 'New statement for the form.' }, textAr: { ...textAr, statement: 'إقرار جديد للاستمارة.' },
  };
};
export const wordingV1 = (): WakalahWordingVersion => ({
  ...wordingDraft(), label: 'v1.0', inUseFrom: '2026-12-11T09:00:00.000Z', approvedBy: REVIEWER, approvedByName: reviewerName, approvedAt: '2026-12-11T09:00:00.000Z', reference: 'Fatwa 12',
});
