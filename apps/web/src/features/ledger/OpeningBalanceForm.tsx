import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CurrencyCode } from '@bms/shared';
import { Field } from '../../ui/Field';
import { NumberInput, TextInput } from '../../ui/inputs';
import { currencyChoices, openingPayload, validateOpening, type OpeningForm as Form } from './ledger-model';
import { currencyLabel, errorOf, hasErrors, Panel, type PanelProps } from './panel';
import { useLedgerPost } from './useLedgerPost';

/** "Opening balance": zakat already held before the system, entered one person at a time with its source reference. */
export function OpeningBalanceForm(p: PanelProps) {
  const { t } = useTranslation();
  const [f, setF] = useState<Form>({ amount: '', currency: p.local, sourceRef: '', asOf: p.today });
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  const [tried, setTried] = useState(false);
  const { post, busy, failure } = useLedgerPost(p.countryId, '/api/ledger/opening-balances', 'opening', p.lang, () => p.onDone(t('ledger.saved.opening')));
  const errors = tried ? validateOpening(f, p.today) : {};
  const err = (k: keyof typeof errors) => errorOf(t, errors[k]);
  const submit = () => {
    setTried(true);
    if (hasErrors(validateOpening(f, p.today))) return;
    void post(openingPayload(p.personId, f));
  };
  return (
    <Panel id="opening" title={t('ledger.opening.title')} help={t('ledger.opening.help')} failure={failure} busy={busy} submitLabel={t('ledger.opening.submit')} onSubmit={submit} onClose={p.onClose}>
      <div className="lg-grid">
        <Field id="ob-amount" label={t('ledger.f.amount')} required error={err('amount')}>
          {(id, a) => <NumberInput id={id} {...a} value={f.amount} onValueChange={(v) => set('amount', v)} />}
        </Field>
        <Field id="ob-currency" label={t('ledger.f.currency')} required>
          {(id, a) => (
            <select id={id} {...a} value={f.currency} onChange={(e) => set('currency', e.target.value as CurrencyCode)}>
              {currencyChoices(p.local, p.held).map((c) => <option key={c} value={c}>{currencyLabel(t, c)}</option>)}
            </select>
          )}
        </Field>
        <Field id="ob-source" label={t('ledger.opening.source')} required error={err('sourceRef')}>
          {(id, a) => <TextInput id={id} {...a} value={f.sourceRef} onValueChange={(v) => set('sourceRef', v)} />}
        </Field>
        <Field id="ob-asof" label={t('ledger.opening.asOf')} required error={err('asOf')}>
          {(id, a) => <input id={id} {...a} type="date" dir="ltr" max={p.today} value={f.asOf} onChange={(e) => set('asOf', e.target.value)} />}
        </Field>
      </div>
    </Panel>
  );
}
