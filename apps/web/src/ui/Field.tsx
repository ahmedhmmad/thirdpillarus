import type { ReactNode } from 'react';

/** Label + control, wired with an explicit id so getByLabel and screen readers agree. */
export interface FieldA11y { 'aria-invalid'?: true; 'aria-describedby'?: string; 'aria-required'?: true }

/**
 * With `error` (already translated) the control gets aria-invalid and aria-describedby pointing at the message (`<id>-err`).
 * `required` adds a red ` *` after the label, drawn by CSS (so the label's text stays exactly the label) and hidden from
 * screen readers; the control gets aria-required instead, which never triggers native validation. Spread the a11y props.
 */
export function Field({ id, label, error, required, children }: { id: string; label: string; error?: string | undefined; required?: boolean; children: (id: string, a11y: FieldA11y) => ReactNode }) {
  const a11y: FieldA11y = {
    ...(required ? { 'aria-required': true as const } : {}),
    ...(error ? { 'aria-invalid': true as const, 'aria-describedby': `${id}-err` } : {}),
  };
  return (
    <div className="field">
      <label htmlFor={id} className="label">
        {label}
        {required && <span className="required" aria-hidden="true" />}
      </label>
      {children(id, a11y)}
      {error && <span id={`${id}-err`} role="alert" className="field-error">{error}</span>}
    </div>
  );
}

export function Notice({ kind, children }: { kind: 'error' | 'ok'; children: ReactNode }) {
  return <p role={kind === 'error' ? 'alert' : 'status'} className={`notice ${kind}`}>{children}</p>;
}
