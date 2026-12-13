import type { ReactNode } from 'react';

/** The page's one h1, with an optional eyebrow above it and actions at the inline end. */
export function PageHeader({ eyebrow, title, titleDir, actions }: { eyebrow?: string; title: ReactNode; titleDir?: 'auto'; actions?: ReactNode }) {
  return (
    <header className="page-header">
      <div className="page-header-text">
        {eyebrow && <span className="eyebrow">{eyebrow}</span>}
        <h1 dir={titleDir}>{title}</h1>
      </div>
      {actions && <div className="page-header-actions">{actions}</div>}
    </header>
  );
}
