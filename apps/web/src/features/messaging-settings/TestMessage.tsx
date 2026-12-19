import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation } from '@tanstack/react-query';
import { PHASE_4B_PURPOSES } from '@bms/shared';
import { api } from '../../api/client';
import { Field, Notice } from '../../ui/Field';
import { NumberInput } from '../../ui/inputs';
import { BASE, useErrorText, type CountryMappings, type Settings } from './messaging-api';

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
const CHANNELS = ['whatsapp', 'sms'] as const;

/** Tab stays inside the dialog; Escape closes it. */
function trapKeys(e: KeyboardEvent<HTMLElement>, onClose: () => void) {
  if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
  if (e.key !== 'Tab') return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)];
  if (items.length === 0) return;
  const first = items[0]!;
  const last = items[items.length - 1]!;
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}

/** A phone number as the API takes it: a +, then the country code and digits, no spaces. Empty when it cannot be one. */
export const e164 = (raw: string): string => {
  const s = raw.replace(/[\s\-().]/g, '');
  return /^\+[1-9]\d{6,14}$/.test(s) ? s : '';
};

/**
 * Sends one real message through Twilio, which costs money: the dialog first shows the number, the channel and that Twilio
 * will charge, and only "Send" posts, with `confirm: true`. (The route itself arrives with the outbox, Phase 4b Task 7.)
 */
export function TestMessageDialog({ data, countryName, initialCountryId, onClose }: {
  data: Settings; countryName: (c: CountryMappings) => string; initialCountryId: string; onClose: () => void;
}) {
  const { t } = useTranslation();
  const errText = useErrorText();
  const root = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState<'form' | 'confirm'>('form');
  const [number, setNumber] = useState('');
  const [countryId, setCountryId] = useState(initialCountryId);
  const [purpose, setPurpose] = useState<string>(PHASE_4B_PURPOSES[0]);
  const [channel, setChannel] = useState<string>('whatsapp');
  const valid = e164(number);
  const country = data.countries.find((c) => c.countryId === countryId);

  useEffect(() => { root.current?.querySelector<HTMLElement>('h2')?.focus(); }, []);
  const send = useMutation({
    mutationFn: () => api(`${BASE}/test-message`, { method: 'POST', json: { number: valid, countryId, purpose, channel, confirm: true } }),
  });
  const done = send.isSuccess;

  return (
    <div className="ms-backdrop">
      <div ref={root} role="dialog" aria-modal="true" aria-labelledby="ms-test-h" className="card ms-dialog" onKeyDown={(e) => trapKeys(e, onClose)}>
        <h2 id="ms-test-h" tabIndex={-1}>{step === 'confirm' && !done ? t('messaging.testMessage.confirmTitle') : t('messaging.testMessage.title')}</h2>
        {step === 'form' && (
          <>
            <Field id="ms-test-number" label={t('messaging.testMessage.number')}>
              {(i, a) => <NumberInput id={i} {...a} value={number} onValueChange={setNumber} autoComplete="off" />}
            </Field>
            <p className="ms-help">{t('messaging.testMessage.numberHint')}</p>
            <Field id="ms-test-country" label={t('messaging.testMessage.country')}>
              {(i, a) => <select id={i} {...a} value={countryId} onChange={(e) => setCountryId(e.target.value)}>{data.countries.map((c) => <option key={c.countryId} value={c.countryId}>{countryName(c)}</option>)}</select>}
            </Field>
            <Field id="ms-test-purpose" label={t('messaging.testMessage.purpose')}>
              {(i, a) => <select id={i} {...a} value={purpose} onChange={(e) => setPurpose(e.target.value)}>{PHASE_4B_PURPOSES.map((p) => <option key={p} value={p}>{t(`messaging.purposes.${p}`)}</option>)}</select>}
            </Field>
            <Field id="ms-test-channel" label={t('messaging.testMessage.channel')}>
              {(i, a) => <select id={i} {...a} value={channel} onChange={(e) => setChannel(e.target.value)}>{CHANNELS.map((c) => <option key={c} value={c}>{t(`messaging.channels.${c}`)}</option>)}</select>}
            </Field>
            <div className="ms-actions">
              <button type="button" className="primary" disabled={!valid || !country} onClick={() => setStep('confirm')}>{t('messaging.testMessage.review')}</button>
              <button type="button" className="neutral" onClick={onClose}>{t('common.cancel')}</button>
            </div>
          </>
        )}
        {step === 'confirm' && !done && (
          <>
            <p className="ms-confirm-text">
              {t('messaging.testMessage.confirmText', { purpose: t(`messaging.purposes.${purpose}`), channel: t(`messaging.channels.${channel}`), number: '\u2066' + valid + '\u2069', country: country ? countryName(country) : '' })}
            </p>
            {send.isError && <Notice kind="error">{errText(send.error)}</Notice>}
            <div className="ms-actions">
              <button type="button" className="primary" disabled={send.isPending} onClick={() => send.mutate()}>{send.isPending ? t('messaging.testMessage.sending') : t('messaging.testMessage.send')}</button>
              <button type="button" className="neutral" disabled={send.isPending} onClick={() => { send.reset(); setStep('form'); }}>{t('messaging.testMessage.back')}</button>
            </div>
          </>
        )}
        {done && (
          <>
            <Notice kind="ok">{t('messaging.testMessage.sent')}</Notice>
            <div className="ms-actions"><button type="button" className="primary" onClick={onClose}>{t('messaging.testMessage.close')}</button></div>
          </>
        )}
      </div>
    </div>
  );
}
