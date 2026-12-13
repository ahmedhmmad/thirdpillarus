# BMS UI Styling Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every existing Phase 1–2 screen of the staff web app looks like its mockup page, in English (LTR) and Arabic (RTL), at desktop and phone widths, with no change to API contracts. There are two deliberate behaviour changes. The sidebar's "Country workspace" switcher sets the country for every screen (Task 4). The Cognito hosted sign-in page carries our colours and logo (Task 6).

**Architecture:** One token sheet (CSS custom properties, with per-language overrides on `:root[lang='ar']`), one base sheet and one shared component sheet, all global plain CSS loaded by `main.tsx`, the way the repo already works. Each feature gets its own small CSS file imported by its screen module, so lazy routes carry their own CSS chunk and the entry stays small. A few presentational React primitives in `src/ui` (page header, badge, table wrapper, empty state, icons). Every screen task adds a Playwright visual spec: screenshots in `en` and `ar` at 1440 px and 360 px, plus layout and accessibility assertions that run on every OS. A small workspace context (`src/app/workspace.tsx`) holds the active country id for the whole app, and the shell renders the mockup's section tab rows (admin, beneficiary views) from route `handle`s.

**Tech Stack:** As now: React 18, Vite 5, plain CSS with logical properties (stylelint `csstools/use-logical: always`, ESLint `no-restricted-syntax` for inline styles), i18next, Playwright 1.65.2 (`toHaveScreenshot`), Vitest, size-limit; CDK `aws-cdk-lib` 2.278 (`ManagedLoginVersion`, `CfnManagedLoginBranding`) for Task 6. **No new packages.**

**Spec:** `docs/plans/2026-12-07-third-pillar-bms-design.md` (§8 Languages, RTL and performance; §1 Phases). Visual source of truth: `Third Pillar – Beneficiary Management System-project/*.dc.html` (shell: `Sidebar.dc.html`, `Main.dc.html`). Phase 2 mockup notes: `.superpowers/sdd/2026-12-11-bms-phase-2-families/mockup.md`. Runs after `fix/phase-2-search-list` merges and before Phase 3.

## Global Constraints

**Rules**
- Styling and layout only, apart from Task 4 (country workspace) and Task 6 (Cognito branding). No change to route paths, route permission gates, API endpoints, request or response shapes, form validation, or existing i18n strings. The per-screen call budget (≤2 screen calls, `me` and `countries` once) still holds.
- Every existing e2e and unit test passes. Only these are adjusted, with scoped locators (`page.getByRole('navigation', { name: … }).getByRole('link', …)`) and no weaker assertions:
  - `users.spec.ts` "navigating between screens": Countries is now in the admin tab row.
  - `zakat.spec.ts` "a user with zakat_settings sees the nav item": the item is now in the admin tab row, reached through "Admin & settings".
  - Any spec that used a per-screen country select: the select is replaced by the workspace switcher.
  Existing selectors otherwise keep working: accessible names, `data-testid`s, `.chevron`, roles. Tables stay `<table>`; tablists keep `role="tab"`/`aria-selected`.
- The active country is only ever one of the user's own countries (`me.countries`). Every `x-country-id` header a screen sends comes from the workspace or from the record's own `?country=` link, after it is checked against `me.countries`.
- Logical properties only (`inline-size`, `margin-inline-start`, `inset-inline-end`, `text-align: start`, `border-block-end`, and so on). No `left`/`right`, physical margins, padding or borders, `width`/`height` in CSS, or `box-shadow` with a horizontal offset.
- Styling lives in CSS files: `src/styles/{tokens,base,components}.css` and `src/features/<f>/<f>.css`. No inline `style` props except a computed custom property (`style={{ '--pct': '40%' }}`). No CSS modules and no CSS-in-JS.
- Colours, radii, spacing, shadows and fonts come only from tokens. A raw hex value outside `tokens.css` fails review.
- New user-facing strings get keys in both `packages/shared/src/i18n/en.json` and `ar.json`, and `pnpm check:i18n` passes. New Arabic strings are listed in the PR for native-speaker review (§8).
- The starting bundle stays under 200 KB brotli (`apps/web/.size-limit.json`: entry JS, and entry JS + CSS). Today it is 146.5 KB JS + 1.2 KB CSS. This plan may add at most 12 KB to the entry.
- Text contrast is at least 4.5:1 (3:1 for text ≥ 24 px, or ≥ 18.66 px bold). Every focusable element has a visible focus ring. Touch targets are at least 44 px tall (40 px for compact pills and buttons inside cards, as in the mockup).
- **Every future phase plan includes, for each new screen, a task step that names its mockup file and adds a visual spec with this plan's helpers.** Task 15 adds this rule to the roadmap.

