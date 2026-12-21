/**
 * Replaces every secret in `text`, also in the forms an error message or log line tends to carry it: JSON-escaped,
 * URL-encoded and base64 (a Basic header). Longest secrets first so one secret containing another is removed whole.
 */
export function redactSecrets(text: string, secrets: string[]): string {
  const forms = new Set<string>();
  for (const s of secrets) {
    if (!s) continue;
    forms.add(s);
    forms.add(JSON.stringify(s).slice(1, -1));
    forms.add(encodeURIComponent(s));
    forms.add(Buffer.from(s, 'utf8').toString('base64'));
  }
  let out = text;
  for (const f of [...forms].sort((a, b) => b.length - a.length)) {
    if (f) out = out.split(f).join('[redacted]');
  }
  return out;
}
