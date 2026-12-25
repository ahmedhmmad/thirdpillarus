import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { ASSISTANCE_METHODS, ASSISTANCE_TYPES, type AssistanceMethod, type AssistanceType, type CurrencyCode } from '@bms/shared';
import { api } from '../../api/client';
import { nameFor, type Page } from '../../api/hooks';
import { Field, Notice } from '../../ui/Field';
import { NoNames } from '../../ui/NoNames';
import { NumberInput, TextInput } from '../../ui/inputs';
import { currencyChoices, spendPayload, validateSpend, type SpendForm as Form } from './ledger-model';
import { currencyLabel, errorOf, hasErrors, Panel, type PanelProps } from './panel';
import { useLedgerPost } from './useLedgerPost';

interface ProgramRow { id: string; nameAr: string; nameEn: string; active: boolean; oneOff?: boolean; countryIds?: string[] }

/**
 * "Spend from held balance": Finance's way to pay out of zakat held for the person (Log assistance is for case workers,
 * who cannot spend held zakat). It posts a held-trust assistance event for the person, received by the person herself;
 * the API checks her wakalah scope, eligibility, enrollment and balance and says which one refuses.
 */
export function SpendForm(p: PanelProps) {
  const { t } = useTranslation();
  const programs = useQuery({ queryKey: ['programs'], queryFn: () => api<Page<ProgramRow>>('/api/programs?limit=200'), staleTime: 30 * 60_000, retry: false });
  const list = (programs.data?.items ?? [])
    .filter((x) => x.active && (x.countryIds?.includes(p.countryId) ?? true))
    .sort((a, b) => Number(Boolean(b.oneOff)) - Number(Boolean(a.oneOff)));
  const first = p.held.find((b) => !b.closed)?.currency ?? p.local;
  const [f, setF] = useState<Form>({
    programId: '', type: '', typeOther: '', method: '', item: '', quantity: '', amount: '', currency: first, eventDate: p.today, reference: '', notes: '', duplicateReason: '',
  });
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  const [tried, setTried] = useState(false);
  const [dup, setDup] = useState(false);
  const { post, busy, failure } = useLedgerPost(p.countryId, '/api/assistance-events', 'spend', p.lang, () => p.onDone(t('ledger.saved.spend')));
  const errors = tried ? validateSpend(f, p.today) : {};
  const err = (k: keyof typeof errors) => errorOf(t, errors[k]);
  const submit = async () => {
    setTried(true);
    if (hasErrors(validateSpend(f, p.today))) return;
    if (dup && !f.duplicateReason.trim()) return;
    await post(spendPayload(p.personId, f), { date: f.eventDate });
  };
  // A 409 asks for the reason to save a similar payment again: show the field, and keep the failure text.
  useEffect(() => { if (failure?.key === 'ledger.err.duplicate') setDup(true); }, [failure]);
  const asksReason = dup;
  return (
    <Panel id="spend" title={t('ledger.spend.title')} help={t('ledger.spend.help')} failure={failure} busy={busy} submitLabel={t('ledger.spend.submit')} onSubmit={() => void submit()} onClose={p.onClose}>
      {programs.isError && <Notice kind="error">{t('ledger.err.programs')}</Notice>}
      <div className="lg-grid">
        <Field id="sp-program" label={t('ledger.spend.program')} required error={err('programId')}>
          {(id, a) => (
            <select id={id} {...a} value={f.programId} onChange={(e) => set('programId', e.target.value)}>
              <option value="">{t('assistance.chooseOption')}</option>
              {list.map((x) => <option key={x.id} value={x.id}>{nameFor(x, p.lang)}</option>)}
            </select>
          )}
        </Field>
        <Field id="sp-type" label={t('assistance.type')} required error={err('type')}>
          {(id, a) => (
            <select id={id} {...a} value={f.type} onChange={(e) => set('type', e.target.value as AssistanceType)}>
              <option value="">{t('assistance.chooseOption')}</option>
              {ASSISTANCE_TYPES.map((x) => <option key={x} value={x}>{t(`assistance.types.${x}`)}</option>)}
            </select>
          )}
        </Field>
        {f.type === 'other' && (
          <Field id="sp-type-other" label={t('assistance.typeOther')} required error={err('typeOther')}>
            {(id, a) => <TextInput id={id} {...a} value={f.typeOther} onValueChange={(v) => set('typeOther', v)} />}
          </Field>
        )}
        <Field id="sp-method" label={t('assistance.method')} required error={err('method')}>
          {(id, a) => (
            <select id={id} {...a} value={f.method} onChange={(e) => set('method', e.target.value as AssistanceMethod)}>
              <option value="">{t('assistance.chooseOption')}</option>
              {ASSISTANCE_METHODS.map((x) => <option key={x} value={x}>{t(`assistance.methods.${x}`)}</option>)}
            </select>
          )}
        </Field>
        {f.method === 'in_kind' && (
          <>
            <Field id="sp-item" label={t('assistance.item')} required error={err('item')}>
              {(id, a) => <TextInput id={id} {...a} value={f.item} onValueChange={(v) => set('item', v)} />}
            </Field>
            <Field id="sp-quantity" label={t('assistance.quantity')} required error={err('quantity')}>
              {(id, a) => <NumberInput id={id} {...a} inputMode="numeric" value={f.quantity} onValueChange={(v) => set('quantity', v)} />}
            </Field>
          </>
        )}
        <Field id="sp-amount" label={t('ledger.f.amount')} required error={err('amount')}>
          {(id, a) => <NumberInput id={id} {...a} value={f.amount} onValueChange={(v) => set('amount', v)} />}
        </Field>
        <Field id="sp-currency" label={t('ledger.f.currency')} required>
          {(id, a) => (
            <select id={id} {...a} value={f.currency} onChange={(e) => set('currency', e.target.value as CurrencyCode)}>
              {currencyChoices(p.local, p.held).map((c) => <option key={c} value={c}>{currencyLabel(t, c)}</option>)}
            </select>
          )}
        </Field>
        <Field id="sp-date" label={t('assistance.date')} required error={err('eventDate')}>
          {(id, a) => <input id={id} {...a} type="date" dir="ltr" max={p.today} value={f.eventDate} onChange={(e) => set('eventDate', e.target.value)} />}
        </Field>
        <Field id="sp-reference" label={t('assistance.reference')}>
          {(id, a) => <TextInput id={id} {...a} placeholder={t('assistance.referencePlaceholder')} value={f.reference} onValueChange={(v) => set('reference', v)} />}
        </Field>
        <div className="lg-wide">
          <Field id="sp-notes" label={t('assistance.notes')}>
            {(id, a) => <><textarea id={id} {...a} rows={2} dir="auto" value={f.notes} onChange={(e) => set('notes', e.target.value)} /><NoNames /></>}
          </Field>
        </div>
        {asksReason && (
          <div className="lg-wide">
            <Field id="sp-dup" label={t('assistance.duplicateReason')} required error={tried && !f.duplicateReason.trim() ? t('assistance.err.required') : undefined}>
              {(id, a) => <><TextInput id={id} {...a} value={f.duplicateReason} onValueChange={(v) => set('duplicateReason', v)} /><NoNames /></>}
            </Field>
          </div>
        )}
      </div>
      <p className="lg-panel-help">{t('ledger.spend.note')}</p>
    </Panel>
  );
}