**Colour tokens (verbatim from the mockup; `tokens.css`)**
- `--c-navy: #02155A` (primary, headings, active text, links). `--c-cream: #FDF5E8` (text on navy, login pane). `--c-gold: #EFD3B0` (active sidebar item background, sidebar labels, focus ring on navy). `--c-brass: #8A5A1F` (eyebrow labels, link hover, secondary bar fill).
- `--c-ink: #1A1F36` (body text, control text). `--c-ink-2: #2B3150` (field labels, small section labels). `--c-slate: #4A5068` (secondary text, table headers, inactive tabs). `--c-slate-2: #5A6070` (meta text). The mockup's `#8A8478` (3.72:1) is **not used**; use `--c-slate-2`.
- `--c-page: #F7F3EC` (app background). `--c-surface: #FFFFFF` (cards, controls). `--c-tile: #FBF7F0` with `--c-tile-line: #EEE5D6` (sub-panels inside cards, progress track). `--c-line: #E6DED0` (card border, table header rule, tab rail). `--c-line-soft: #F1EADF` (table row rule, bar track). `--c-control-line: #958A76` (**user decision**: the border of every input, select, textarea, pill, segmented group and neutral button; 3.40:1 on white and 3.07:1 on the page, to meet WCAG 1.4.11). `--c-divider: #D9CFBD` (the mockup's "sand"; **decorative only**: the login "or" rule, the popover border, dividers that carry no meaning).
- `--c-red: #7A2414` (required mark `*`, error text, danger button, count badge). Text on red: `#FFFFFF`.
- On navy: `--c-on-navy-meta: #E6DCCB`, `--c-on-navy-line: rgba(253,245,232,0.2)`, `--c-on-navy-fill: rgba(253,245,232,0.08)`.
- Tones (background / text / optional border): `info #E3E8F7 / #02155A`; `solid #02155A / #FDF5E8`; `warn #FBEBD3 / #6E4209 / #F0D3A6` (strong text `#4D3008`); `danger #FBE3DE / #7A2414 / #F0C2B8` (strong text `#5C1A0D`); `neutral #ECECEC / #474B57`; `muted #F1EEE8 / #4A4F5C`; `success #E4E9E1 / #2F4A3A`; `success-strong #E6F2EC / #1F5A3D / 2px #1F6E4A`; `tag #F6E6CF / #5C3D12`.
- Overlay: `rgba(10,14,40,0.72)`. Shadows: `--shadow-raised: 0 6px 24px rgba(2,21,90,0.08)`, `--shadow-pop: 0 12px 30px rgba(2,21,90,0.18)`.

**Type, spacing, radii, sizes**
- Fonts (already self-hosted in `fonts.css`): body `Source Sans 3` 400/600/700; headings and figures `League Spartan` 700/800; eyebrow labels `Oswald` 500; Arabic `IBM Plex Sans Arabic` 400/600/700 for everything.
- Scale (px): page h1 36 / 800 / navy; login h1 34 / 800; section h2 20 / 700 / navy; KPI figures 34, 30, 28, 22 / 800; body 15; table and control text 14; table header 13 / 600 / slate; meta 13 and 12; small badge 12 / 700; eyebrow Oswald 13, `letter-spacing: 0.12em`, uppercase, brass (sidebar eyebrow 12, `0.14em`, gold).
- Per-language tokens (`:root[lang='ar']`): line-height body 1.8 and head 1.5 (existing); heading weight 800 → 700 (Plex has no 800); eyebrow drops uppercase and letter-spacing and uses Plex 600; the 12 px size becomes 13 px.
- Spacing tokens `--sp-N` equal N px, for N in 2, 3, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 28, 32, 40, 48, 56.
- Radii: `--r-sm 6px` (small rule chips), `--r-md 8px` (controls, buttons, sidebar items), `--r-lg 10px` (tiles, notices, sidebar workspace box), `--r-xl 12px` (cards, popovers), `--r-2xl 14px` (dialogs), `--r-pill 999px` (pills, badges, bars).
- Borders: 1px for cards, controls and rules; 2px for the tab rail and emphasis cards (`2px solid navy`); 3px for the active tab underline.
- Sizes: control height 44 px (compact 40 px), padding-inline 12 px; large button 52 px; pill 40 px; checkbox 18 px with `accent-color: navy`; textarea padding 10px 12px, `resize: vertical`.

**Component patterns (from the mockup)**
- **Shell:** page background `--c-page`, text `--c-ink`. Sidebar: navy, `inline-size` basis 248 px, padding 20px 16px 24px, gap 20 px; logo 176 × 176 centred, linking to `/`. Sidebar items, exactly as in `Sidebar.dc.html`, for the routes that exist: Dashboard (`/`, dashboard icon, label `nav.home`), Beneficiaries (people icon), New intake (intake icon), Programs (globe icon), Admin & settings (lock icon). Log assistance, Distributions and Messages are Phase 3–4. Workspace box: `--c-on-navy-fill`, 1px `--c-on-navy-line`, radius 10, padding 12, gap 6; eyebrow "Country workspace" (Oswald 12, `0.14em`, gold). With two or more countries it shows a select: 44 px, padding-inline 10, radius 8, 1px gold border, navy background, cream 700 text, first option "All countries", and a 12 px `--c-on-navy-meta` hint. With one country it shows a lock icon (16 px) and the country name (700, 16 px), with a 12 px hint that only this country's records are shown. Nav item: min height 44, gap 12, padding-inline 12, radius 8, 600 15 px, cream, 20 px stroke icons; active item gold background with navy text and `aria-current="page"`. User block at the end: padding 14px 12px, top rule `--c-on-navy-line`, name 700, role 13 px `--c-on-navy-meta`, sign out gold 14 px 600. Main: padding 32px 40px 56px, gap 24 px.
- **Section tab rows** (links, `aria-current="page"`), above the page header:
  - **Admin** (`CountryAccess.dc.html`): `<nav aria-label="Admin and settings">`, rail `border-block-end: 2px --c-line`, gap 4. Link: min height 44, padding-inline 14, `margin-block-end: -2px`. Current link: 700 navy with a 3px navy underline. Others: 600 slate with a transparent underline.
  - **Beneficiary views** (`Beneficiaries.dc.html`): `<nav aria-label="Beneficiary views">`, gap 28. Link: min height 48, padding-inline 4, 16 px 700. Current link: navy; others: `--c-slate-2`. A count badge is shown only where the page already has the number.
- **Page header:** eyebrow above h1, actions at the inline end, `flex-wrap: wrap`, `align-items: flex-end`, gap 16.
- **Card:** surface, 1px `--c-line`, radius 12, padding 24 (KPI 20), gap 16, h2 at 20 px. **Tile:** `--c-tile`, 1px `--c-tile-line`, radius 10, padding 14–16. **Emphasis card:** 2px navy border, padding 22.
- **Table:** `inline-size: 100%`, collapsed borders, 14 px. `th`: padding 10px 8px, `border-block-end: 1px --c-line`, 13 px 600 slate, `text-align: start`. `td`: padding 12px 8px, `border-block-end: 1px --c-line-soft`. Name links are 600–700 navy with no underline. Number and amount columns use `text-align: end` with LTR-isolated content. Always wrapped in `.table-wrap` (`overflow-x: auto`).
- **Field:** a label above the control (14 px 600 `--c-ink-2`, gap 6), required mark ` *` in red with `aria-hidden`, control 44 px, 1px `--c-control-line`, radius 8, surface, 400 ink. Error text red, 13 px, below the control.
- **Buttons:** primary (navy background, cream text, 700, no border, 44 px, padding-inline 18, radius 8); secondary (surface, 1px navy, navy text); neutral (surface, 1px `--c-control-line`, ink text); quiet (transparent, navy 700, min height 36); danger (red background, `#FFFFFF` text); compact (40 px, padding-inline 12, 13 px); large (52 px, 16 px). Disabled: opacity 0.5, `cursor: not-allowed`.
- **Pills (toggles, `aria-pressed`):** 40 px, padding-inline 14–16, radius 999, 13 px 700. Off: 1px `--c-control-line`, surface, ink. On: navy border and background, cream text. **Segmented group:** inline-flex, 1px `--c-control-line`, radius 999, padding 3, gap 2.
- **Badges (status chips):** padding 4px 10px (compact 3px 9px), radius 999, 12 px 700, `white-space: nowrap`, a tone class. Count badge: red background, white text, padding 2px 8px. Tone map: household `active`/`active_imported` → info; `pending_review`/`waiting_list` → warn; `denied` → danger; `draft`/`inactive` → neutral. Zakat `eligible` → solid; `needs_review` or expired → warn; `not_eligible_*` → danger. Review outcomes: approved → solid; waiting list → warn; denied → danger; other → neutral. Program active → solid ("Running"); inactive → muted.
- **Tabs:** underline style. Rail `border-block-end: 2px --c-line`, gap 4 (page-level views: gap 28, 16 px 700). Tab: min height 44, padding-inline 14–16, `margin-block-end: -2px`. Selected: 700 navy with a 3px navy underline. Unselected: 600 slate with a transparent underline. Small in-card mode switches (Users invite/create) use the pill style.
- **Popover** (notification list): surface, 1px `--c-divider`, radius 12, `--shadow-pop`, padding 16, inline size 300 px, anchored with `inset-inline-end: 0`. **Dialog** (no modal exists yet; values recorded for later phases): overlay `rgba(10,14,40,0.72)`, panel `min(560px, 100%)`, radius 14, padding 18.
- **Notices and toasts:** status (`role="status"`): padding 10px 14px, radius 10, success tone, 700. Strong success: success-strong tone, 2px border, radius 12, padding 14. Error (`role="alert"`): danger tone, same box. Inline status text: 13 px 700 success text. The mockup has no floating toast; notices stay inline where they are now.
- **Empty state:** a tile (`--c-tile`, radius 10, padding 16) with slate 14 px text and an optional action link.
- **Focus** (the mockup has none; derived from its selected-swatch outline): `:focus-visible { outline: 3px solid #1A1F36; outline-offset: 2px }`; on navy surfaces `outline-color: #EFD3B0`; controls also switch their border to navy on focus.
- **Links:** navy; hover brass.
- **Breakpoints:** below `56rem` the sidebar stacks above the main area (logo 64 px, nav one horizontally scrolling row, user block inline). Below `40rem` main padding is 16 px, h1 is 28 px, and tables scroll inside `.table-wrap`. The page never scrolls sideways.

## Calls made in this plan (overturn any)
1. **Plain global CSS with component classes** (the repo's pattern: one `app.css`, classes such as `.card`, `.field`, `.table`). Existing class names keep working and are restyled. New classes use a short prefix per screen (`.bn-`, `.hh-`, `.rv-`, …). No CSS modules: Vite supports them, but they would change every screen's markup pattern and the repo doesn't use them.
2. **The mockup is drawn LTR.** RTL comes from logical properties and the existing `dir` on `<html>`. Chevrons and back arrows flip (`.chevron`); other icons don't. IDs, phones, amounts and dates stay LTR-isolated (existing `<Ltr>`).
3. **Mockup copy is not adopted for existing strings.** Existing i18n strings stay, because tests find elements by name. New keys only for new chrome: `nav.mainLabel`, `nav.admin`, `nav.adminLabel`, `nav.viewsLabel`, `nav.allBeneficiaries`, `nav.reviewDone`, `shell.workspace`, `shell.workspaceAllCountries`, `shell.workspaceHint`, `shell.workspaceLocked`, `shell.pickCountry`.
4. **User decision: the sidebar matches the mockup exactly.**
   - Sidebar items: Dashboard, Beneficiaries, New intake, Programs, Admin & settings.
   - **Admin & settings** is shown to every signed-in user, because Countries is ungated today and everyone sees its link now. It links to the first admin tab the user can open (`/users` with `users`, otherwise `/countries`) and is current on every admin route.
   - **The admin tab row** is on admin pages: Users (`users`), Countries (always, because the route is ungated today), Zakat settings (`zakat_settings`), Rates (`rates`), Audit log (`audit`). Same gates as today's nav links.
   - **Beneficiaries** shows with `beneficiaries` or `zakat_review`. It links to `/beneficiaries`, or to `/review` for a reviewer without `beneficiaries`, and is current on `/beneficiaries*`, `/review` and `/import`.
   - **The beneficiary views row** is on those pages: All beneficiaries (`/beneficiaries`), Needs review (`/review`), Completed reviews (`/review?view=done`), Import families (`/import`). Same gates as today's links.
   - The Review page's own open/done buttons go away. The tab row drives the same `?view=` parameter.
   - Rows are chosen by a route `handle: { section: 'admin' | 'beneficiaries' }` in `routes.tsx`; paths don't change.
5. **User decision: a real Country workspace switcher (Task 4).**
   - One app-wide active country, persisted per user in `localStorage` under `bms.workspace.<userId>`, holding only the country id or `all`.
   - Beneficiaries, Review, Import and Intake read it, and their own country selects are removed.
   - A record link with `?country=` (household, notifications, import duplicates) switches the workspace to that country if the user holds it.
   - "All countries" is offered only to users with two or more countries, as in the mockup's HQ view. Under it, country-scoped screens ask the user to pick a country and make no screen call.
   - The default with nothing stored is the user's first country, which is today's behaviour.
   - Rates' and Zakat settings' scope selects describe the data being saved, not the workspace, so they stay. They start at the workspace country.
6. **No hamburger menu.** On phones the sidebar stacks above the content and its nav scrolls sideways.
7. **User decision: login.**
   - Our `/login` is a branded page in the mockup's layout with one "Sign in" button that goes to the Cognito hosted UI. We build no password or TOTP fields.
   - The Cognito page itself is branded with our colours and logo through **managed login branding** (Task 6). It is an infra change to the identity stack and needs a staging deploy with the user's approval.
8. **Tables stay tables.** The mockup draws the Beneficiaries and Profile lists as CSS grids; we keep `<table>` semantics and match the look.
9. **The Home page has no dashboard.** `Main.dc.html`'s figures are Phase 4. Home gets the page header only.
10. **The focus ring is derived** (the mockup has none). See Global Constraints.
11. **Visual baselines are Linux-only**, generated with Podman (the user's container runtime) in the Playwright container image that matches CI, `mcr.microsoft.com/playwright:v1.65.2-noble`. Screenshot assertions skip on other OSes. Layout, contrast and focus assertions run everywhere.
12. **The logo is a placeholder until the user supplies an SVG or smaller file and an Arabic version (open item).** It is the mockup's `assets/487cdb38a5d33590a263c03a5220d437.png` (600 × 600, 110 KB, cream on transparent), optimized once by `apps/web/scripts/optimize-logo.mjs`. The script uses the Playwright Chromium already installed: it draws the PNG on a canvas and exports WebP at quality 0.9, giving `public/brand/logo-352.webp` (sidebar, 176 px at 2×) and `public/brand/logo-600.webp` (login and Cognito). The PNG is not shipped. Images have `width`/`height` set and the mockup's alt text. Public files don't count toward the bundle budget.
13. **Contrast is checked by our own helper** (the WCAG 2.x relative-luminance formula, about 30 lines), not `@axe-core/playwright` (user decision: no package).
14. **User decision: borders.** Controls and pills use `#958A76`. The mockup's `#D9CFBD` is kept only for decorative dividers.
15. **User decision: numbers in Arabic.** Digits stay left to right (isolated), and number columns align to the end.

## Open items (the user will be asked; they don't block execution)
- **Logo:** an SVG or smaller file, and an Arabic version of the tagline. Swapping it means replacing `public/brand/logo-*.webp` and `infra/assets/managed-login/logo.webp`; nothing else changes.
- **Arabic labels:** native-speaker review of every new Arabic string (the keys in call 3). They ship as drafts and are listed in each PR.
- **Arabic on the Cognito page:** whether managed login offers Arabic. Task 6 checks it on staging and records the answer; adding a `lang` parameter to the sign-in redirect would be a separate, later change.

## Feature to mockup map

| App code (`apps/web/src/…`) | Mockup page | Task |
|---|---|---|
| `features/auth/Login.tsx` | `Login.dc.html` | 5 |
| Cognito hosted sign-in (`infra/lib/identity-stack.ts`) | `Login.dc.html` colours and logo, as far as managed login allows | 6 |
| `app/Shell.tsx`, `app/SectionNav.tsx`, `app/NotificationBell.tsx`, `Home` in `app/routes.tsx`, `features/auth/RequirePermission.tsx` | `Sidebar.dc.html`, `Main.dc.html` (frame and header), admin row from `CountryAccess.dc.html`, views row from `Beneficiaries.dc.html` | 3 |
| `app/workspace.tsx` (sidebar workspace box) | `Sidebar.dc.html` "Country workspace" | 4 |
| `features/users/Users.tsx` | `CountryAccess.dc.html` | 7 |
| `features/countries/Countries.tsx` | `CountrySettings.dc.html` | 8 |
| `features/rates/Rates.tsx` | none: shared look (the rate field follows CountrySettings "Currency and defaults") | 8 |
| `features/programs/Programs.tsx` | `Programs.dc.html` | 9 |
| `features/audit/Audit.tsx` | `AuditLog.dc.html` | 9 |
| `features/beneficiaries/Beneficiaries.tsx` | `Beneficiaries.dc.html` | 10 |
| `features/beneficiaries/{Household,PersonPanel,Documents,Medical}.tsx` | `HouseholdView.dc.html` (family table, member panel), `Profile.dc.html` (header, section tabs, documents and medical cards) | 11 |
| `features/zakat/ZakatSettings.tsx` | `ZakatSettings.dc.html` | 12 |
| `features/zakat/Assessment.tsx` | `ZakatAssessment.dc.html` | 12 |
| `features/zakat/Wakalah.tsx` | `WakalahForm.dc.html` | 12 |
| `features/intake/*` | `Intake.dc.html` | 13 |
| `features/review/{Review,DecisionPanel}.tsx` | `NeedsReview.dc.html` (open view), `CompletedReviews.dc.html` (done view) | 14 |
| `features/import/Import.tsx` | none: shared look | 14 |
| DocTypes | `DocTypes.dc.html`: **no web screen exists** (document types are API-only in Phase 2). Out of scope | — |

**Out of scope (features not built yet; their phase's plan styles them):** `Main` dashboard figures (Phase 4), `LogAssistance`, `Distributions`, `DistributionsList`, `NewDistribution`, `EditDistribution`, `ScanDistribution`, `SignatureFlow`, `PrintSheet`, `WakalahLedger`, `DigitalID`, `DigitalIDEgypt`, `IDCard`, `ApprovalEmail`, `ProfileMobile` (Phase 3); `Communications`, `TemplateEditor`, `Invitations`, `IntakeExternal`, `PublicForm` (Phase 4); `ProgramFit`, `ProgramMembers`, `HomeMatches` (Phase 5); `EligibilityRules`, `FormSettings`, `Tags`, `Partners`, `Locations`, `DocTypes` (admin screens not built yet); `DataModel` (not a UI page).

## Review Focus
1. **Wrong-country actions after a switch.**
   - A user switches the workspace from Egypt to Gaza while a review panel, an intake draft or an import mapping is open. Nothing from Egypt is then sent with `x-country-id` Gaza.
   - A stored or linked country the user no longer holds is never used.
   - Tests: Task 4 (screens remount by country; every recorded `x-country-id` is in `me.countries`; a foreign id in storage or `?country=` is ignored).
2. **RTL mirroring.**
   - In Arabic the sidebar sits on the right and the main area on the left.
   - The tab underlines, the popover anchor, the required `*`, chevrons and back links mirror.
   - A reference code, phone or amount inside an Arabic row still reads left to right (`TP-GZ-00418`, not `00418-GZ-TP`).
   - Tests: Task 3 (shell and tab rows), Task 10 (list row), Task 11 (household header).
3. **Arabic text that clips or overflows.**
   - A name with stacked marks (`LONG_AR_NAME`, with shadda and kasra) is not cut at the top or bottom in table cells, badges, inputs, tabs, the workspace select or h1, at line-height 1.8.
   - The same 60-character name wraps inside its cell, the household h1, the sidebar user block and a review card, and never makes the page scroll sideways.
   - Tests: Task 2 (gallery), Tasks 3, 10, 11 and 14.
4. **Phone widths.** At 360 × 780 every screen has no page-level horizontal overflow, tables scroll inside `.table-wrap`, the tab rows wrap, the primary action is reachable, and controls are at least 40 px tall. Test: every screen task through `forEachLook`.
5. **Contrast and focus on every surface.**
   - Text tokens on their backgrounds are ≥ 4.5:1 (so no `#8A8478`), and control borders are ≥ 3:1.
   - The focus ring is visible on the navy sidebar (gold), on the workspace select, on white cards, and on the cream login pane.
   - Tests: Task 1 (token pairs) and every screen task (`expectContrast`, `expectFocusVisible`).

---

### Task 1: Design tokens, base styles and the contrast check

**Files:**
- Create: `apps/web/src/styles/tokens.css`, `apps/web/src/styles/base.css`, `apps/web/src/styles/contrast.ts`
- Modify: `apps/web/src/styles/app.css` (becomes `components.css` in Task 2; in this task, delete the `:root` font and colour blocks and the element rules that move to `base.css`), `apps/web/src/main.tsx` (import order: `fonts.css`, `tokens.css`, `base.css`, `app.css`)
- Test: `apps/web/src/styles/tokens.test.ts`

**Interfaces:**
- Produces: every token named in Global Constraints (colour `--c-*`, tones `--tone-<name>-bg|fg|line`, `--sp-N`, `--r-*`, `--fs-*`, `--fw-display`, `--lh-body`, `--lh-head`, `--h-control`, `--h-control-sm`, `--h-button-lg`, `--focus-ring`, `--focus-ring-on-navy`, `--shadow-raised`, `--shadow-pop`, `--overlay`). The existing `--font-*` and `--line-height-*` names stay as aliases.
- `contrast.ts`: `contrastRatio(fg: string, bg: string): number` (hex `#RRGGBB`, WCAG 2.x), and `TEXT_PAIRS: ReadonlyArray<[fg: string, bg: string]>` (text, ≥ 4.5) and `UI_PAIRS` (component boundaries, ≥ 3), the token-name pairs the UI uses.
- `base.css`: `body` (page background, ink, body font and size 15 px), headings (h1 36/800 navy, h2 20/700 navy, h3 16/700 ink-2), links (navy, hover brass), the global `:focus-visible` ring, `[dir='rtl'] .chevron` (kept), `.ltr` (kept), the `:root[lang='ar']` overrides.

- [ ] **Step 1: Write failing tests** in `tokens.test.ts` (node environment; reads `tokens.css` with `fs` and parses `--name: value;`): `contrastRatio('#4A5068', '#FFFFFF')` is between 7.95 and 7.97; every `TEXT_PAIRS` entry resolves to tokens that exist and is ≥ 4.5; pairs include `slate-2 on page` (5.68), `brass on page` (5.33), `warn fg on warn bg` (7.33), `danger fg on danger bg` (8.20), `on-navy-meta on navy` (12.30), `gold on navy` (11.62), `red on surface` (10.05); a separate `UI_PAIRS` list holds `control-line on surface` (3.40) and `control-line on page` (3.07), each ≥ 3; `--c-control-line` is `#958A76` and `--c-divider` is `#D9CFBD`; no value in `tokens.css` is `#8A8478`; the `:root[lang='ar']` block sets `--lh-body: 1.8`, `--lh-head: 1.5`, `--fw-display: 700`.
- [ ] **Step 2: Run** `pnpm vitest run apps/web/src/styles/tokens.test.ts`. Expected: FAIL (no `contrast.ts` or `tokens.css`).
- [ ] **Step 3: Implement** `tokens.css`, `base.css` and `contrast.ts`; move the font and line-height tokens out of `app.css`; update `main.tsx` imports.
- [ ] **Step 4: Run** the test, then `pnpm lint` (stylelint must accept the new files) and `pnpm --filter @bms/web e2e` (all existing specs, including `shell.spec.ts` chevron flips and `arabic-fonts.spec.ts`). Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): design tokens, base styles and contrast check`.

### Task 2: Shared building blocks, the visual test harness and the component gallery

**Files:**
- Rename: `apps/web/src/styles/app.css` → `apps/web/src/styles/components.css` (update the `main.tsx` import)
- Create: `apps/web/src/ui/{PageHeader.tsx,Badge.tsx,TableWrap.tsx,EmptyState.tsx,icons.tsx,Gallery.tsx}`
- Modify: `apps/web/src/ui/Field.tsx` (required mark, `.field-error`), `apps/web/src/app/routes.tsx` (gallery route in e2e builds only), `apps/web/playwright.config.ts`, `apps/web/package.json` (`e2e:visual:update` script)
- Create: `apps/web/e2e/visual/{visual.ts,fixtures.ts,a11y.ts}`, `apps/web/scripts/visual-container.mjs`
- Test: `apps/web/e2e/visual/gallery.spec.ts`

**Interfaces:**
- Produces, in `components.css` (existing names restyled, new names added): `.page`, `.page-header`, `.eyebrow`, `.card`, `.card.emphasis`, `.tile`, `.grid`, `.split` (main `flex: 2 1 520px` and aside `flex: 1 1 320px`), `.field`, `.label`, `.required`, `.field-error`, `.error`, `.ok`, `.notice`, `.notice.ok`, `.notice.error`, `button` (secondary by default), `button.primary`, `button.neutral`, `button.quiet`, `button.danger`, `button.compact`, `button.large`, `.pill[aria-pressed]`, `.segmented`, `.badge` with tone classes `.tone-info|solid|warn|danger|neutral|muted|success|tag` and `.badge.count`, `.chips`, `.chip`, `.table-wrap`, `.table`, `.table td.num`, `[role="tablist"]`/`[role="tab"]` (underline style), `.tabs-pills` (pill variant), `.popover`, `.empty`, `.preview`, `.progress` (track and fill driven by `--pct`).
- React (presentational only, no data fetching):
  - `PageHeader({ eyebrow?: string; title: ReactNode; titleDir?: 'auto'; actions?: ReactNode }): JSX.Element` renders `<header className="page-header">` with one `<h1>`.
  - `Badge({ tone: Tone; children: ReactNode; compact?: boolean }): JSX.Element` with `type Tone = 'info'|'solid'|'warn'|'danger'|'neutral'|'muted'|'success'|'tag'`; `householdTone(status: string): Tone`, `zakatTone(status: string | undefined, expired?: boolean): Tone`, `reviewTone(outcome: string): Tone` (maps from Global Constraints; unknown values → `'neutral'`).
  - `TableWrap({ children, label?: string })`: a `<div className="table-wrap">`; with `label`, it gets `role="region"`, `aria-label` and `tabIndex={0}` so keyboard users can scroll it.
  - `EmptyState({ children, action?: ReactNode })`.
  - `icons.tsx`: `IconDashboard`, `IconPeople`, `IconIntake`, `IconPrograms`, `IconLock` (paths verbatim from `Sidebar.dc.html`), plus `IconReview` (a checklist) and `IconImport` (an upload arrow) in the same 24-grid, stroke 2, round caps. All `aria-hidden`, 20 px.
  - `Gallery.tsx`: one page showing every class and primitive above, in the current language. Its labels use existing i18n keys plus fixed sample data.
  - Route `/__ui` registered only when `import.meta.env.VITE_E2E === '1'`, through `lazy()`, so release builds emit no gallery chunk.
- Test harness (`e2e/visual/visual.ts`):
  - `VIEWPORTS = { desktop: { width: 1440, height: 900 }, mobile: { width: 360, height: 780 } }`
  - `forEachLook(title: string, body: (ctx: { page: Page; lang: 'en'|'ar'; vp: 'desktop'|'mobile' }) => Promise<void>): void` registers 4 tests tagged `@visual`.
  - `withLang<T extends { locale: string }>(me: T, lang: 'en'|'ar'): T`
  - `settle(page)`: waits for `document.fonts.ready` and network idle, disables animations, hides the caret.
  - `snap(page, name: string, opts?: { mask?: Locator[]; fullPage?: boolean })`: `toHaveScreenshot(`${name}.png`)`, skipped when `process.platform !== 'linux'`.
  - `expectNoPageOverflow(page)`: `scrollWidth <= clientWidth` on `document.scrollingElement`.
  - `expectNoClippedText(page, selector: string)`: for each match, the text `Range` rect fits inside every ancestor whose `overflow` is not `visible`, with a 1 px tolerance.
  - `expectInlineOrder(page, first: Locator, second: Locator)`: in LTR `first` is left of `second`; in RTL it is right of it.
- `e2e/visual/a11y.ts`: `expectContrast(page, selector = 'body *')` checks visible elements with direct text, using `contrastRatio` from `src/styles/contrast.ts` against the nearest opaque background; it fails with a list of `selector fg bg ratio`. `expectFocusVisible(page, target: Locator)` focuses the target by keyboard and asserts a computed `outline-style` other than `none` and an `outline-width` ≥ 2 px.
- `e2e/visual/fixtures.ts`: `LONG_AR_NAME = 'فَاطِمَةُ الزَّهْرَاءِ بِنْتُ عَبْدِ الرَّحْمٰنِ أَبُو الْحَسَنِ الشُّوَيْكِيّ'`, `LONG_EN_NAME` (60 characters), `REF = 'TP-GZ-00418'`.
- `playwright.config.ts`: `expect.toHaveScreenshot: { maxDiffPixelRatio: 0.01, animations: 'disabled', caret: 'hide' }`, `snapshotPathTemplate: '{testDir}/__screenshots__/{testFilePath}/{arg}{-platform}{ext}'`.
- `scripts/visual-container.mjs` (`pnpm --filter @bms/web e2e:visual:update`) runs `mcr.microsoft.com/playwright:v1.65.2-noble` with the repo mounted read-only at `/src`. Inside the container it copies the repo to `/work` without any `node_modules`, runs `pnpm install --frozen-lockfile` and `pnpm --filter @bms/web e2e --grep @visual --update-snapshots`, and copies `apps/web/e2e/__screenshots__` back. It runs the image with `podman run` and fails with a clear message if the Podman machine is not running. The image tag must equal the installed `@playwright/test` version; the script checks this.

- [ ] **Step 1: Write failing tests** in `gallery.spec.ts` with `forEachLook('gallery', …)` on `/__ui`: `expectNoPageOverflow`; `expectNoClippedText(page, '.badge, .table td, .pill, [role="tab"], h1, input')` with `LONG_AR_NAME` shown in a cell, a badge, an input and the h1; `expectContrast(page)`; `expectFocusVisible` on the primary button, a pill, a tab and a link; `button.primary` computed `background-color` is `rgb(2, 21, 90)`, `.card` `border-radius` is `12px`, a control's `block-size` is `44px`, and the border colour of a text input and of an unpressed pill is `rgb(149, 138, 118)`; in `ar`, `h1` `font-weight` is `700` and `.eyebrow` `text-transform` is `none`; `snap(page, `gallery-${lang}-${vp}`, { fullPage: true })`. A unit test in `apps/web/src/ui/badge.test.ts`: `householdTone('pending_review') === 'warn'`, `zakatTone('eligible', true) === 'warn'`, `zakatTone('not_eligible_nisab') === 'danger'`, `reviewTone('weird') === 'neutral'`.
- [ ] **Step 2: Run** `pnpm --filter @bms/web e2e e2e/visual/gallery.spec.ts` and `pnpm vitest run apps/web/src/ui`. Expected: FAIL.
- [ ] **Step 3: Implement** the CSS, the primitives, the gallery route and the harness. Update `Field` so the label uses `.label` (now Source Sans 14/600 `--c-ink-2`, not Oswald) and the error span uses `.field-error`. Run `pnpm --filter @bms/web e2e:visual:update` to write the Linux baselines.
- [ ] **Step 4: Run** the gallery spec, the whole e2e suite, `pnpm lint`, then `pnpm --filter @bms/web build && pnpm --filter @bms/web check:dist && pnpm --filter @bms/web size`. Expected: PASS, and `dist/assets` from the release build contains no file matching `Gallery-*`.
- [ ] **Step 5: Checkpoint:** open `e2e/__screenshots__/…/gallery-en-desktop-linux.png` next to `Main.dc.html` and `Beneficiaries.dc.html` served locally (`npx http-server "Third Pillar – Beneficiary Management System-project"`) and confirm the cards, table, pills and badges match. Then **commit** `feat(web): shared UI building blocks and visual test harness`.

### Task 3: Shell, sidebar, section tab rows, notification popover, Home and the forbidden page

**Files:**
- Modify: `apps/web/src/app/Shell.tsx`, `apps/web/src/app/NotificationBell.tsx`, `apps/web/src/app/routes.tsx` (route `handle`s, `Home`, `Loading`), `apps/web/src/features/review/Review.tsx` (remove the open/done buttons only), `apps/web/src/features/auth/RequirePermission.tsx`, `packages/shared/src/i18n/{en,ar}.json`, `apps/web/e2e/users.spec.ts` and `apps/web/e2e/zakat.spec.ts` (only the two nav tests named in Global Constraints)
- Create: `apps/web/src/app/SectionNav.tsx`, `apps/web/src/app/shell.css`, `apps/web/scripts/optimize-logo.mjs`, `apps/web/public/brand/logo-352.webp`, `apps/web/public/brand/logo-600.webp`
- Test: `apps/web/e2e/visual/shell.spec.ts`, `apps/web/src/app/nav.test.ts`

**Interfaces:**
- Consumes: Task 2 classes, `PageHeader`, `icons.tsx`.
- Produces:
  - The `.app` layout (`.sidebar` + `main.app-main`).
  - The sidebar `<nav aria-label={t('nav.mainLabel')}>` with the five mockup items (Global Constraints, Shell). `NavLink` sets `aria-current="page"`, styled as active.
  - `<div className="workspace-slot">`, filled by Task 4.
  - The language toggle, the bell (its list uses `.popover`) and sign-out in the user block.
- `apps/web/src/app/nav.ts`: `type Section = 'admin' | 'beneficiaries'`; `adminTabs(me: Me | undefined): Array<{ to: string; labelKey: string }>`; `viewTabs(me): Array<{ to: string; labelKey: string }>` (gates and order from call 4); `adminHome(me): string` (the first admin tab: `/users` with `users`, otherwise `/countries`); `beneficiariesHome(me): string | null` (null hides the item).
- `SectionNav({ section }: { section: Section })` renders the admin row (`aria-label={t('nav.adminLabel')}`, "Admin and settings") or the views row (`aria-label={t('nav.viewsLabel')}`, "Beneficiary views"). The Shell reads `useMatches()` for the last `handle.section`.
- Routes get `handle`: `/users`, `/countries`, `/zakat-settings`, `/rates`, `/audit` → `admin`; `/beneficiaries`, `/review`, `/import` → `beneficiaries` (not `/beneficiaries/:id`, which has its own back link).
- New i18n keys (Arabic drafts, for review): `nav.mainLabel` ("Main" / "القائمة الرئيسية"), `nav.admin` ("Admin & settings" / "الإدارة والإعدادات"), `nav.adminLabel` ("Admin and settings" / "الإدارة والإعدادات"), `nav.viewsLabel` ("Beneficiary views" / "عرض المستفيدين"), `nav.allBeneficiaries` ("All beneficiaries" / "كل المستفيدين"), `nav.reviewDone` ("Completed reviews" / "المراجعات المكتملة").

- [ ] **Step 1: Write failing tests.**
  - Unit (`nav.test.ts`):
    - `adminTabs` for a user with only `rates` gives Countries then Rates.
    - `adminTabs(adminMe)` gives Users then Countries.
    - `adminHome` is `/users` for `adminMe` and `/countries` for `financeMe`.
    - `beneficiariesHome` is `/review` for a `zakat_review`-only user and null for `financeMe`.
    - `viewTabs` for a `beneficiaries`-only user gives All beneficiaries, Needs review and Completed reviews, without Import families.
  - e2e with `forEachLook('shell', …)` on `/` as `adminMe` and on `/beneficiaries` as `caseWorkerMe`:
    - `expectInlineOrder(page, sidebar, main)`, and the sidebar background is `rgb(2, 21, 90)`.
    - The sidebar shows exactly Dashboard, Beneficiaries, New intake (when permitted), Programs (when permitted) and Admin & settings.
    - On `/users` the admin row has the current link `Users` with a 3 px navy `border-block-end`, and "Admin & settings" in the sidebar has `aria-current="page"` with background `rgb(239, 211, 176)`.
    - On `/review` the views row shows Needs review as current, and "Completed reviews" links to `/review?view=done`.
    - `expectFocusVisible` on a sidebar link shows outline colour `rgb(239, 211, 176)`.
    - At `mobile` the sidebar is above main and both tab rows wrap with `expectNoPageOverflow`.
    - With `me.name_ar = LONG_AR_NAME` the user block wraps with no clipping.
    - `.chevron` still flips in `ar`.
    - An unread count of `3` shows a `.badge.count`.
    - `snap` for each look.
  - The forbidden page (`/users` as `financeMe`) shows the `PageHeader` and the error notice.
  - Adjust the two existing tests:
    - `users.spec.ts` clicks `page.getByRole('navigation', { name: 'Admin and settings' }).getByRole('link', { name: 'Countries', exact: true })`, then `page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Programs', exact: true })`. Same call-count assertions.
    - `zakat.spec.ts` "sees the nav item" goes to `/countries` and expects the admin row's `Zakat settings` link. The Case Worker test still expects zero `Zakat settings` links anywhere.
- [ ] **Step 2: Run** `pnpm vitest run apps/web/src/app/nav.test.ts` and `pnpm --filter @bms/web e2e e2e/visual/shell.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The shell layout follows `Sidebar.dc.html` and `Main.dc.html`, and the tab rows follow `CountryAccess.dc.html` and `Beneficiaries.dc.html`.
  - Run `node apps/web/scripts/optimize-logo.mjs` to write the two WebP files. Use `<img src="/brand/logo-352.webp" width="176" height="176" alt="Third Pillar – returning the favours bestowed upon us">`, shown at 64 px below `56rem`.
  - Remove Review's open/done buttons; its `?view=` handling stays.
  - Home and Loading use `PageHeader`.
  - Add the keys and run `pnpm check:i18n`. Update the baselines.
- [ ] **Step 4: Run** all e2e specs (`shell`, `users`, `zakat`, `review`, `import`, `beneficiaries`, `arabic-fonts`) and `size`. Expected: PASS.
- [ ] **Step 5: Checkpoint** against `Main.dc.html` and `CountryAccess.dc.html`, and **commit** `feat(web): mockup shell, sidebar and section tabs`.

### Task 4: Country workspace switcher (behaviour change)

**Files:**
- Create: `apps/web/src/app/workspace-model.ts`, `apps/web/src/app/workspace.tsx`
- Modify: `apps/web/src/app/Shell.tsx` (wrap the shell in `WorkspaceProvider`, inside `RequireAuth` where `me` exists, and put `WorkspaceBox` in the workspace slot), `apps/web/src/features/beneficiaries/{Beneficiaries,Household}.tsx`, `apps/web/src/features/review/Review.tsx`, `apps/web/src/features/import/Import.tsx`, `apps/web/src/features/intake/Intake.tsx`, `apps/web/src/features/rates/Rates.tsx` and `apps/web/src/features/zakat/ZakatSettings.tsx` (initial scope only), `packages/shared/src/i18n/{en,ar}.json`
- Test: `apps/web/src/app/workspace-model.test.ts`, `apps/web/e2e/workspace.spec.ts`

**Interfaces:**
- `workspace-model.ts` (pure):
  - `type WorkspaceValue = string | 'all'`
  - `workspaceKey(userId: string): string` returns `'bms.workspace.' + userId`.
  - `canPickAll(me: Me): boolean` is `me.countries.length > 1`.
  - `resolveWorkspace(me: Me, stored: string | null, linked: string | null): WorkspaceValue`. A `linked` id the user holds wins. Next, a `stored` id the user holds, or `'all'` when `canPickAll`. Otherwise the first of `me.countries`.
  - `screenCountry<T extends { countryId: string }>(ws: WorkspaceValue, allowed: T[]): { kind: 'ok'; country: T } | { kind: 'pick' } | { kind: 'forbidden' }`. `'all'` gives `pick`. A workspace country not in `allowed` gives `forbidden`.
- `workspace.tsx`:
  - `WorkspaceProvider` reads `localStorage[workspaceKey(me.id)]` once `me` loads, and reads `?country=` from the current URL on every navigation.
  - It writes only the resolved value (the id string or `all`) back to storage.
  - `useWorkspace(): { value: WorkspaceValue; set(v: WorkspaceValue): void; choices: Array<{ countryId: string; code: string }>; canPickAll: boolean }`. `set` ignores a value the user doesn't hold.
  - `WorkspaceBox()` is the sidebar UI from Global Constraints. `<label>` text is "Country workspace", the `<select>` has `aria-label={t('shell.workspace')}`, and options come from `me.countries` with names from the cached countries list.
- Screens call `screenCountry(useWorkspace().value, allowed)`. `ok` uses `country.countryId` for `x-country-id` and query keys, as today. `pick` renders `EmptyState` with `t('shell.pickCountry')` and makes no screen call. `forbidden` renders the screen's existing no-permission notice.
- Screen bodies render under `key={countryId}`, so open panels, mappings and form state reset on a switch. The intake draft stays saved per country, as today.
- Household keeps its multi-country probe when the link has no `?country=`. With `?country=`, the provider has already switched the workspace.
- New i18n keys (Arabic drafts): `shell.workspace` ("Country workspace" / "نطاق الدولة"), `shell.workspaceAllCountries` ("All countries" / "كل الدول"), `shell.workspaceHint` ("HQ view · switch to work inside one country" / "عرض المقر · اختر دولة للعمل داخلها"), `shell.workspaceLocked` ("You only see {country} records" / "ترى سجلات {country} فقط"), `shell.pickCountry` ("Choose a country in the sidebar to see this page." / "اختر دولة من القائمة الجانبية لعرض هذه الصفحة.").

- [ ] **Step 1: Write failing tests.**
  - Unit (`workspace-model.test.ts`, with EG and GZ users):
    - A stored id the user doesn't hold resolves to the first country.
    - A stored `'all'` resolves to `'all'` for a two-country user and to the country for a one-country user.
    - A linked id the user holds beats the stored one; a linked foreign id is ignored.
    - `screenCountry('all', …)` is `pick`; a held but unpermitted country is `forbidden`.
    - `workspaceKey('u1')` is `'bms.workspace.u1'`.
  - e2e (`workspace.spec.ts`):
    - A two-country user (EG, GZ, both with `beneficiaries`) on `/beneficiaries` sees the select with exactly "All countries", Egypt and Gaza. Choosing Gaza makes a new `GET /api/households` with `x-country-id` GZ and the list re-renders.
    - After a reload the select still shows Gaza, and `localStorage['bms.workspace.<id>']` is exactly the GZ id.
    - A different user id in the same browser starts at their first country.
    - A foreign UUID pre-set in storage, or passed as `?country=`, is ignored. Across the whole test, every recorded `x-country-id` is EG or GZ.
    - Choosing "All countries" on `/review` shows the pick prompt and records no `/api/review` call.
    - Switching while a review decision panel is open closes it.
    - Intake, review and import requests carry the workspace id.
    - A one-country user sees the lock line and no select.
    - Opening a notification link with `?country=EG` sets the workspace to Egypt.
  - Existing specs keep passing unchanged, notably `beneficiaries.spec.ts` (multi-country notification and the probe without `?country=`), `review.spec.ts`, `import.spec.ts`, `intake.spec.ts` and `rates.spec.ts`.
- [ ] **Step 2: Run** `pnpm vitest run apps/web/src/app/workspace-model.test.ts` and `pnpm --filter @bms/web e2e e2e/workspace.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Remove the country selects from Beneficiaries (`bn-country`), Review (`rv-country`), Import (`im-country`) and Intake.
  - Rates' and Zakat settings' scope selects start at the workspace country when it is one the user holds for that permission.
  - Add the keys and run `pnpm check:i18n`.
- [ ] **Step 4: Run** both tests, the full e2e suite, and `pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): country workspace switcher sets the active country for every screen`.

### Task 5: Login page

**Files:**
- Modify: `apps/web/src/features/auth/Login.tsx`
- Create: `apps/web/src/features/auth/login.css`
- Test: `apps/web/e2e/visual/login.spec.ts`

**Interfaces:**
- Consumes: Task 2 (`.eyebrow`, `button.primary.large`), Task 3 (`/brand/logo-600.webp`).
- Match `Login.dc.html`:
  - Two panes `flex: 1 1 420px`, `min-block-size: 100vh`, wrapping on phones.
  - The brand pane is navy with the logo at `max-inline-size: 520px`. It stays `aria-hidden` with an empty alt.
  - The form pane is cream. The form column has `max-inline-size: 400px` and gap 20.
  - The eyebrow and h1 are 34/800 navy. The one "Sign in" button is 52 px and still calls `getSignInAdapter().signIn()`, which redirects to the Cognito hosted UI. The error uses `.notice.error`.
  - No password, email or TOTP fields, and the mockup's footer note is not added (no new copy).

- [ ] **Step 1: Write failing tests** with `forEachLook('login', …)` signed out (`mockApi(page, null)`, `/login`):
  - The brand pane is first in inline order.
  - The h1 `font-size` is `34px` in `en`.
  - The page has exactly one button and no `input`.
  - The button's `block-size` is `52px` with a navy background.
  - `expectFocusVisible` on the button against cream, and `expectContrast`.
  - On phones the form is visible without scrolling sideways.
  - `snap`.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement** and update the baselines.
- [ ] **Step 4: Run** it plus every existing spec that signs in or out (`shell.spec.ts`, `users.spec.ts`). Expected: PASS.
- [ ] **Step 5: Checkpoint** against `Login.dc.html` and **commit** `feat(web): mockup login page`.

### Task 6: Branded Cognito hosted sign-in (infra; staging deploy needs the user's approval)

**Files:**
- Modify: `infra/lib/identity-stack.ts`, `infra/test/stacks.test.ts`, `docs/runbooks/first-deploy.md` (a "Sign-in page branding" note)
- Create: `infra/assets/managed-login/settings.json`, `infra/assets/managed-login/logo.webp` (a copy of `apps/web/public/brand/logo-600.webp`)

**Interfaces:**
- `userPool.addDomain('HostedUi', { cognitoDomain: { domainPrefix: prefix }, managedLoginVersion: cognito.ManagedLoginVersion.NEWER_MANAGED_LOGIN })`. The construct id and prefix are unchanged, so the domain is updated in place.
- `new cognito.CfnManagedLoginBranding(this, 'LoginBranding', { userPoolId, clientId: this.client.userPoolClientId, useCognitoProvidedValues: false, settings: <settings.json>, assets: [{ category: 'FORM_LOGO', colorMode: 'LIGHT', extension: 'WEBP', bytes: <base64 of logo.webp> }] })`.
- It depends on the domain and the client.
- `settings.json` sets only colours, in light mode:
  - page background `#FDF5E8`, form background `#FFFFFF`
  - primary button `#02155A` with text `#FDF5E8`
  - input border `#958A76`, focus `#1A1F36`
  - links `#02155A`, errors `#7A2414`
  - corner radius 8 where the schema allows it
- Fonts can't be set in managed login. That is accepted.

- [ ] **Step 1: Write failing tests** in `stacks.test.ts`:
  - The identity stack template has `AWS::Cognito::UserPoolDomain` with `ManagedLoginVersion: 2`.
  - It has exactly one `AWS::Cognito::ManagedLoginBranding`, with `UseCognitoProvidedValues: false`, a `ClientId` that refs the app client, and one asset `{ Category: 'FORM_LOGO', ColorMode: 'LIGHT', Extension: 'WEBP' }` whose bytes decode to under 100 KB.
  - The serialized `Settings` contains `02155a` and `958a76` (case-insensitive).
  - The `VITE_COGNITO_DOMAIN` output is unchanged.
- [ ] **Step 2: Run** `pnpm test infra/test/stacks.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Author `settings.json` against the managed-login branding schema. To get valid keys, start from the default document on the staging pool: `aws cognito-idp describe-managed-login-branding-by-client --user-pool-id <id> --client-id <id> --return-merged-resources`. This is read-only.
  - Keep only the keys this task changes.
  - Read the logo bytes at synth time with `fs.readFileSync`.
- [ ] **Step 4: Run** `pnpm test infra`, then `pnpm --filter infra exec cdk diff <identity stack>`. Expected: tests PASS, and the diff shows `HostedUi` as **modified, not replaced**, plus one added `LoginBranding`. If the diff shows a replacement, stop and ask.
- [ ] **Step 5: Stop for approval.** Ask the user to approve the staging deploy and wait. After approval:
  - Deploy through the pipeline.
  - On staging, open `/login` and press Sign in. Check that the Cognito page shows the logo, cream background and navy button, and that the Google and Microsoft buttons still work.
  - Record whether managed login offers Arabic (open item) in `docs/runbooks/first-deploy.md`.
  - **Commit** `feat(infra): branded Cognito managed login`.

### Task 7: Users and roles

**Files:**
- Modify: `apps/web/src/features/users/Users.tsx`
- Create: `apps/web/src/features/users/users.css`
- Test: `apps/web/e2e/visual/users.spec.ts`

**Interfaces:**
- Consumes: Task 2 (`PageHeader`, `TableWrap`, `Badge`, `.card`, `.tabs-pills`, `.field`).
- Match `CountryAccess.dc.html`: h1 with eyebrow; the users table in a card (name and email stacked, roles as `.badge.tone-info` per country, deactivated users as `.tone-neutral`); the add-user card (invite and create as `.tabs-pills`, fields in a `grid` of `minmax(220px, 1fr)`); grant and override sections as tiles. The shown-once password card is `.card.emphasis`, and its password is LTR-isolated at 22 px 700.

- [ ] **Step 1: Write failing tests** with `forEachLook('users', …)` as `adminMe` on `/users`: the table is inside `.table-wrap`; on phones the page does not overflow and the table scrolls; the selected tab pill has a navy background; `expectNoClippedText('.table td, .badge')` with a user `nameAr = LONG_AR_NAME`; `expectContrast`; `expectFocusVisible` on the invite tab and the first role select; `snap`.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement** and update the baselines.
- [ ] **Step 4: Run** it plus `users.spec.ts`. Expected: PASS.
- [ ] **Step 5: Checkpoint** against `CountryAccess.dc.html` and **commit** `feat(web): mockup users and roles screen`.

### Task 8: Countries and Rates

**Files:**
- Modify: `apps/web/src/features/countries/Countries.tsx`, `apps/web/src/features/rates/Rates.tsx`
- Create: `apps/web/src/features/countries/countries.css`, `apps/web/src/features/rates/rates.css`
- Test: `apps/web/e2e/visual/countries.spec.ts`, `apps/web/e2e/visual/rates.spec.ts`

**Interfaces:**
- Consumes: Task 2.
- Countries matches `CountrySettings.dc.html`: one card per country in a grid of `minmax(380px, 1fr)` (one column on phones), country name as h2, currency and phone code as label/value pairs with LTR-isolated values, settings and lock state as badges (`locked` → `tone-neutral`).
- Rates (no mockup page) uses the shared look: `PageHeader`, the rate entry form as a card with fields like CountrySettings "Currency and defaults" (`Exchange rate (1 USD =)` style, LTR number inputs), rate history as a `.table` with `td.num` amounts and a `stale` value as `.badge.tone-warn`.

- [ ] **Step 1: Write failing tests** with `forEachLook` for `/countries` (`adminMe`) and `/rates` (`financeMe`): `expectNoPageOverflow`; in `ar` the rate cells have `direction: ltr` and `text-align: end`; `expectContrast`; `expectFocusVisible` on the first input; `snap` for each.
- [ ] **Step 2: Run** both. Expected: FAIL.
- [ ] **Step 3: Implement** and update the baselines.
- [ ] **Step 4: Run** them plus `rates.spec.ts` and `users.spec.ts`. Expected: PASS.
- [ ] **Step 5: Checkpoint** Countries against `CountrySettings.dc.html` and **commit** `feat(web): mockup countries and rates screens`.

### Task 9: Programs and Audit log

**Files:**
- Modify: `apps/web/src/features/programs/Programs.tsx`, `apps/web/src/features/audit/Audit.tsx`
- Create: `apps/web/src/features/programs/programs.css`, `apps/web/src/features/audit/audit.css`
- Test: `apps/web/e2e/visual/programs.spec.ts`, `apps/web/e2e/visual/audit.spec.ts`

**Interfaces:**
- Consumes: Task 2.
- Programs matches `Programs.dc.html`: the create form in a card, the program table with name (Arabic and English stacked, `dir="auto"`), a per-country "Running" or "Not offered" style badge (`tone-solid` / `tone-muted`), and the code LTR.
- Audit matches `AuditLog.dc.html`: the filter row as a `grid` of `minmax(180px, 1fr)` inside a card labelled "Filters"; the table with time (LTR, `white-space: nowrap`), action as a badge (`INSERT` → info, `UPDATE` → warn, `DELETE` → danger, other → neutral), and the changed fields as chips; masked values (`***`) shown slate.

- [ ] **Step 1: Write failing tests** with `forEachLook` for `/programs` and `/audit` (`adminMe`): `expectNoPageOverflow` (the audit table scrolls inside its wrapper on phones); the `UPDATE` badge background is `rgb(251, 235, 211)`; `expectContrast`; `expectFocusVisible` on the create button and the first filter; `snap`.
- [ ] **Step 2: Run** both. Expected: FAIL.
- [ ] **Step 3: Implement** and update the baselines.
- [ ] **Step 4: Run** them plus `users.spec.ts` (call budget). Expected: PASS.
- [ ] **Step 5: Checkpoint** against `Programs.dc.html` and `AuditLog.dc.html`, and **commit** `feat(web): mockup programs and audit screens`.

### Task 10: Beneficiaries list

**Files:**
- Modify: `apps/web/src/features/beneficiaries/Beneficiaries.tsx`, `apps/web/src/features/beneficiaries/zakat.tsx` (`ZakatStatus` renders `Badge` with `zakatTone`)
- Create: `apps/web/src/features/beneficiaries/beneficiaries.css`
- Test: `apps/web/e2e/visual/beneficiaries.spec.ts`

**Interfaces:**
- Consumes: Task 2 (`Badge`, `householdTone`, `zakatTone`, `TableWrap`, `EmptyState`); Task 4 (the screen's country comes from `screenCountry`; there is no country select in the filter card).
- Match `Beneficiaries.dc.html`: header with eyebrow, h1 and the "New intake" link as a primary button-styled link at the inline end; the filter form as a card with a grid of `minmax(190px, 1fr)`; the search input 48 px; the table with the ref LTR and `nowrap`, the head name as a 700 navy link that wraps, status and zakat as badges, program names as chips; "Load more" as a neutral button centred; the empty list as `EmptyState`.

- [ ] **Step 1: Write failing tests** with `forEachLook('beneficiaries', …)` as a case worker with `beneficiaries`, the list mock returning one row with head `name_ar = LONG_AR_NAME`, ref `REF`, status `pending_review` and zakat `needs_review`: `expectNoClippedText('.table td, .badge')`; the long name cell wraps (cell `block-size` > one line) and `expectNoPageOverflow` holds at 360 px; in `ar` the ref cell text renders as `TP-GZ-00418` (its `direction` is `ltr`); the status badge background is `rgb(251, 235, 211)`; the zakat badge background is `rgb(251, 235, 211)`; an empty response shows `.empty`; `expectFocusVisible` on the search input and the name link; `snap`.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement** and update the baselines.
- [ ] **Step 4: Run** it plus `beneficiaries.spec.ts`. Expected: PASS.
- [ ] **Step 5: Checkpoint** against `Beneficiaries.dc.html` and **commit** `feat(web): mockup beneficiaries list`.

### Task 11: Household record (family, person panel, documents, medical)

**Files:**
- Modify: `apps/web/src/features/beneficiaries/{Household,PersonPanel,Documents,Medical}.tsx`
- Create: `apps/web/src/features/beneficiaries/household.css`
- Test: `apps/web/e2e/visual/household.spec.ts`

**Interfaces:**
- Consumes: Task 2 (`PageHeader` with `titleDir="auto"`, `Badge`, `.split`, tabs, `TableWrap`, `.tile`).
- Match `Profile.dc.html` for the frame: a back link with `.chevron` flipped (existing component); h1 = head's name; a summary line of badges (ref LTR, status, family type, zakat); the section tablist underline style (rail `1px #E0D6C5` in the mockup, so use `--c-line`). Match `HouseholdView.dc.html` for the family tab: members table plus the selected member's `PersonPanel` in `.split` (table main, panel aside, stacked on phones), ID number masked and LTR. Documents and Medical are cards with tables; missing documents are a `tone-warn` tile.

- [ ] **Step 1: Write failing tests** with `forEachLook('household', …)` (reuse the household fixture from `beneficiaries.spec.ts`, head `name_ar = LONG_AR_NAME`): the h1 wraps with no clipping and no page overflow at 360 px; in `ar` the back link chevron transform is `matrix(-1, 0, 0, 1, 0, 0)` and the ref in the summary reads LTR; the selected tab has a 3 px navy `border-block-end`; with a member selected, the panel is beside the table at desktop (`expectInlineOrder(page, table, panel)`) and below it on phones; `expectNoClippedText('.table td, [role="tab"], .badge, h1')`; `expectFocusVisible` on a tab and the "Show ID number" button; `snap` for the family tab and the documents tab.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement** and update the baselines.
- [ ] **Step 4: Run** it plus `beneficiaries.spec.ts` and `zakat.spec.ts`. Expected: PASS.
- [ ] **Step 5: Checkpoint** against `Profile.dc.html` and `HouseholdView.dc.html`, and **commit** `feat(web): mockup household record`.

### Task 12: Zakat settings, assessment and wakalah

**Files:**
- Modify: `apps/web/src/features/zakat/{ZakatSettings,Assessment,Wakalah}.tsx`
- Create: `apps/web/src/features/zakat/zakat.css`
- Test: `apps/web/e2e/visual/zakat.spec.ts`

**Interfaces:**
- Consumes: Task 2; the Task 11 person panel, which hosts Assessment and Wakalah.
- ZakatSettings matches `ZakatSettings.dc.html`: form column `max-inline-size: 780px`; "Nisab" and "Rules applied" as cards; fields in a grid of `minmax(220px, 1fr)`; metal choice as a `.segmented` pill group (existing radios stay radios, styled as pills); the preview as `.card.emphasis`; history as a table.
- Assessment matches `ZakatAssessment.dc.html`: questions in a grid of `minmax(240px, 1fr)`; the yes/no/unsure answers styled as pills; the live outcome box uses the mockup tones (`yes`: solid with gold accent `#EFD3B0`; `review`: warn bg, `#4D3008` text, `#F0D3A6` border; `no`: danger bg, `#5C1A0D` text, `#F0C2B8` border); history as a table.
- Wakalah matches `WakalahForm.dc.html`: numbered h2 sections in cards; the read-aloud text block as a `.tile` with `dir="rtl"` in Arabic and line-height `--lh-body`; consent method as pills; witness fields shown under the method.

- [ ] **Step 1: Write failing tests** with `forEachLook('zakat-settings', …)` on `/zakat-settings` and `forEachLook('assessment', …)` in the household person panel (reuse the `zakat.spec.ts` fixtures): an `unsure` answer shows the outcome box with background `rgb(251, 235, 211)` and border colour `rgb(240, 211, 166)`; the wakalah text tile has no clipped text in `ar`; `expectNoPageOverflow`; `expectContrast`; `expectFocusVisible` on a pill radio and Save; `snap` for each.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement** and update the baselines.
- [ ] **Step 4: Run** it plus `zakat.spec.ts`. Expected: PASS.
- [ ] **Step 5: Checkpoint** against the three mockup pages and **commit** `feat(web): mockup zakat settings, assessment and wakalah`.

### Task 13: Intake form

**Files:**
- Modify: `apps/web/src/features/intake/{Intake,PersonFields,Address,Children,Medical,MissingDocuments,Consent}.tsx`
- Create: `apps/web/src/features/intake/intake.css`
- Test: `apps/web/e2e/visual/intake.spec.ts`

**Interfaces:**
- Consumes: Task 2 (`.card`, `.grid`, `.field`, `.required`, `.pill`, `.notice`); Task 4 (country from the workspace).
- Match `Intake.dc.html`: one long page (no wizard, as now); each numbered section (`{n}. {title}` h2, existing) is a card; fields in grids of `minmax(210px, 1fr)`; family type as large selectable cards (`.pill`-style `aria-pressed` buttons in a `minmax(200px, 1fr)` grid); required marks as `.required`; each person as a `.tile` with a header row; the units summary as `.card.emphasis`; the duplicate list as `.notice.error` with a table; the consent per person as checkbox rows (18 px, navy accent); Submit as `button.primary.large`, aligned to the inline end.

- [ ] **Step 1: Write failing tests** with `forEachLook('intake', …)` as an intake user on `/intake`, after choosing `single_mother` and typing `LONG_AR_NAME` as the first name: `expectNoClippedText('input, .tile h3, .table td')`; `expectNoPageOverflow` at 360 px; a required label contains a `.required` with colour `rgb(122, 36, 20)`; the selected family type has a navy background; `expectFocusVisible` on the family-type button, a text input and the consent checkbox; `snap` (full page) in each look.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement** and update the baselines.
- [ ] **Step 4: Run** it plus `intake.spec.ts` and `pnpm vitest run apps/web/src/features/intake`. Expected: PASS.
- [ ] **Step 5: Checkpoint** against `Intake.dc.html` and **commit** `feat(web): mockup intake form`.

### Task 14: Review queue and Import

**Files:**
- Modify: `apps/web/src/features/review/{Review,DecisionPanel}.tsx`, `apps/web/src/features/import/Import.tsx`
- Create: `apps/web/src/features/review/review.css`, `apps/web/src/features/import/import.css`
- Test: `apps/web/e2e/visual/review.spec.ts`, `apps/web/e2e/visual/import.spec.ts`

**Interfaces:**
- Consumes: Task 2 (`.pill`, `Badge` with `reviewTone`, `.card`, `.tile`, `.notice`, `TableWrap`); Task 3 (the views tab row switches open/done); Task 4 (country from the workspace).
- Review matches `NeedsReview.dc.html` (open view) and `CompletedReviews.dc.html` (done view): the kind filters as pills (40 px, 13 px 700) with counts; "Assigned to me" as a pill; each item as a card with a kind chip (compact badge), the name, the ref LTR, age and assignee meta at 13 px slate; the decision panel as a tile with approve, waiting-list and deny pills (38 px) and the confirm button primary; decided items show the outcome badge (`reviewTone`) and the quiet Undo button.
- Import (no mockup page) uses the shared look: an upload card, the column mapping as a table with selects, and the validation report as cards. Error rows use `.notice.error`, duplicates a table with LTR row numbers, and Commit is a primary button.

- [ ] **Step 1: Write failing tests** with `forEachLook` for `/review` (reuse the `review.spec.ts` fixtures, one item named `LONG_AR_NAME`) and `/import` (reuse `import.spec.ts`, after a dry run with errors): the pressed kind pill has a navy background; a denied item shows a badge with background `rgb(251, 227, 222)`; `expectNoClippedText('.card h3, .badge, .table td')`; `expectNoPageOverflow` at 360 px; `expectFocusVisible` on a kind pill and "Confirm approval"; `snap` for review open, review done and the import report.
- [ ] **Step 2: Run** both. Expected: FAIL.
- [ ] **Step 3: Implement** and update the baselines.
- [ ] **Step 4: Run** them plus `review.spec.ts` and `import.spec.ts`. Expected: PASS.
- [ ] **Step 5: Checkpoint** against `NeedsReview.dc.html` and `CompletedReviews.dc.html`, and **commit** `feat(web): mockup review queue and import screens`.

### Task 15: Whole-app check and the mockup rule for future phases

**Files:**
- Modify: `docs/plans/2026-12-08-bms-implementation-roadmap.md` (add the rule), `apps/web/src/styles/components.css` (remove unused classes found below)
- Test: `apps/web/e2e/visual/sweep.spec.ts`

**Interfaces:**
- Consumes: everything above.
- `sweep.spec.ts`: for every route in `routes.tsx` (signed in as a user holding every permission, in `en` and `ar`, at 360 px and 1440 px), it runs `expectNoPageOverflow`, `expectContrast`, and a keyboard walk of the first 15 Tab stops, each passing `expectFocusVisible`.
- Roadmap rule, added verbatim under the roadmap's "Cross-phase rules (every plan)" section: "Every phase plan names, for each new or changed screen, its mockup page in `Third Pillar – Beneficiary Management System-project/`, styles it only with the tokens and classes from `apps/web/src/styles/` (see `docs/plans/2026-12-12-bms-ui-styling.md`), and adds a visual spec with `forEachLook` (en and ar, 1440 px and 360 px, overflow, clipping, contrast and focus checks). A screen with no mockup page uses the shared look."

- [ ] **Step 1: Write the sweep spec.**
- [ ] **Step 2: Run** `pnpm --filter @bms/web e2e e2e/visual/sweep.spec.ts`. Expected: PASS. Fix any failure in that screen's CSS file and run again.
- [ ] **Step 3: Remove** CSS classes that no TSX file uses (search each class name in `apps/web/src`), and add the roadmap rule.
- [ ] **Step 4: Run** the full gate: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm check:i18n`, `pnpm --filter @bms/web e2e`, `pnpm --filter @bms/web build && pnpm --filter @bms/web check:dist && pnpm --filter @bms/web size`. Expected: all PASS; entry JS + CSS ≤ 160 KB brotli (well under 200 KB).
- [ ] **Step 5: Commit** `docs: mockup matching is required in every phase plan` (with the cleanup), and list the new Arabic strings in the PR description for native-speaker review.
