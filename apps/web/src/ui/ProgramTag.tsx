import type { LabelColour } from '@bms/shared';

/** A program's name in its label colour (EligibilityRules.dc.html, "Label colour"). */
export function ProgramTag({ colour, children }: { colour: LabelColour | undefined; children: string }) {
  return <span className="prog-tag" data-colour={colour ?? 'slate'} dir="auto">{children}</span>;
}
