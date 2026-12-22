import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { nameFor, useCountries } from '../api/hooks';
import { PageHeader } from '../ui/PageHeader';
import { SectionNav } from './SectionNav';
import { useWorkspace } from './workspace';
import { WorkspaceNotice } from './WorkspaceGate';

/** The line above the title: "Palestine – Gaza · records" in one country, only the second half under All countries. */
export function useBeneficiaryPlace(inKey: string, allKey: string): string {
  const { t, i18n } = useTranslation();
  const ws = useWorkspace().value;
  const country = useCountries().data?.items.find((c) => c.id === ws);
  return country ? t(inKey, { country: nameFor(country, i18n.language) }) : t(allKey);
}

/**
 * The top of every beneficiary view (Beneficiaries.dc.html): "Country · records", the title, a line under it, the actions, then the tab row.
 * `children` go between the header and the tabs (the invite panel). `title` is for the pages behind "More" and Possible same home.
 */
export function BeneficiaryHeader({ eyebrow, title, subtitle, actions, children }: { eyebrow?: string; title?: string; subtitle?: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  const { t } = useTranslation();
  const place = useBeneficiaryPlace('beneficiaries.eyebrowIn', 'beneficiaries.eyebrow');
  return (
    <>
      <PageHeader eyebrow={eyebrow ?? place} title={title ?? t('beneficiaries.title')} subtitle={subtitle} actions={actions} />
      {children}
      <SectionNav section="beneficiaries" />
    </>
  );
}

/** A beneficiary view when the workspace gives it no country: the same header and tabs, then why. */
export function BeneficiaryGate({ className, title, kind, forbidden }: { className: string; title?: string; kind: 'pick' | 'forbidden'; forbidden?: string }) {
  return (
    <section className={className}>
      <BeneficiaryHeader title={title} />
      <WorkspaceNotice kind={kind} forbidden={forbidden} />
    </section>
  );
}
