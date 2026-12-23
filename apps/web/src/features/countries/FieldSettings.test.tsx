import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nextProvider } from 'react-i18next';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { FieldSettings } from './FieldSettings';

afterEach(cleanup);

it.each([['GZ',true],['WB',true],['EG',false]] as const)('uses the offline defaults for %s', (code, required) => {
  const save = vi.fn();
  render(<I18nextProvider i18n={createI18n('en')}>
    <FieldSettings code={code} settings={{}} pending={false} save={save} />
  </I18nextProvider>);
  const controls = screen.getAllByRole('checkbox') as HTMLInputElement[];
  expect(controls.map((input) => input.checked)).toEqual([required,required]);
  fireEvent.click(controls[1]!);
  expect(save).toHaveBeenCalledWith({supervisorPinRequired:!required});
});

it.each(['en', 'ar'] as const)('has the frame of the messaging settings and says what each switch does (%s)', (lang) => {
  render(<I18nextProvider i18n={createI18n(lang)}>
    <FieldSettings code="GZ" settings={{}} pending={false} save={vi.fn()} />
  </I18nextProvider>);
  const words = (lang === 'ar' ? ar : en).countries;
  expect(screen.getByRole('group', { name: words.offlineControls }).className).toBe('ct-group');
  for (const [name, hint] of [[words.hubRequired, words.hubRequiredHint], [words.supervisorPinRequired, words.supervisorPinRequiredHint]] as const) {
    const box = screen.getByRole('checkbox', { name });
    expect(box.closest('label')!.className).toBe('ct-check');
    expect(document.getElementById(box.getAttribute('aria-describedby')!)!.textContent).toBe(hint);
  }
  expect(screen.getByText(words.refreshPackages).className).toBe('ct-hint');
});
