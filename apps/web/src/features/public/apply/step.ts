import type { PublicFormContext, PublicMedical } from '@bms/shared/src/schemas/public-application';
import type { Errors } from './model';
import type { Draft, Lang } from './types';

export type MedicalPerson = PublicMedical['persons'][number];

/** What each step gets from the page. */
export interface StepProps {
  lang: Lang;
  draft: Draft;
  errors: Errors;
  update: (p: Partial<Draft>) => void;
  /** An answer is finished: save soon, and look again at the errors shown. */
  blur: () => void;
  label: (id: string, today: string) => string;
  form: PublicFormContext & { displacedHousing?: boolean | undefined };
  /** The chosen files, by docKey, in this page's memory only. */
  files: Record<string, File[]>;
  setFiles: (key: string, files: File[]) => void;
  /** The medical answers, in this page's memory only. */
  medical: MedicalPerson[];
  setMedical: (people: MedicalPerson[]) => void;
}

type Needed = 'lang' | 'draft' | 'errors' | 'update' | 'blur' | 'label';
/** The staff preview of the form draws the steps with only these: the rest is an empty form. */
export type StepInput = Pick<StepProps, Needed> & Partial<Omit<StepProps, Needed>>;
const EMPTY: Omit<StepProps, Needed> = { form: { country: '', currency: '' }, files: {}, setFiles: () => undefined, medical: [], setMedical: () => undefined };
export const complete = (p: StepInput): StepProps => ({ ...EMPTY, ...p });
