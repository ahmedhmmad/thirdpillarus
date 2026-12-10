import type { ReactNode } from 'react';

/** Label + control, wired with an explicit id so getByLabel and screen readers agree. */
export function Field({ id, label, children }: { id: string; label: string; children: (id: string) => ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id} className="label">{label}</label>
      {children(id)}
    </div>
  );
}

export function Notice({ kind, children }: { kind: 'error' | 'ok'; children: ReactNode }) {
  return <p role={kind === 'error' ? 'alert' : 'status'} className={kind}>{children}</p>;
}
