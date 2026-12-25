import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Money, PAYOUT_METHODS, type CurrencyCode, type PayoutMethod } from '@bms/shared';
import { formatDay, formatMoney } from '../../i18n/format';
import { Field } from '../../ui/Field';
import { NoNames } from '../../ui/NoNames';
import { Ltr } from '../../ui/Ltr';
import { TextInput } from '../../ui/inputs';
import {
  dueBalances, openBalances, otherLiveWakalahs, payoutDuePayload, revokePayload, validatePayout, type Holder, type PayoutForm,
} from './ledger-model';
import { errorOf, hasErrors, Panel, type PanelProps } from './panel';
import { useLedgerPost } from './useLedgerPost';

const emptyPayout = (): PayoutForm => ({ method: 'cash', reference: '', reason: '' });

/** The method, reference and reason fields both payouts share. */
function PayoutFields({ f, set, errors, prefix }: { f: PayoutForm; set: <K extends keyof PayoutForm>(k: K, v: PayoutForm[K]) => void; errors: ReturnType<typeof validatePayout>; prefix: string }) {
  const { t } = useTranslation();
  return (
    <>
      <Field id={`${prefix}-method`} label={t('ledger.payout.method')} required>
        {(id, a) => (
          <select id={id} {...a} value={f.method} onChange={(e) => set('method', e.target.value as PayoutMethod)}>
            {PAYOUT_METHODS.map((m) => <option key={m} value={m}>{t(`assistance.methods.${m}`)}</option>)}
          </select>
        )}
      </Field>
      <Field id={`${prefix}-ref`} label={t('assistance.reference')}>
        {(id, a) => <TextInput id={id} {...a} placeholder={t('assistance.referencePlaceholder')} value={f.reference} onValueChange={(v) => set('reference', v)} />}
      </Field>
      <div className="lg-wide">
        <Field id={`${prefix}-reason`} label={t('ledger.f.reason')} required error={errorOf(t, errors.reason)}>
          {(id, a) => <><TextInput id={id} {...a} value={f.reason} onValueChange={(v) => set('reason', v)} /><NoNames /></>}
        </Field>
      </div>
    </>
  );
}

/**
 * "Revoke wakalah & pay out balance": two steps. The form asks how and why; the confirm step then says exactly what leaves,
 * per currency (when this is the person's last live wakalah), before anything is posted. The API revokes, pays out every
 * currency and closes the accounts in one transaction, or does nothing.
 */
