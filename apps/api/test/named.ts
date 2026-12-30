import { randomInt } from 'node:crypto';
import { fullName } from '@bms/shared';

/** A name as the forms ask for it: four parts. A shorter one is filled up with "Test". */
export function nameParts(name: string) {
  const [first = 'Test', father = 'Test', grandfather = 'Test', ...family] = name.trim().split(/\s+/);
  return { first, father, grandfather, family: family.join(' ') || 'Test' };
}
/** The full name the server builds from it. */
export const whole = (name: string): string => fullName(nameParts(name));

/** A person of an intake whose name is given in one piece: with the parts in both languages, and an ID number unless the test says otherwise. */
export function named<T extends { nameEn?: unknown; nameAr?: unknown; idNumber?: unknown; noIdReason?: unknown }>({ nameEn, nameAr, ...m }: T) {
  const en = String(nameEn ?? nameAr);
  return { ...(m.noIdReason ? {} : { idNumber: String(randomInt(600_000_000, 900_000_000)) }), ...m, nameEnParts: nameParts(en), nameArParts: nameParts(String(nameAr ?? en)) };
}
