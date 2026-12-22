import type { ReactNode } from 'react';

/** The page's one h1, with an optional eyebrow above it, a subtitle under it and actions at the inline end. */
export function PageHeader({ eyebrow, title, titleDir, subtitle, actions }: { eyebrow?: string; title: ReactNode; titleDir?: 'auto'; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-header">
      <div className="page-header-text">
        {eyebrow && <span className="eyebrow">{eyebrow}</span>}
        <h1 dir={titleDir}>{title}</h1>
        {subtitle && <p className="page-subtitle">{subtitle}</p>}
      </div>
      {actions && <div className="page-header-actions">{actions}</div>}
    </header>
  );
}