export function RevokePayoutDialog(p: PanelProps & { holder: Holder; name: string; refreshing: boolean }) {
  const { t } = useTranslation();
  const revocable = p.holder.wakalahs.filter((w) => w.status !== 'revoked');
  const [wakalahId, setWakalahId] = useState(revocable.find((w) => w.status === 'active')?.id ?? revocable[0]?.id ?? '');
  const [f, setF] = useState<PayoutForm>(emptyPayout);
  const set = <K extends keyof PayoutForm>(k: K, v: PayoutForm[K]) => setF((x) => ({ ...x, [k]: v }));
  const [confirming, setConfirming] = useState(false);
  const [tried, setTried] = useState(false);
  const { post, busy, failure } = useLedgerPost(p.countryId, '/api/ledger/revoke-payout', 'revoke', p.lang, () => p.onDone(t('ledger.saved.revoke')));
  const errors = tried ? validatePayout(f) : {};
  const lastOne = wakalahId !== '' && !otherLiveWakalahs(p.holder, wakalahId, p.today);
  const amounts = lastOne ? openBalances(p.holder.held) : [];

  if (revocable.length === 0) {
    return (
      <Panel id="revoke" title={t('ledger.revoke.title')} failure={null} busy={false} submitLabel={t('common.cancel')} onSubmit={p.onClose} onClose={p.onClose}>
        <p className="lg-panel-help">{t('ledger.revoke.none')}</p>
      </Panel>
    );
  }
  const next = () => {
    setTried(true);
    if (hasErrors(validatePayout(f))) return;
    setConfirming(true);
  };
  if (!confirming) {
    return (
      <Panel id="revoke" title={t('ledger.revoke.title')} help={t('ledger.revoke.help')} failure={null} busy={false} submitLabel={t('ledger.revoke.continue')} onSubmit={next} onClose={p.onClose}>
        <div className="lg-grid">
          {revocable.length > 1 && (
            <div className="lg-wide">
              <Field id="rv-wakalah" label={t('ledger.revoke.which')} required>
                {(id, a) => (
                  <select id={id} {...a} value={wakalahId} onChange={(e) => setWakalahId(e.target.value)}>
                    {revocable.map((w) => (
                      <option key={w.id} value={w.id}>{t('ledger.revoke.option', { from: formatDay(w.validFrom, p.lang), scopes: w.scopes.map((s) => t(`intake.wakalah.scope.${s}`)).join(p.lang === 'ar' ? '، ' : ', ') })}</option>
                    ))}
                  </select>
                )}
              </Field>
            </div>
          )}
          <PayoutFields f={f} set={set} errors={errors} prefix="rv" />
        </div>
      </Panel>
    );
  }
  return (
    <Panel
      id="revoke" title={t('ledger.revoke.confirmTitle')} failure={failure} busy={busy || p.refreshing} submitLabel={t(amounts.length ? 'ledger.revoke.confirmPay' : 'ledger.revoke.confirmRevoke')}
      onSubmit={() => void post(revokePayload(wakalahId, f))} onClose={() => setConfirming(false)} submitTone="danger"
    >
      <div className="tile tone-warn lg-confirm" data-testid="revoke-confirm">
        {amounts.length > 0 ? (
          <>
            <p className="lg-panel-help">{t('ledger.revoke.willPay', { name: p.name, method: t(`assistance.methods.${f.method}`) })}</p>
            <ul>
              {amounts.map((b) => <li key={b.currency}><Ltr>{formatMoney(Money.parse(b.held, b.currency), p.lang)}</Ltr></li>)}
            </ul>
            <p className="lg-panel-help">{t('ledger.revoke.willClose')}</p>
          </>
        ) : lastOne ? (
          <p className="lg-panel-help">{t('ledger.revoke.nothingHeld', { name: p.name })}</p>
        ) : (
          <p className="lg-panel-help">{t('ledger.revoke.otherStays', { name: p.name })}</p>
        )}
      </div>
    </Panel>
  );
}

/** "Pay out what is owed": the payout_due balance of one currency (a reversed spend after the account closed), paid out in full. */
export function PayoutDueDialog(p: PanelProps) {
  const { t } = useTranslation();
  const due = dueBalances(p.held);
  const [currency, setCurrency] = useState<CurrencyCode>(due[0]?.currency ?? p.local);
  const [f, setF] = useState<PayoutForm>(emptyPayout);
  const set = <K extends keyof PayoutForm>(k: K, v: PayoutForm[K]) => setF((x) => ({ ...x, [k]: v }));
  const [tried, setTried] = useState(false);
  const { post, busy, failure } = useLedgerPost(p.countryId, '/api/ledger/payout-due', 'payout', p.lang, () => p.onDone(t('ledger.saved.payoutDue')));
  const errors = tried ? validatePayout(f) : {};
  const owed = due.find((b) => b.currency === currency);
  const submit = () => {
    setTried(true);
    if (hasErrors(validatePayout(f))) return;
    void post(payoutDuePayload(p.personId, currency, f), { from: currency });
  };
  return (
    <Panel id="payout-due" title={t('ledger.payoutDue.title')} help={owed ? t('ledger.payoutDue.help', { amount: formatMoney(Money.parse(owed.payoutDue, owed.currency), p.lang) }) : t('ledger.payoutDue.none')} failure={failure} busy={busy} submitLabel={t('ledger.payoutDue.submit')} onSubmit={submit} onClose={p.onClose}>
      <div className="lg-grid">
        {due.length > 1 && (
          <Field id="pd-currency" label={t('ledger.f.currency')} required>
            {(id, a) => (
              <select id={id} {...a} value={currency} onChange={(e) => setCurrency(e.target.value as CurrencyCode)}>
                {due.map((b) => <option key={b.currency} value={b.currency}>{t(`assistance.currencies.${b.currency}`)}</option>)}
              </select>
            )}
          </Field>
        )}
        <PayoutFields f={f} set={set} errors={errors} prefix="pd" />
      </div>
    </Panel>
  );
}
