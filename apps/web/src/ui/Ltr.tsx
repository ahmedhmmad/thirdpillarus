import type { ReactNode } from 'react';

/** Isolates IDs, phone numbers, amounts and URLs as LTR inside RTL text. */
export function Ltr({ children }: { children: ReactNode }) {
  return (
    <bdi dir="ltr" className="ltr">
      {children}
    </bdi>
  );
}

/** Typed (user-entered) text: direction follows the content. */
export const autoDir = { dir: 'auto' } as const;
