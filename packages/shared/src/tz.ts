/** True when `tz` is an IANA zone name this runtime knows. Not checked against Intl.supportedValuesOf, which can omit legacy names such as Asia/Calcutta. */
export function isValidTimeZone(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
