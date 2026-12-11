import type { ReactNode } from 'react';

/** Label + control, wired with an explicit id so getByLabel and screen readers agree. */
export interface FieldA11y { 'aria-invalid'?: true; 'aria-describedby'?: string }

/** With `error` (already translated) the control gets aria-invalid and aria-describedby pointing at the message (`<id>-err`). */
export function Field({ id, label, error, children }: { id: string; label: string; error?: string | undefined; children: (id: string, a11y: FieldA11y) => ReactNode }) {
  const a11y: FieldA11y = error ? { 'aria-invalid': true, 'aria-describedby': `${id}-err` } : {};
  return (
    <div className="field">
      <label htmlFor={id} className="label">{label}</label>
      {children(id, a11y)}
      {error && <span id={`${id}-err`} role="alert" className="error">{error}</span>}
    </div>
  );
}

export function Notice({ kind, children }: { kind: 'error' | 'ok'; children: ReactNode }) {
  return <p role={kind === 'error' ? 'alert' : 'status'} className={kind}>{children}</p>;
}
