import { cleanup, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it } from 'vitest';
import { choiceLabel, INTAKE_QUESTION } from '@bms/shared';
import { createI18n } from '../../i18n';
import { AnswerLines, HomeAnswers } from './FormAnswers';
import type { Household } from './types';

afterEach(cleanup);
const wrap = (node: React.ReactNode, lang: 'en' | 'ar' = 'en') => render(<I18nextProvider i18n={createI18n(lang)}>{node}</I18nextProvider>);
const home = (o: object) => ({ id: 'h1', members: [], medicalNeeds: [], ...o }) as unknown as Household;

describe('answers of the registration form', () => {
  it.each(['en', 'ar'] as const)('shows each answer under its question, choices in words (%s)', (lang) => {
    wrap(<AnswerLines answers={{ working: 'yes', gone_question: 'x' }} />, lang);
    expect(screen.getByText(INTAKE_QUESTION.get('working')!.label[lang])).toBeTruthy();
    expect(screen.getByText(choiceLabel('working', 'yes', lang))).toBeTruthy();
    expect(screen.queryByText('x')).toBeNull();
  });

  it('shows nothing for a person with no answers', () => {
    const { container } = wrap(<AnswerLines answers={{}} />);
    expect(container.textContent).toBe('');
  });

  it('shows the address in parts and the living situation', () => {
    wrap(<HomeAnswers household={home({ address: { governorate: 'Gaza', area: 'Rimal', buildingName: 'Omar St', details: 'Omar St, 4' }, housing: { type: 'renting', answers: { rentingSince: '2026-01-01' } } })} />);
    for (const x of ['Gaza', 'Rimal', 'Omar St', 'Renting an apartment']) expect(screen.getByText(x)).toBeTruthy();
    expect(screen.queryByText('Omar St, 4')).toBeNull();
  });

  it('keeps the one-line address of an earlier registration', () => {
    wrap(<HomeAnswers household={home({ address: { governorate: 'Gaza', details: 'By the mosque' }, housing: null })} />);
    expect(screen.getByText('By the mosque')).toBeTruthy();
  });
});
