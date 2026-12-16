/** One JSON line with an `event` key, like the worker's logs. Never put names, ref codes or report data in `fields`. */
export function logWarn(event: string, fields: Record<string, string | number | boolean> = {}): void {
  console.warn(JSON.stringify({ level: 'warn', event, ...fields }));
}
