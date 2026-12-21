import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it } from 'vitest';
import { createI18n } from '../../i18n';
import { Medical } from './Medical';
import { applyFamilyType, initialForm, toPayload, type IntakeForm } from './model';
import { EVACUATION_DATE_FUTURE, EVACUATION_DATE_NOT_EVACUATED, EVACUATION_DATE_REQUIRED } from '@bms/shared';
import { issueKey } from './validate';

const base = (): IntakeForm => {
  const f = applyFamilyType(initialForm(), 'single_mother');
  return f;
};

function Harness({ initial }: { initial: IntakeForm }) {
  const [form, setForm] = useState(initial);
  const key = form.adults[0]!.key;
  return <Medical form={form} people={[{ key, label: 'Mona' }]} onChange={(fn) => setForm((f) => ({ ...f, medical: fn(f.medical) }))} />;
}
const mount = () => render(<I18nextProvider i18n={createI18n('en')}><Harness initial={base()} /></I18nextProvider>);
afterEach(cleanup);

describe('evacuation date in the intake medical section', () => {
  it('evacuation date appears only when evacuated is yes and is required', () => {
    mount();
    fireEvent.click(screen.getByRole('checkbox', { name: /Mona needs medical support/ }));
    expect(screen.getByRole('group', { name: /Medically evacuated from Gaza\?/ })).toBeTruthy();
    // No answer yet, or No: no date field.
    expect(screen.queryByLabelText(/Date of evacuation/)).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'No' }));
    expect(screen.queryByLabelText(/Date of evacuation/)).toBeNull();
    // Yes: the date appears.
    fireEvent.click(screen.getByRole('radio', { name: 'Yes' }));
    const date = screen.getByLabelText(/Date of evacuation/) as HTMLInputElement;
    expect(date.type).toBe('date');
    // Back to No clears it.
    fireEvent.change(date, { target: { value: '2026-06-15' } });
    fireEvent.click(screen.getByRole('radio', { name: 'No' }));
    expect(screen.queryByLabelText(/Date of evacuation/)).toBeNull();
  });

  it('the three evacuation problems have their own messages, in EN and AR', () => {
    for (const [message, key] of [
      [EVACUATION_DATE_REQUIRED, 'intake.err.evacuatedOnRequired'],
      [EVACUATION_DATE_NOT_EVACUATED, 'intake.err.evacuatedOnNotEvacuated'],
      [EVACUATION_DATE_FUTURE, 'intake.err.evacuatedOnFuture'],
    ] as const) {
      expect(issueKey(['medical', 'persons', 0, 'evacuatedOn'], message)).toBe(key);
      for (const lang of ['en', 'ar'] as const) expect(createI18n(lang).t(key)).not.toBe(key);
    }
    expect(issueKey(['medical', 'persons', 0, 'evacuated'], 'required')).toBe('intake.err.evacuatedRequired');
    expect(issueKey(['units', 0, 'members', 0, 'nameEn'], 'required')).toBe('intake.err.required');
  });

  it('the payload carries evacuated and the date only for Yes', () => {
    const f = base();
    const key = f.adults[0]!.key;
    const persons = (m: IntakeForm['medical']) => (toPayload({ ...f, medical: m }, { currency: 'USD', includeMedical: true, withIds: false }) as { medical: { persons: unknown[] } }).medical.persons;
    expect(persons({ [key]: { condition: 'x', urgency: 'urgent', evacuated: 'yes', evacuatedOn: '2026-06-15' } })).toEqual([{ personKey: key, condition: 'x', urgency: 'urgent', evacuated: true, evacuatedOn: '2026-06-15' }]);
    expect(persons({ [key]: { condition: 'x', urgency: 'urgent', evacuated: 'no', evacuatedOn: '2026-06-15' } })).toEqual([{ personKey: key, condition: 'x', urgency: 'urgent', evacuated: false }]);
  });
});
