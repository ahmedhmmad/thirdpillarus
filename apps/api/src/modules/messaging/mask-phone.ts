/** Country calling codes of the places we message, longest first so +970 is never read as +9. Anything else keeps its first two digits. */
const CALLING_CODES = ['970', '972', '962', '961', '20', '90', '44', '1'];

/**
 * `+970599124412` -> `+970 59 ••• 4412`: the calling code, two digits, then only the last four. No full number leaves the API.
 * A number too short to show both parts keeps the code and the last two digits.
 */
export function maskPhone(e164: string | null | undefined): string | null {
  if (!e164) return null;
  const digits = e164.replace(/\D/g, '');
  if (digits.length < 6) return '••••';
  const cc = CALLING_CODES.find((c) => digits.startsWith(c)) ?? digits.slice(0, 2);
  const national = digits.slice(cc.length);
  if (national.length < 8) return `+${cc} ••• ${national.slice(-2)}`;
  return `+${cc} ${national.slice(0, 2)} ••• ${national.slice(-4)}`;
}
