import type { ReactNode } from 'react';

/** A tile saying there is nothing to show, with an optional action (usually a link). */
export function EmptyState({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <p>{children}</p>
      {action && <div>{action}</div>}
    </div>
  );
}
