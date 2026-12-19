import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { PHASE_4B_PURPOSES } from '@bms/shared';
import { api } from '../../api/client';
import { nameFor, useCountries } from '../../api/hooks';
import { Badge } from '../../ui/Badge';
import { Field, Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { TableWrap } from '../../ui/TableWrap';
import { TestMessageDialog } from './TestMessage';
import { BASE, SETTINGS_KEY, useErrorText, type CountryMappings, type Flag, type Sender, type Settings, type Template } from './messaging-api';

const LANGS = ['ar', 'en'] as const;
const WHATSAPP_KINDS = ['whatsapp', 'messaging_service'];
const SMS_KINDS = ['sms_number', 'sms_alpha', 'messaging_service'];
const cell = (purpose: string, language: string) => `${purpose}/${language}`;

/** The sender picker's options: the right kinds, plus the chosen one even if it is no longer listed (it stays selected). */
function senderOptions(senders: Sender[], kinds: string[], chosen: string | null): Sender[] {
  const list = senders.filter((s) => kinds.includes(s.kind));
  return chosen && !list.some((s) => s.sid === chosen) ? [...list, { sid: chosen, kind: '', address: null, state: 'missing', lastSeenAt: '' }] : list;
}

function FlagLine({ flag }: { flag: Flag }) {
  const { t } = useTranslation();
  const key = flag.kind === 'template' ? 'flagTemplate' : flag.kind === 'whatsapp_sender' ? 'flagWhatsapp' : 'flagSms';
  const where = flag.purpose && flag.language ? `${t(`messaging.purposes.${flag.purpose}`)} (${t(`messaging.languages.${flag.language}`)}): ` : '';
  return (
    <li className="ms-flag">
      <Badge tone="warn" compact>{t(`messaging.states.${flag.state}`, { defaultValue: flag.state })}</Badge>
      <span>{where}{t(`messaging.mappings.${key}`, { ref: flag.ref, state: t(`messaging.states.${flag.state}`, { defaultValue: flag.state }) })}</span>
    </li>
  );
}

/** One country's senders and purpose x language templates, edited as a whole and saved together. */
function CountryEditor({ country, data, flags }: { country: CountryMappings; data: Settings; flags: Flag[] }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errText = useErrorText();
  const [wa, setWa] = useState(country.whatsappSenderSid ?? '');
  const [sms, setSms] = useState(country.smsSenderSid ?? '');
  const [picked, setPicked] = useState<Record<string, string>>(() => Object.fromEntries(country.mappings.map((m) => [cell(m.purpose, m.language), m.contentSid])));
  const [saved, setSaved] = useState(false);
  const edit = () => { setSaved(false); save.reset(); };

  const save = useMutation({
    mutationFn: () => api<Pick<Settings, 'senders' | 'templates' | 'countries' | 'flags'>>(`${BASE}/mappings`, {
      method: 'PUT',
      json: {
        countryId: country.countryId, whatsappSenderSid: wa || null, smsSenderSid: sms || null,
        mappings: PHASE_4B_PURPOSES.flatMap((purpose) => LANGS.flatMap((language) => {
          const contentSid = picked[cell(purpose, language)];
          return contentSid ? [{ purpose, language, contentSid }] : [];
        })),
      },
    }),
    onSuccess: async (overview) => {
      qc.setQueryData<Settings>(SETTINGS_KEY, (old) => (old ? { ...old, ...overview } : old));
      setSaved(true);
      await qc.invalidateQueries({ queryKey: SETTINGS_KEY });
    },
  });

  const senderSelect = (id: string, label: string, kinds: string[], value: string, onChange: (v: string) => void) => (
    <Field id={id} label={label}>
      {(i, a) => (
        <select id={i} {...a} value={value} onChange={(e) => { onChange(e.target.value); edit(); }}>
          <option value="">{t('messaging.mappings.none')}</option>
          {senderOptions(data.senders, kinds, value || null).map((s) => (
            <option key={s.sid} value={s.sid}>{`${s.address ?? s.sid} (${s.kind ? t(`messaging.kinds.${s.kind}`, { defaultValue: s.kind }) : s.sid}, ${t(`messaging.states.${s.state}`, { defaultValue: s.state })})`}</option>
          ))}
        </select>
      )}
    </Field>
  );

  const options = (language: string, chosen: string | undefined): Template[] => {
    const list = data.templates.filter((x) => x.language.toLowerCase().startsWith(language));
    if (chosen && !list.some((x) => x.contentSid === chosen)) {
      const known = data.templates.find((x) => x.contentSid === chosen);
      return [...list, known ?? { contentSid: chosen, name: chosen, language, variables: [], body: null, whatsappState: 'missing', lastSeenAt: '' }];
    }
    return list;
  };
  const flagged = new Set(flags.filter((f) => f.kind === 'template').map((f) => cell(f.purpose ?? '', f.language ?? '')));

  return (
    <div className="ms-stack">
      <div className="grid ms-fields">
        {senderSelect('ms-map-wa', t('messaging.mappings.whatsappSender'), WHATSAPP_KINDS, wa, setWa)}
        {senderSelect('ms-map-sms', t('messaging.mappings.smsSender'), SMS_KINDS, sms, setSms)}
      </div>
      {flags.length > 0 && (
        <div className="ms-flags" role="group" aria-label={t('messaging.mappings.flagsTitle')}>
          <h3>{t('messaging.mappings.flagsTitle')}</h3>
          <ul>{flags.map((f) => <FlagLine key={`${f.kind}/${f.purpose}/${f.language}/${f.ref}`} flag={f} />)}</ul>
        </div>
      )}
      <TableWrap>
        <table className="table ms-table">
          <thead><tr><th scope="col">{t('messaging.mappings.purpose')}</th>{LANGS.map((l) => <th key={l} scope="col">{t('messaging.mappings.template')} · {t(`messaging.languages.${l}`)}</th>)}</tr></thead>
          <tbody>
            {PHASE_4B_PURPOSES.map((purpose) => (
              <tr key={purpose}>
                <th scope="row">{t(`messaging.purposes.${purpose}`)}</th>
                {LANGS.map((language) => {
                  const k = cell(purpose, language);
                  return (
                    <td key={language} className={flagged.has(k) ? 'ms-flagged' : undefined}>
                      <select
                        aria-label={`${t(`messaging.purposes.${purpose}`)} (${t(`messaging.languages.${language}`)})`}
                        value={picked[k] ?? ''}
                        onChange={(e) => { setPicked((p) => ({ ...p, [k]: e.target.value })); edit(); }}
                      >
                        <option value="">{t('messaging.mappings.notMapped')}</option>
                        {options(language, picked[k]).map((x) => <option key={x.contentSid} value={x.contentSid}>{`${x.name} · ${t(`messaging.states.${x.whatsappState}`, { defaultValue: x.whatsappState })}`}</option>)}
                      </select>
                      {flagged.has(k) && picked[k] && <div className="ms-sid"><Ltr>{picked[k]}</Ltr></div>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {save.isError && <Notice kind="error">{errText(save.error)}</Notice>}
      {saved && <Notice kind="ok">{t('messaging.mappings.savedNotice')}</Notice>}
      <div className="ms-actions">
        <button type="button" className="primary" disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? t('messaging.mappings.saving') : t('messaging.mappings.save')}</button>
      </div>
    </div>
  );
}

/** Senders and templates per country; the Test message dialog opens from here. */
export function Mappings({ data }: { data: Settings }) {
  const { t, i18n } = useTranslation();
  const countries = useCountries().data?.items ?? [];
  const [chosen, setChosen] = useState(data.countries[0]?.countryId ?? '');
  const [testing, setTesting] = useState(false);
  const country = data.countries.find((c) => c.countryId === chosen) ?? data.countries[0];
  const nameOf = (c: CountryMappings) => { const row = countries.find((x) => x.id === c.countryId); return row ? nameFor(row, i18n.language) : c.code; };
  if (!country) return <div className="card"><p className="ms-help">{t('messaging.mappings.noCountries')}</p></div>;
  const flags = data.flags.filter((f) => f.countryId === country.countryId);
  return (
    <section className="card" aria-labelledby="ms-map-h">
      <div className="ms-head">
        <h2 id="ms-map-h">{t('messaging.mappings.title')}</h2>
        <button type="button" onClick={() => setTesting(true)}>{t('messaging.testMessage.open')}</button>
      </div>
      <p className="ms-help">{t('messaging.mappings.help')}</p>
      <Field id="ms-map-country" label={t('messaging.mappings.country')}>
        {(i, a) => (
          <select id={i} {...a} value={country.countryId} onChange={(e) => setChosen(e.target.value)}>
            {data.countries.map((c) => <option key={c.countryId} value={c.countryId}>{nameOf(c)}</option>)}
          </select>
        )}
      </Field>
      {/* Keyed by what the server holds, so a save or a reload starts the editor from the saved state. */}
      <CountryEditor key={`${country.countryId}:${JSON.stringify([country.whatsappSenderSid, country.smsSenderSid, country.mappings])}`} country={country} data={data} flags={flags} />
      {testing && <TestMessageDialog data={data} countryName={nameOf} initialCountryId={country.countryId} onClose={() => setTesting(false)} />}
    </section>
  );
}
