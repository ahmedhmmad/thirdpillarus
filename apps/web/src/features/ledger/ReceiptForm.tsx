import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { WAKALAH_SCOPES, type CurrencyCode, type WakalahScope } from '@bms/shared';
import { Field } from '../../ui/Field';
import { NoNames } from '../../ui/NoNames';
import { NumberInput, TextInput } from '../../ui/inputs';
import { currencyChoices, receiptPayload, validateReceipt, type ReceiptForm as Form } from './ledger-model';
import { currencyLabel, errorOf, hasErrors, Panel, type PanelProps } from './panel';
import { useLedgerPost } from './useLedgerPost';

/** "Record receipt": zakat received as the person's agent, held for them. The donor is a reference code only (D-2214), never a name. */
export function ReceiptForm(p: PanelProps & { scopes: WakalahScope[] }) {
  const { t } = useTranslation();
  const [f, setF] = useState<Form>({ amount: '', currency: p.local, donorRef: '', receivedOn: p.today, scope: p.scopes[0] ?? '', note: '' });
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  const [tried, setTried] = useState(false);
  const { post, busy, failure } = useLedgerPost(p.countryId, '/api/ledger/receipts', 'receipt', p.lang, () => p.onDone(t('ledger.saved.receipt')));
  const errors = tried ? validateReceipt(f, p.today) : {};
  const err = (k: keyof typeof errors) => errorOf(t, errors[k]);
  const submit = () => {
    setTried(true);
    if (hasErrors(validateReceipt(f, p.today))) return;
    void post(receiptPayload(p.personId, f));
  };
  return (
    <Panel id="receipt" title={t('ledger.receipt.title')} help={t('ledger.receipt.help')} failure={failure} busy={busy} submitLabel={t('ledger.receipt.submit')} onSubmit={submit} onClose={p.onClose}>
      <div className="lg-grid">
        <Field id="rc-amount" label={t('ledger.f.amount')} required error={err('amount')}>
          {(id, a) => <NumberInput id={id} {...a} value={f.amount} onValueChange={(v) => set('amount', v)} />}
        </Field>
        <Field id="rc-currency" label={t('ledger.f.currency')} required>
          {(id, a) => (
            <select id={id} {...a} value={f.currency} onChange={(e) => set('currency', e.target.value as CurrencyCode)}>
              {currencyChoices(p.local, p.held).map((c) => <option key={c} value={c}>{currencyLabel(t, c)}</option>)}
            </select>
          )}
        </Field>
        <Field id="rc-donor" label={t('ledger.receipt.donor')} required error={err('donorRef')}>
          {(id, a) => <TextInput id={id} {...a} dir="ltr" placeholder="D-2214" value={f.donorRef} onValueChange={(v) => set('donorRef', v)} />}
        </Field>
        <Field id="rc-date" label={t('ledger.receipt.date')} required error={err('receivedOn')}>
          {(id, a) => <input id={id} {...a} type="date" dir="ltr" max={p.today} value={f.receivedOn} onChange={(e) => set('receivedOn', e.target.value)} />}
        </Field>
        <Field id="rc-scope" label={t('ledger.receipt.scope')} required error={err('scope')}>
          {(id, a) => (
            <select id={id} {...a} value={f.scope} onChange={(e) => set('scope', e.target.value as WakalahScope)}>
              <option value="">{t('assistance.chooseOption')}</option>
              {WAKALAH_SCOPES.map((s) => <option key={s} value={s}>{t(`intake.wakalah.scope.${s}`)}</option>)}
            </select>
          )}
        </Field>
        <Field id="rc-note" label={t('ledger.f.note')}>
          {(id, a) => <><TextInput id={id} {...a} value={f.note} onValueChange={(v) => set('note', v)} /><NoNames /></>}
        </Field>
      </div>
      <p className="lg-panel-help">{t('ledger.receipt.donorHelp')}</p>
    </Panel>
  );
}
