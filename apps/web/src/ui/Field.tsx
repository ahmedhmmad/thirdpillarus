import type { ReactNode } from 'react';

/** Label + control, wired with an explicit id so getByLabel and screen readers agree. */
export interface FieldA11y { 'aria-invalid'?: true; 'aria-describedby'?: string }

/**
 * With `error` (already translated) the control gets aria-invalid and aria-describedby pointing at the message (`<id>-err`).
 * `required` adds a red ` *` after the label, hidden from screen readers (the control's own `required` says it).
 * The mark is drawn by CSS, so the label's text stays exactly the label.
 */
export function Field({ id, label, error, required, children }: { id: string; label: string; error?: string | undefined; required?: boolean; children: (id: string, a11y: FieldA11y) => ReactNode }) {
  const a11y: FieldA11y = error ? { 'aria-invalid': true, 'aria-describedby': `${id}-err` } : {};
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
