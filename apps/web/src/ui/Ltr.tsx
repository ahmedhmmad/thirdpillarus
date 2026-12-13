import type { ReactNode } from 'react';

/** Isolates IDs, phone numbers, amounts and URLs as LTR inside RTL text. */
export function Ltr({ children }: { children: ReactNode }) {
  return (
    <bdi dir="ltr" className="ltr">
      {children}
    </bdi>
  );
}

/**
 * A localized date (formatDate/formatDay). It holds words as well as digits (an Arabic month name, "،", a zone label),
 * so it is isolated with its own direction from the content rather than forced LTR, which would scramble the Arabic
 * order. The digits are already Latin (nu-latn) and read left to right inside it.
 */
export function DateText({ children }: { children: ReactNode }) {
  return (
    <bdi dir="auto" className="date">
      {children}
    </bdi>
  );
}

/** Typed (user-entered) text: direction follows the content. */
export const autoDir = { dir: 'auto' } as const;
