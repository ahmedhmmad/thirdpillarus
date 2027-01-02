import { resolveForm, type FormOverrides } from '@bms/shared';
import { useMemo } from 'react';
import type { StepProps } from '../public/apply/step';
import { Field } from '../public/apply/fields';
import { StepHousehold } from '../public/apply/StepHousehold';
import { StepMembers } from '../public/apply/StepMembers';
import { newMember } from '../public/apply/model';
import { t as publicText, tt } from '../public/apply/strings';
import type { Draft, Lang } from '../public/apply/types';
import '../public/apply/apply.css';
import './form-settings.css';

const NOOP = (): void => undefined;

/**
 * The public application form's first three steps, read-only, worded with a draft's overrides (resolveForm for the public form).
 * `form` is what the country's settings ask: a country that does not ask for something does not show it here either.
 * They are the same components the families use; the fieldset switches every control off, so nothing can be typed or saved.
 */
export function Preview({ overrides, lang, form }: { overrides: FormOverrides; lang: Lang; form: StepProps['form'] }) {
  const resolved = useMemo(() => resolveForm(overrides, 'public'), [overrides]);
  const label = (id: string, today: string): string => resolved[id]?.[lang === 'ar' ? 'labelAr' : 'labelEn'] ?? today;
  const draft = useMemo<Draft>(() => ({ lang, members: [newMember('head'), newMember('child')] }), [lang]);
  const common = { lang, draft, errors: {}, update: NOOP, blur: NOOP, label, form };
  return (
    <div className="fs-preview" lang={lang} dir={lang === 'ar' ? 'rtl' : 'ltr'} data-lang={lang}>
      <fieldset className="fs-preview-fields" disabled>
        <div className="apl">
          <div className="apl-body">
            <StepHousehold {...common} />
            <StepMembers {...common} />
            <section className="apl-card" aria-labelledby="fs-pv-contact">
              <h2 id="fs-pv-contact" className="apl-h2">{tt(lang).steps[2]}</h2>
              <Field id="fs-pv-phone" label={label('phone', publicText(lang, 'phone'))} lang={lang}>
                {(a) => <input {...a} type="tel" dir="ltr" value="" readOnly />}
              </Field>
              <Field id="fs-pv-email" label={label('email', publicText(lang, 'email'))} lang={lang}>
                {(a) => <input {...a} type="email" dir="ltr" value="" readOnly />}
              </Field>
            </section>
          </div>
        </div>
      </fieldset>
    </div>
  );
}
