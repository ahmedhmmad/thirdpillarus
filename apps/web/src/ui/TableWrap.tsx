import type { ReactNode } from 'react';

/** Lets a wide table scroll inside the page. With a label it becomes a focusable region so keyboard users can scroll it. */
export function TableWrap({ children, label }: { children: ReactNode; label?: string }) {
  return label ? (
    <div className="table-wrap" role="region" aria-label={label} tabIndex={0}>
      {children}
    </div>
  ) : (
    <div className="table-wrap">{children}</div>
  );
}
