import { useTranslation } from 'react-i18next';
import { choiceLabel, INTAKE_QUESTIONS, type IntakeAnswer, type IntakeAnswers } from '@bms/shared';
import { Ltr } from '../../ui/Ltr';
import type { Household } from './types';

const DIRECT = new Set(['count', 'amount', 'date', 'phone']);

/** One line per answer of the registration form, in the order it asked them. An answer whose question is gone is left out. */
export function AnswerLines({ answers, rows = [] }: { answers: IntakeAnswers; rows?: Array<[string, string]> }) {
  const lang = useTranslation().i18n.language === 'ar' ? 'ar' : 'en';
  const asked = INTAKE_QUESTIONS.filter((q) => q.type !== 'file' && answers[q.id] !== undefined);
  if (asked.length + rows.length === 0) return null;
  const text = (id: string, a: IntakeAnswer) => (Array.isArray(a) ? a : [a]).map((v) => choiceLabel(id, v, lang)).join(lang === 'ar' ? '، ' : ', ');
  return (
    <dl className="hh-answers">
      {rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd dir="auto">{value}</dd></div>)}
      {asked.map((q) => <div key={q.id}><dt>{q.label[lang]}</dt><dd dir="auto">{DIRECT.has(q.type) ? <Ltr>{String(answers[q.id])}</Ltr> : text(q.id, answers[q.id]!)}</dd></div>)}
    </dl>
  );
}

/** The home as the family described it when they registered: the household itself, the address and the living situation. */
export function HomeAnswers({ household }: { household: Household }) {
  const { t } = useTranslation();
  const address = household.address ?? {};
  const housing = household.housing ?? {};
  // "Would you rent?" has its own card, where staff can change it.
  const living = Object.fromEntries(Object.entries(housing.answers ?? {}).filter(([id]) => id !== 'wouldRent'));
  const answers = Object.fromEntries(Object.entries(address).filter((e): e is [string, string] => typeof e[1] === 'string'));
  const parts = INTAKE_QUESTIONS.some((q) => q.block === 'address' && answers[q.id]);
  const rows: Array<[string, string]> = [
    ...(answers.governorate ? [[t('intake.address.governorate'), answers.governorate] as [string, string]] : []),
    ...(answers.area ? [[t('intake.address.area'), answers.area] as [string, string]] : []),
    // an address of the earlier form is one line
    ...(answers.details && !parts ? [[t('intake.address.details'), answers.details] as [string, string]] : []),
    ...(housing.type ? [[t('intake.address.housing'), t(`intake.housing.${housing.type}`, { defaultValue: t('beneficiaries.other') })] as [string, string]] : []),
  ];
  if (rows.length === 0) return null;
  return (
    <section className="card" aria-labelledby="hh-home">
      <h2 id="hh-home">{t('intake.s.address')}</h2>
      <AnswerLines rows={rows} answers={{ ...answers, ...living }} />
    </section>
  );
}
