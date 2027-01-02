import { lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { createBrowserRouter, Navigate, type RouteObject } from 'react-router-dom';
import { Audit } from '../features/audit/Audit';
import { Login } from '../features/auth/Login';
import { RequirePermission } from '../features/auth/RequirePermission';
import { RequireAuth } from '../features/auth/RequireAuth';
import { hasPermission, useMe } from '../features/auth/me';
import { Countries } from '../features/countries/Countries';
import { Rates } from '../features/rates/Rates';
import { Users } from '../features/users/Users';
import { PageHeader } from '../ui/PageHeader';
import { LEDGER_PERMISSIONS, USERS_PERMISSIONS, type Section } from './nav';
import { Shell } from './Shell';

export interface RouteHandle { section: Section }

// The intake form (and the zod schemas and zakat engine it pulls in) stays out of the starting bundle.
const Intake = lazy(() => import('../features/intake/Intake').then((m) => ({ default: m.Intake })));
const ProgramFit = lazy(() => import('../features/intake/ProgramFit').then((m) => ({ default: m.ProgramFit })));

const Beneficiaries = lazy(() => import('../features/beneficiaries/Beneficiaries').then((m) => ({ default: m.Beneficiaries })));
const HomeMatches = lazy(() => import('../features/home-matches/HomeMatches').then((m) => ({ default: m.HomeMatches })));
const ByProgram = lazy(() => import('../features/beneficiaries/ByProgram').then((m) => ({ default: m.ByProgram })));
const Household = lazy(() => import('../features/beneficiaries/Household').then((m) => ({ default: m.Household })));

// Zakat settings are for the two locked roles only; the page stays out of the starting bundle.
const ZakatSettings = lazy(() => import('../features/zakat/ZakatSettings').then((m) => ({ default: m.ZakatSettings })));

// The review queue and the import screen are opened rarely; both stay out of the starting bundle.
const Review = lazy(() => import('../features/review/Review').then((m) => ({ default: m.Review })));
const Import = lazy(() => import('../features/import/Import').then((m) => ({ default: m.Import })));

// Log assistance (money, Phase 3a) stays out of the starting bundle.
const LogAssistance = lazy(() => import('../features/assistance/LogAssistance').then((m) => ({ default: m.LogAssistance })));

// Wakalah & held zakat (money, Phase 3a) is Finance's screen and stays out of the starting bundle.
const Locations = lazy(() => import('../features/locations/Locations').then((m) => ({ default: m.Locations })));
const DistributionDetail = lazy(() => import('../features/distributions/DistributionDetail').then((m) => ({ default: m.DistributionDetail })));
const DistributionsList = lazy(() => import('../features/distributions/DistributionsList').then((m) => ({ default: m.DistributionsList })));
const NewDistribution = lazy(() => import('../features/distributions/DistributionForm').then((m) => ({ default: m.NewDistribution })));
const EditDistribution = lazy(() => import('../features/distributions/DistributionForm').then((m) => ({ default: m.EditDistribution })));
// The online scan screen (Phase 3b) stays out of the starting bundle.
const ScanDistribution = lazy(() => import('../features/distributions/ScanDistribution').then((m) => ({ default: m.ScanDistribution })));
// Printing (Phase 3b): the A4 sign sheet and the cards; the QR library loads only when a card is issued.
const PrintSheet = lazy(() => import('../features/distributions/PrintSheet').then((m) => ({ default: m.PrintSheet })));
const IdCardPrint = lazy(() => import('../features/beneficiaries/IdCardPrint').then((m) => ({ default: m.IdCardPrint })));
const TokenBatchPrint = lazy(() => import('../features/beneficiaries/TokenBatchPrint').then((m) => ({ default: m.TokenBatchPrint })));
const DocumentTypes = lazy(() => import('../features/document-types/DocumentTypes').then((m) => ({ default: m.DocumentTypes })));
const Partners = lazy(() => import('../features/partners/Partners').then((m) => ({ default: m.Partners })));
const Ledger = lazy(() => import('../features/ledger/Ledger').then((m) => ({ default: m.Ledger })));
const LedgerPerson = lazy(() => import('../features/ledger/LedgerPerson').then((m) => ({ default: m.LedgerPerson })));
// The dashboard (Phase 4a) stays out of the starting bundle.
const Dashboard = lazy(() => import('../features/dashboard/Dashboard').then((m) => ({ default: m.Dashboard })));
// The Twilio settings page (System Admin, Phase 4b) stays out of the starting bundle.
const Programs = lazy(() => import('../features/programs/Programs').then((m) => ({ default: m.Programs })));
const ProgramBacklog = lazy(() => import('../features/review/ProgramBacklog').then((m) => ({ default: m.ProgramBacklog })));
const ProgramSettings = lazy(() => import('../features/programs/ProgramSettings').then((m) => ({ default: m.ProgramSettings })));
const FormSettings = lazy(() => import('../features/form-settings/FormSettings').then((m) => ({ default: m.FormSettings })));
const Tags = lazy(() => import('../features/tags/Tags').then((m) => ({ default: m.Tags })));
const TwilioSettings = lazy(() => import('../features/messaging-settings/TwilioSettings').then((m) => ({ default: m.TwilioSettings })));
const EmailTemplatesPage = lazy(() => import('../features/email-templates/EmailTemplatesPage').then((m) => ({ default: m.EmailTemplatesPage })));
// The Messages page (Phase 4b) stays out of the starting bundle.
const InvitationsPage = lazy(() => import('../features/invitations/InvitationsPage').then((m) => ({ default: m.InvitationsPage })));
// The legacy consent migration (System Admin) and the consent follow-up items (System Admin, Country Manager) stay out of the starting bundle.
const ConsentMigrationPage = lazy(() => import('../features/consent-migration/ConsentMigrationPage').then((m) => ({ default: m.ConsentMigrationPage })));
const ExceptionsPage = lazy(() => import('../features/consent-migration/ExceptionsPage').then((m) => ({ default: m.ExceptionsPage })));
const MessagesPage = lazy(() => import('../features/messages/MessagesPage').then((m) => ({ default: m.MessagesPage })));
// Settings (Profile and Security) stays out of the starting bundle; Security pulls in the QR code library on its own.
const Settings = lazy(() => import('../features/account/Settings').then((m) => ({ default: m.Settings })));

// The component gallery (/__ui) is for visual tests only: e2e builds register it, release builds emit no chunk for it.
// The condition is replaced at build time, so a release build drops the import (and the chunk) entirely.
const Gallery = import.meta.env.VITE_E2E === '1' ? lazy(() => import('../ui/Gallery').then((m) => ({ default: m.Gallery }))) : null;
const galleryRoutes: RouteObject[] = Gallery ? [{ path: '/__ui', element: <Suspense fallback={<Loading />}><Gallery /></Suspense> }] : [];

/** The fallback while a lazy screen loads: the page header slot, so the layout does not jump. */
function Loading() {
  const { t } = useTranslation();
  return (
    <section className="page" aria-busy="true">
      <PageHeader title={t('common.loading')} />
    </section>
  );
}

/** Home for users without the dashboard permission: the page header only. */
function Home() {
  const { t } = useTranslation();
  return (
    <section className="page">
      <PageHeader title={t('home.welcome', { name: t('app.name') })} />
    </section>
  );
}

/** `/`: the dashboard for holders of `dashboard` (in any country), the plain Home header for everyone else. */
function Landing() {
  const me = useMe().data;
  return hasPermission(me, 'dashboard') ? <Suspense fallback={<Loading />}><Dashboard /></Suspense> : <Home />;
}

/** `handle.section` picks the tab row the shell shows above the page (src/app/nav.ts). Paths do not change. */
const ADMIN: RouteHandle = { section: 'admin' };
const BENEFICIARIES: RouteHandle = { section: 'beneficiaries' };

export const routes: RouteObject[] = [
  { path: '/login', element: <Login /> },
  ...galleryRoutes,
  {
    element: <RequireAuth />,
    children: [
      {
        element: <Shell />,
        children: [
          { path: '/', element: <Landing /> },
          { path: '/beneficiaries', handle: BENEFICIARIES, element: <RequirePermission permission="beneficiaries" title="beneficiaries.title"><Suspense fallback={<Loading />}><Beneficiaries /></Suspense></RequirePermission> },
          { path: '/beneficiaries/by-program', handle: BENEFICIARIES, element: <RequirePermission permission="beneficiaries" title="byProgram.title"><Suspense fallback={<Loading />}><ByProgram /></Suspense></RequirePermission> },
          { path: '/beneficiaries/:id', element: <RequirePermission permission="records" title="beneficiaries.household"><Suspense fallback={<Loading />}><Household /></Suspense></RequirePermission> },
          { path: '/home-matches', handle: BENEFICIARIES, element: <RequirePermission permission="beneficiaries" title="homeMatches.title"><Suspense fallback={<Loading />}><HomeMatches /></Suspense></RequirePermission> },
          { path: '/review', handle: BENEFICIARIES, element: <Suspense fallback={<Loading />}><Review /></Suspense> },
          { path: '/invitations', handle: BENEFICIARIES, element: <RequirePermission permission="invitations" title="invitations.title" naming><Suspense fallback={<Loading />}><InvitationsPage /></Suspense></RequirePermission> },
          { path: '/program-backlog', handle: BENEFICIARIES, element: <RequirePermission permission="beneficiaries" title="programBacklog.title" naming><Suspense fallback={<Loading />}><ProgramBacklog /></Suspense></RequirePermission> },
          { path: '/import', handle: BENEFICIARIES, element: <Suspense fallback={<Loading />}><Import /></Suspense> },
          { path: '/intake', element: <RequirePermission permission="intake" title="intake.title"><Suspense fallback={<Loading />}><Intake /></Suspense></RequirePermission> },
          { path: '/intake/program-fit/:id', element: <RequirePermission permission={['intake', 'records']} title="programFit.title" naming><Suspense fallback={<Loading />}><ProgramFit /></Suspense></RequirePermission> },
          { path: '/assistance/new', element: <RequirePermission permission="assistance_log" title="assistance.title"><Suspense fallback={<Loading />}><LogAssistance /></Suspense></RequirePermission> },
          { path: '/ledger', element: <RequirePermission permission={LEDGER_PERMISSIONS} title="ledger.title"><Suspense fallback={<Loading />}><Ledger /></Suspense></RequirePermission> },
          { path: '/ledger/:personId', element: <RequirePermission permission={LEDGER_PERMISSIONS} title="ledger.title"><Suspense fallback={<Loading />}><LedgerPerson /></Suspense></RequirePermission> },
          { path: '/distributions', element: <RequirePermission permission={['distributions', 'distributions_view']} title="distributions.list.title" naming><Suspense fallback={<Loading />}><DistributionsList /></Suspense></RequirePermission> },
          { path: '/distributions/new', element: <RequirePermission permission="distributions" title="distributions.form.newTitle" naming><Suspense fallback={<Loading />}><NewDistribution /></Suspense></RequirePermission> },
          { path: '/distributions/:id', element: <RequirePermission permission={['distributions', 'distributions_view']} title="distributions.detail.title" naming><Suspense fallback={<Loading />}><DistributionDetail /></Suspense></RequirePermission> },
          { path: '/distributions/:id/edit', element: <RequirePermission permission="distributions" title="distributions.form.editTitle" naming><Suspense fallback={<Loading />}><EditDistribution /></Suspense></RequirePermission> },
          { path: '/locations', element: <RequirePermission permission={['locations', 'distributions']} title="locations.title" naming><Suspense fallback={<Loading />}><Locations /></Suspense></RequirePermission> },
          { path: '/distributions/:id/scan', element: <RequirePermission permission="distributions" title="scan.eyebrow" naming><Suspense fallback={<Loading />}><ScanDistribution /></Suspense></RequirePermission> },
          { path: '/distributions/:id/print', element: <RequirePermission permission="distributions" title="distributions.print.title" naming><Suspense fallback={<Loading />}><PrintSheet /></Suspense></RequirePermission> },
          { path: '/distributions/:id/tokens/print', element: <RequirePermission permission="distributions" title="tokens.title" naming><Suspense fallback={<Loading />}><TokenBatchPrint /></Suspense></RequirePermission> },
          { path: '/households/:id/id-card', element: <RequirePermission permission={['records_edit', 'distributions']} title="idCard.title" naming><Suspense fallback={<Loading />}><IdCardPrint /></Suspense></RequirePermission> },
          { path: '/partners', handle: ADMIN, element: <RequirePermission permission="partners" title="partners.title" naming><Suspense fallback={<Loading />}><Partners /></Suspense></RequirePermission> },
          { path: '/document-types', handle: ADMIN, element: <RequirePermission permission="document_types" title="documentTypes.title"><Suspense fallback={<Loading />}><DocumentTypes /></Suspense></RequirePermission> },
          { path: '/tags', handle: ADMIN, element: <RequirePermission permission="tags" title="tags.title"><Suspense fallback={<Loading />}><Tags /></Suspense></RequirePermission> },
          { path: '/form-settings', handle: ADMIN, element: <RequirePermission permission="form_editor" title="formSettings.title"><Suspense fallback={<Loading />}><FormSettings /></Suspense></RequirePermission> },
          { path: '/zakat-settings', handle: ADMIN, element: <RequirePermission permission="zakat_settings" title="zakat.settings.title"><Suspense fallback={<Loading />}><ZakatSettings /></Suspense></RequirePermission> },
          { path: '/users', handle: ADMIN, element: <RequirePermission permission={USERS_PERMISSIONS} title="users.title"><Users /></RequirePermission> },
          { path: '/countries', handle: ADMIN, element: <Countries /> },
          { path: '/programs', element: <RequirePermission permission={['programs', 'programs_view']} title="programs.title"><Suspense fallback={<Loading />}><Programs /></Suspense></RequirePermission> },
          { path: '/program-settings', handle: ADMIN, element: <RequirePermission permission="programs" title="programs.settings.title"><Suspense fallback={<Loading />}><ProgramSettings /></Suspense></RequirePermission> },
          { path: '/rates', handle: ADMIN, element: <Rates /> },
          { path: '/audit', handle: ADMIN, element: <RequirePermission permission="audit" title="audit.title"><Audit /></RequirePermission> },
          { path: '/messages', element: <RequirePermission permission="messages" title="messages.title" naming><Suspense fallback={<Loading />}><MessagesPage /></Suspense></RequirePermission> },
          { path: '/settings/messaging', handle: ADMIN, element: <RequirePermission permission="messaging_settings" title="messaging.title"><Suspense fallback={<Loading />}><TwilioSettings /></Suspense></RequirePermission> },
          { path: '/settings/emails', handle: ADMIN, element: <RequirePermission permission={['messages', 'messaging_settings']} title="emailTemplates.title" naming><Suspense fallback={<Loading />}><EmailTemplatesPage /></Suspense></RequirePermission> },
          { path: '/consent-migration', handle: ADMIN, element: <RequirePermission permission="consent_migration" title="consentMigration.title" naming><Suspense fallback={<Loading />}><ConsentMigrationPage /></Suspense></RequirePermission> },
          { path: '/consent-exceptions', handle: BENEFICIARIES, element: <RequirePermission permission={['consent_migration', 'approve_overrides']} title="consentFollowUp.title" naming><Suspense fallback={<Loading />}><ExceptionsPage /></Suspense></RequirePermission> },
          { path: '/settings', element: <Suspense fallback={<Loading />}><Settings /></Suspense> },
          { path: '/account/two-step', element: <Navigate to="/settings?tab=security" replace /> },
        ],
      },
    ],
  },
];

export const createRouter = () => createBrowserRouter(routes);
