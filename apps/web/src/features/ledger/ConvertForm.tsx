import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CURRENCY_CODES, type CurrencyCode } from '@bms/shared';
import { Field } from '../../ui/Field';
import { NoNames } from '../../ui/NoNames';
import { NumberInput, TextInput } from '../../ui/inputs';
import { convertPayload, openBalances, validateConvert, type ConvertFormState as Form } from './ledger-model';
import { currencyLabel, errorOf, hasErrors, Panel, type PanelProps } from './panel';
import { useLedgerPost } from './useLedgerPost';

/** "Convert": part of a held balance into another currency at today's confirmed rates (through USD), with a reason. */
export function ConvertForm(p: PanelProps) {
  const { t } = useTranslation();
  const open = openBalances(p.held);
  const from = open[0]?.currency ?? p.local;
  const [f, setF] = useState<Form>({ amount: '', from, to: from === 'USD' ? p.local : 'USD', reason: '' });
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  const [tried, setTried] = useState(false);
  const { post, busy, failure } = useLedgerPost(p.countryId, '/api/ledger/conversions', 'convert', p.lang, () => p.onDone(t('ledger.saved.convert')));
  const errors = tried ? validateConvert(f) : {};
  const err = (k: keyof typeof errors) => errorOf(t, errors[k]);
  const submit = () => {
    setTried(true);
    if (hasErrors(validateConvert(f))) return;
    void post(convertPayload(p.personId, f), { from: f.from, to: f.to });
  };
  const fromChoices = open.length ? open.map((b) => b.currency) : [...CURRENCY_CODES];
  return (
    <Panel id="convert" title={t('ledger.convert.title')} help={t('ledger.convert.help')} failure={failure} busy={busy} submitLabel={t('ledger.convert.submit')} onSubmit={submit} onClose={p.onClose}>
      <div className="lg-grid">
        <Field id="cv-amount" label={t('ledger.f.amount')} required error={err('amount')}>
          {(id, a) => <NumberInput id={id} {...a} value={f.amount} onValueChange={(v) => set('amount', v)} />}
        </Field>
        <Field id="cv-from" label={t('ledger.convert.from')} required>
          {(id, a) => (
            <select id={id} {...a} value={f.from} onChange={(e) => set('from', e.target.value as CurrencyCode)}>
              {fromChoices.map((c) => <option key={c} value={c}>{currencyLabel(t, c)}</option>)}
            </select>
          )}
        </Field>
        <Field id="cv-to" label={t('ledger.convert.to')} required error={err('to')}>
          {(id, a) => (
            <select id={id} {...a} value={f.to} onChange={(e) => set('to', e.target.value as CurrencyCode)}>
              {CURRENCY_CODES.map((c) => <option key={c} value={c}>{currencyLabel(t, c)}</option>)}
            </select>
          )}
        </Field>
        <div className="lg-wide">
          <Field id="cv-reason" label={t('ledger.f.reason')} required error={err('reason')}>
            {(id, a) => <><TextInput id={id} {...a} value={f.reason} onValueChange={(v) => set('reason', v)} /><NoNames /></>}
          </Field>
        </div>
      </div>
    </Panel>
  );
}
