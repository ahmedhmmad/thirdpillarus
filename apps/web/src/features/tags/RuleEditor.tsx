import { useTranslation } from 'react-i18next';
import type { Condition, ConditionOp } from '@bms/shared';
import { blankCondition, fieldOf, fieldsOf, pickerOf, withOp, type Scope } from './rules-model';

export interface Choice { value: string; label: string }
export type Met = boolean | 'unknown' | undefined;

/** The condition builder of Tags.dc.html and EligibilityRules.dc.html: field, comparison, value, a test result and Remove. */
export function RuleEditor({ scope, idPrefix, conds, onChange, results, tagChoices, programChoices, readOnly = false }: {
  scope: Scope; idPrefix: string; conds: Condition[]; onChange: (next: Condition[]) => void; results?: Met[] | undefined;
  tagChoices: Choice[]; programChoices: Choice[];
  /** View only (Case Worker's programs_view): the conditions are shown, nothing can be added, changed or removed. */
  readOnly?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language === 'ar' ? 'ar' : 'en';
  const set = (i: number, c: Condition) => onChange(conds.map((x, j) => (j === i ? c : x)));
  return (
    <fieldset className="re-set" disabled={readOnly}>
      {conds.map((c, i) => {
        const f = fieldOf(scope, c.field);
        const picker = pickerOf(c.field);
        const choices = picker === 'tag' ? tagChoices : picker === 'program' ? programChoices : null;
        const id = `${idPrefix}-${i}`;
        const met = results?.[i];
        return (
          <div className="re-row" key={i} data-testid="rule-row">
            <select id={`${id}-f`} aria-label={t('ruleEditor.field')} value={c.field} onChange={(e) => {
              const nf = fieldOf(scope, e.target.value);
              if (nf) set(i, blankCondition(scope, nf.id));
            }}>
              {fieldsOf(scope).map((x) => <option key={x.id} value={x.id}>{lang === 'ar' ? x.labelAr : x.labelEn}</option>)}
            </select>
            <select id={`${id}-o`} aria-label={t('ruleEditor.op')} value={c.op} onChange={(e) => set(i, withOp(c, e.target.value as ConditionOp))}>
              {(f?.ops ?? [c.op]).map((o) => <option key={o} value={o}>{t(`ruleEditor.ops.${o}`)}</option>)}
            </select>
            {c.op === 'is_one_of' ? (
              <input id={`${id}-v`} aria-label={t('ruleEditor.value')} type="text" placeholder={t('ruleEditor.listHint')} value={(Array.isArray(c.value) ? c.value : []).join(', ')}
                onChange={(e) => set(i, { ...c, value: e.target.value.split(',').map((x) => x.replace(/^\s+/, '')) })} />
            ) : choices ? (
              <select id={`${id}-v`} aria-label={t('ruleEditor.value')} value={String(c.value)} onChange={(e) => set(i, { ...c, value: e.target.value })}>
                <option value="">{t('ruleEditor.choose')}</option>
                {choices.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
              </select>
            ) : f?.type === 'boolean' ? (
              <select id={`${id}-v`} aria-label={t('ruleEditor.value')} value={c.value === false ? 'no' : 'yes'} onChange={(e) => set(i, { ...c, value: e.target.value === 'yes' })}>
                <option value="yes">{t('common.yes')}</option>
                <option value="no">{t('common.no')}</option>
              </select>
            ) : (
              <input id={`${id}-v`} aria-label={t('ruleEditor.value')} type={f?.type === 'number' ? 'number' : 'text'} dir={f?.type === 'number' ? 'ltr' : 'auto'} value={String(c.value)}
                onChange={(e) => set(i, { ...c, value: e.target.value })} />
            )}
            {met !== undefined && <span className="re-met" data-met={String(met)}>{t(met === 'unknown' ? 'ruleEditor.unknown' : met ? 'ruleEditor.met' : 'ruleEditor.notMet')}</span>}
            {!readOnly && <button type="button" className="re-remove" aria-label={t('ruleEditor.removeLabel', { n: i + 1 })} onClick={() => onChange(conds.filter((_, j) => j !== i))}>{t('ruleEditor.remove')}</button>}
          </div>
        );
      })}
      {!readOnly && <button type="button" className="neutral re-add" onClick={() => onChange([...conds, blankCondition(scope)])}>{t('ruleEditor.add')}</button>}
    </fieldset>
  );
}

