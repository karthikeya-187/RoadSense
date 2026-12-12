# Telugu Translation Review Inventory

Status: **Pending native civic-domain speaker review before public launch**

All Telugu strings in `src/i18n/locales/te/common.json` have been drafted for formal civic clarity, accessibility, and clean mobile line-wrapping without clipping. Native-speaker approval is **not yet completed** and remains a documented pre-launch requirement in `docs/LAUNCH_CHECKLIST.md`.

## Phase 1 Baseline Terminology (Pending Review)

| Key                                                                              | Current Telugu                                                                                | Review Focus                                                                                                            |
| -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `app.pilotBadge`                                                                 | `నెల్లూరు పైలట్`                                                                                  | Confirm whether `పైలట్` transliteration or `నెల్లూరు ప్రయోగాత్మక దశ` is clearer for local residents.                            |
| `controls.themeLight` / `themeDark` / `themeSwitchToLight` / `themeSwitchToDark` | `తేలిక` / `చీకటి` / `తేలిక థీమ్‌కు మార్చండి` / `చీకటి థీమ్‌కు మార్చండి`                                         | Confirm concise wording and accessible toggle labels while staying intuitive.                                           |
| `home.headline`                                                                  | `రహదారి ప్రమాదాలను నివేదించండి. ధృవీకరించిన మరమ్మతులను అనుసరించండి.`                                         | Verify preference between `రహదారి ప్రమాదాలను` (road hazards) vs `రహదారి లోపాలను` (road defects) for potholes and surface damage. |
| `home.statuses.pending.label`                                                    | `ధృవీకరణ పెండింగ్‌లో ఉంది`                                                                          | Verify whether pure Telugu phrasing such as `ధృవీకరణకు వేచి ఉంది` is preferred over `పెండింగ్‌లో ఉంది`.                          |
| `home.principles.evidenceDetail`                                                 | `సమర్పించిన ఫోటోలు చిత్ర పోలిక తనిఖీ మరియు మాడరేషన్ సమీక్షకు లోనవుతాయి. క్లయింట్ వివరాలు మాత్రమే అసలైన ఆధారాలుగా పరిగణించబడవు.` | Verify public comprehensibility of non-AI evidence fingerprinting and moderation terminology.                           |

## Phase 2 Additions (Navigation, Public Overview, About, Reporting Guide & Unavailable Pages)

| Key Scope                                                                              | Current Telugu Focus                                                                    | Review Focus                                                                                          |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `nav.*` (`మెను`, `అవలోకనం`, `రాబోయే విభాగాలు`)                                                 | Navigation labels, drawer aria labels, phase tags                                       | Verify `అవలోకనం` (Overview) and `నివేదన మార్గదర్శి` (Reporting Guide) feel natural in compact sidebars/tabs. |
| `routes.*`                                                                             | Browser page `<title>` strings and planned feature descriptions                         | Verify clarity of planned module names (`మరమ్మతుల పరిశీలన`, `విశ్లేషణలు`) and `(ప్రణాళికలో)` suffix.            |
| `home.description`, `home.intro.*`, `home.workflow.*`, `home.safety.*`, `home.pilot.*` | Public problem statement, 4-step planned flow, 5 safety disclaimers, Nellore pilot note | Confirm `RoadSense ప్రభుత్వ చర్యలకు హామీ ఇవ్వదు` and `అత్యవసర సేవా వేదిక కాదు` convey strict legal/civic clarity. |
| `about.*`                                                                              | 9 editorial sections covering duplication, corroboration, independence, and limitations | Verify natural readability of `మున్సిపల్ కార్పొరేషన్` and `స్వతంత్ర పౌర సాంకేతిక వేదిక` across long paragraphs.       |
| `guide.*`                                                                              | Traffic safety rules, 4 hazard categories, framing, duplicate avoidance, privacy        | Verify urgent clarity of `కదులుతున్న ట్రాఫిక్ లోపలికి వెళ్ళకండి` and `ఫుట్‌పాత్ లేదా అంచున ఆగిన తర్వాత మాత్రమే`.            |
| `unavailable.*`, `notFound.*`, `footer.*`                                              | Planned module screen, 404 recovery actions, non-government civic footer                | Verify clear distinction between unavailable planned modules and invalid 404 routes.                  |

## Phase 4 Additions (Authentication, Verification, Password Recovery & Account Profile)

| Key Scope                                                                                                                                | Current Telugu Focus                                                                                                         | Review Focus                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `nav.sections.account`, `nav.headerAccountAriaLabel`, `nav.sidebarPilotNote`, `footer.statusNote`, `unavailable.explanation`, `routes.*` | `ఖాతా`, `హెడర్ ఖాతా నావిగేషన్`, `లాగిన్`, `ఖాతా సృష్టించు`, `ఇమెయిల్ ధృవీకరణ`                                                                     | Verify concise wording fits cleanly inside mobile `360px` drawers, header account bar, footer, and tablet navigation controls.    |
| `auth.common.*`, `auth.validation.*`, `auth.errors.*`                                                                                    | Password policy, why-account explanation, generic enumeration-safe errors, SMTP delivery / server errors, rate-limit notices | Confirm formal clarity of `ఇమెయిల్ చిరునామా లేదా పాస్‌వర్డ్ తప్పుగా ఉంది`, `SMTP కాన్ఫిగరేషన్` error text, and neutral privacy disclaimers (`దశ 14`). |
| `auth.account.*`, `auth.roles.*`                                                                                                         | `పౌర వినియోగదారు`, server-role read-only note, profile save feedback, deletion deferral note                                      | Verify civic terminology clarity before opening citizen sign-ups publicly.                                                        |

## Phase 5 Additions (Interactive Hazard Map, Filters, Geolocation & Status Details)

| Key Scope                                        | Current Telugu Focus                                                                                               | Review Focus                                                                                                                            |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `hazards.categories.*`, `map.statuses.*`         | `రహదారి గుంత`, `రహదారి పగులు`, `ధృవీకరించబడిన క్రియాశీల ప్రమాదం`, `పాత నమోదు`                                                     | Verify exact Telugu precision for distinguishing `stale` (`పాత నమోదు`), `repair_reported`, and `repair_verified` on narrow mobile badges. |
| `map.empty.*`, `map.notices.*`, `map.location.*` | Safety warnings, absence-of-reports disclaimer, cluster vs confirmation warning, one-time geolocation privacy note | Confirm formal clarity of `నివేదికలు లేకపోవడం వలన రహదారి సురక్షితమని అర్థం కాదు` and municipal boundary pending note on `360px` width.              |

## Phase 6 Additions (Hazard Reporting, Image Compression & My Reports)

| Key Scope                                                                            | Current Telugu Focus                                                                                        | Review Focus                                                                                                          |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `routes.report`, `routes.myReports`, `routes.myReportDetail`, `map.header.reportCta` | `ప్రమాదాన్ని నివేదించండి`, `నా నివేదికలు`, `సమర్పించిన నివేదిక వివరాలు`                                                          | Verify concise label length and button wrapping on `360px` / `390px` mobile header, drawer, and `/map` header CTA.    |
| `report.photo.*`, `report.location.*`, `report.fields.*`                             | Safety notice, WebP/JPEG compression hints, 10 km coverage badge (`నెల్లూరు పైలట్ పరిధిలో ఉంది`), missing sign note | Verify natural comprehension of `గుర్తు` (landmark), `సమీప కూడలి`, `తప్పిపోయినట్లు భావిస్తున్న రహదారి సూచిక`, and GPS error notices. |
| `report.access.*`, `report.errors.*`, `myReports.*`                                  | Pilot restriction explanation, hourly/daily quota terms, moderation states (`సమీక్ష పెండింగ్‌లో ఉంది`)             | Confirm neutral, non-governmental tone (`RoadSense స్వతంత్ర పౌర వేదిక`) and intuitive error recovery copy.                 |

## Phase 7 Additions (Duplicate Grouping Status & Retry Flow)

| Key Scope                                               | Current Telugu Focus                                                          | Review Focus                                                                                                        |
| ------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `myReports.matchingStates.*`                            | `కొత్త వ్యక్తిగత అభ్యర్థిగా చేర్చబడింది`, `నకిలీ సమీక్షకు వేచి ఉంది`, `మళ్ళీ తలెత్తిన సమస్యగా సమీక్షలో ఉంది` | Verify citizen clarity without technical DB terms (`candidate`, `recurrence`) clipping on 360px mobile cards.       |
| `myReports.actions.retryMatching`, `myReports.detail.*` | `పోలిక తనిఖీని మళ్ళీ చేయండి`, `నకిలీ పోలిక స్థితి`                                            | Confirm natural Telugu phrasing for privacy note explaining unpublished matches stay internal to moderation review. |

## Phase 8C Cleanup

- Removed deprecated `report.ai.*` and `myReports.detail.ai*` browser AI strings following the permanent removal of client ML inference; replaced prior browser-screening disclaimers in `home.safety.items.unverifiedSingleReport`, `home.principles.evidenceDetail`, `about.sections.verification.body`, and `about.sections.limitations.body` with non-AI geospatial/fingerprinting/evidence terminology pending native-speaker review.

## Phase 9 Additions (Evidence Assessment, Community Verification & Public Hazard Detail)

| Key Scope                                                       | Current Telugu Focus                                                                          | Review Focus                                                                                                                    |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `routes.hazardDetail`, `hazardDetail.*`                         | `ప్రమాద వివరాలు`, `ప్రచురించిన ప్రమాద రికార్డు`                                                           | Confirm concise public record heading and navigation actions wrap cleanly on narrow mobile screens.                             |
| `map.verification.*`                                            | `సమాజ ధృవీకరణ`, `ఇంకా ఉంది`, `తప్పు సమాచారం`, non-accusatory eligibility and weighted-trust messages | Verify respectful, non-accusatory wording for `savedUnweighted`, self-reporter restrictions, and cooldown/rate-limit feedback.  |
| `myReports.assessmentStates.*`, `myReports.assessmentReasons.*` | `సర్వర్ ఆధార అంచనా`, `మాడరేషన్ సమీక్ష అవసరం`, EXIF/dimension/fingerprint notices                       | Verify clear distinction between technical binary checks and moderation review without implying proof of authenticity or fraud. |

## Phase 10 Additions (Repair Claims, Independent Repair Verification, Reopening & Lifecycle Timeline)

| Key Scope                                                 | Current Telugu Focus                                                                            | Review Focus                                                                                                                   |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `routes.repairs`, `routes.repairHazard`                   | `మరమ్మతుల పరిశీలన`, `మరమ్మతు ఆధారాలు సమర్పించండి`                                                        | Verify mobile wrapping at `360px` / `390px` width in top drawer nav and buttons.                                               |
| `repairs.outcomes.*`, `repairs.claimStates.*`             | `మరమ్మతు జరిగిందని నిర్ధారణ`, `అసంపూర్ణ మరమ్మతు`, `ఇంకా దెబ్బతిని ఉంది`, `అస్పష్టం`                              | Confirm clear separation between community outcome options and official moderation resolution (`మరమ్మతు ధృవీకరించబడింది`).          |
| `repairs.reopen.*`, `repairs.panel.*`, `repairs.submit.*` | Non-auto-resolving safety notice, episode badge (`దశ చక్రం`), recurring-damage reopening reasons | Verify citizen comprehension that submitted repair claims do not certify road safety or resolution prior to moderation review. |

- Phase 10 layout status notes (`nav.sidebarPilotNote`, `footer.statusNote`) updated alongside Phase 10 repair verification copy; requires native Telugu review before public launch.

## Phase 11 Additions (Admin Moderation, Manual Photo Redaction & Role Governance — Retired in Phase 11B)

- Legacy `routes.admin*`, `admin.*`, `hazardDetail.publicPhotos.*` image labels, and `myReports.detail.moderationFeedbackTitle` / `needsAdditionalInfoBadge` keys were removed in Phase 11B when RoadSense switched to a citizen-only, community-driven architecture.

## Phase 11B Additions (Admin Removal, Automated Publication & Community Consensus)

| Key Scope                                                                    | Current Telugu Focus                                                              | Review Focus                                                                                                                      |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `map.statuses.*`, `repairs.directory.filters.*`, `repairs.claimStates.*`     | `నిర్ధారించబడనిది`, `సముదాయం నిర్ధారించింది`, `వివాదాస్పదం`, `సముదాయం పరిష్కరించింది`, `పాతదిగా గుర్తించబడింది` | Verify concise 7-status badge clarity across 360px mobile cards and distinct contrast between `వివాదాస్పదం` and `సముదాయం పరిష్కరించింది`.   |
| `map.verification.*`, `repairs.verification.*`, `repairs.reopen.*`           | `48+ గంటల ఖాతా వయస్సు`, `కొత్త మద్దతు ఫోటో`, `సమాజ ఏకాభిప్రాయ పరిమితులు`                         | Confirm respectful non-accusatory phrasing for 48-hour maturity, prior-contribution requirements, and mandatory reopening photos. |
| `hazardDetail.publicPhotos.noneNotice`, `myReports.assessmentDescriptions.*` | `సమర్పించిన ఫోటోలు ఎల్లప్పుడూ కఠినంగా గోప్యంగా ఉంటాయి`                                          | Confirm clear privacy notice explaining citizen photos never publish publicly and only structured records publish automatically.  |

## Phase 12 Additions (Live Analytics & Recurring Hazard Insights)

| Key Scope                                    | Current Telugu Focus                                  | Review Focus                                                                                                                              |
| -------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `routes.analytics`, `analytics.metrics.*`    | `విశ్లేషణలు`, `సముదాయం పరిష్కరించిన ప్రమాదాలు`, `సగటు మధ్యమ సమయం` | Verify native civic clarity for `సగటు మధ్యమ సమయం` (median time) and `ప్రభుత్వ మరమ్మతు సమయం కాదు` without implying government repair telemetry. |
| `analytics.charts.*`, `analytics.hotspots.*` | `ప్రమాద వర్గాల వారీగా విభజన`, `భౌగోళిక ప్రమాద హాట్‌స్పాట్‌లు`           | Confirm concise chart axis/legend wrapping at `360px` / `390px` width without vertical/horizontal Telugu clipping.                        |
| `analytics.recurring.*`, `emptyStates.*`     | `పునరావృత ప్రమాదాలు`, `మునుపటి సముదాయ పరిష్కార తేదీలు`           | Verify accurate citizen comprehension of canonical post-resolution recurrence vs nearby unrelated hazards.                                |

## Phase 13 Additions (Offline Support, PWA & Mobile Localization)

| Key Scope                                          | Current Telugu Focus                                                     | Review Focus                                                                                                                              |
| -------------------------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `offline.status.*`, `offline.reportMode.*`         | `ఆఫ్‌లైన్ మోడ్`, `స్థానికంగా డ్రాఫ్ట్ సేవ్ చేయండి`, `ఇంటర్నెట్ కనెక్ట్ అయిన తర్వాత సర్వర్ నిర్ధారిస్తుంది` | Confirm clarity that offline drafts remain on-device until manual reconnection submit and still require server quota/boundary validation. |
| `offline.drafts.*`, `offline.errors.*`             | `7 రోజుల తర్వాత గడువు ముగుస్తుంది`, `మీ అనుమతి లేకుండా స్వయంచాలకంగా సమర్పించబడవు`      | Verify concise status/action wrapping (`డ్రాఫ్ట్ కొనసాగించండి`, `సేవ్ చేసిన డ్రాఫ్ట్ సమర్పించండి`, `డ్రాఫ్ట్ తొలగించండి`) on `360px` / `390px` cards.               |
| `offline.account.*`, `offline.location.*`, `pwa.*` | `స్థానిక డ్రాఫ్ట్‌లను తొలగించి సైన్ అవుట్ చేయండి`, `యాప్ ఇన్‌స్టాల్ చేయండి`, `యాప్ నవీకరించండి`      | Confirm respectful privacy disclosure for shared-device logout warnings and clear manual home-screen install guidance.                    |

## Phase 14 Additions (Privacy, Legal Documents, Consent & Self-Service Rights)

| Key Scope                                                  | Current Telugu Focus                                                   | Review Focus                                                                                                                                           |
| ---------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `legal.privacy.*`, `legal.terms.*`, `legal.guidelines.*`   | `డిజిటల్ పర్సనల్ డేటా ప్రొటెక్షన్ చట్టం, 2023`, `ప్రైవేట్ Supabase నిల్వ`, `112`          | Native-speaker & Indian legal terminology review across DPDP Act 2023 / DPDP Rules 2025 sections, non-government disclaimers, and photo privacy rules. |
| `legal.consent.*`, `legal.onboarding.*`, `legal.account.*` | `[తప్పనిసరి]`, `[ఐచ్ఛికం]`, `నిర్ధారించడానికి DELETE అని టైప్ చేయండి`, `శాశ్వత ఖాతా తొలగింపు` | Verify clear distinction between mandatory terms acceptance and opt-in privacy preference, plus unmistakable permanent account deletion warnings.      |
| `privacyReport.*`                                          | `గోప్యత లేదా కంటెంట్ ఉల్లంఘనను నివేదించండి`, `సూచన ID`, `DPDP సవరణ లేదా గోప్యతా ఫిర్యాదు` | Confirm respectful non-bureaucratic phrasing and clean mobile wrapping on `360px` / `390px` viewports across `/privacy` and `/hazards/:hazardId`.      |

## Pre-Deployment Nationwide Coverage & Citizen Language Refinements

| Key Scope                                                                          | Current Telugu Focus                                                           | Review Focus                                                                                                                        |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `app.pilotBadge`, `home.*`, `about.*`, `map.*`, `report.location.*`, `analytics.*` | `భారతదేశ విస్తీర్ణం`, `భారతదేశం అంతటా`, `భారతదేశ కవరేజీ పరిధిలో ఉంది`, `భారతదేశ మ్యాప్‌కు వెళ్ళండి`     | Confirm natural Telugu wording for India-wide civic coverage while accurately referencing historical Nellore initial field testing. |
| `landing.mapPreview.*`, `landing.showcase.*`                                       | `జాతీయ విస్తీర్ణ ప్రదర్శన`, `ఉదాహరణ మ్యాప్ · నమూనా నివేదికలు`, `సముదాయం పరిష్కరించింది`, city labels | Confirm natural Telugu readability across static India map legend chips, city names, and demo disclaimer banner at `360px` width.   |
| `myReports.*`, `map.verification.*`, `hazardDetail.recordTitle`                    | `మీ నివేదికను తనిఖీ చేస్తోంది`, `నివేదిక అందింది`, `ప్రమాదం ఇంకా ఉంది`, `తప్పు సమాచారాన్ని నివేదించండి`     | Confirm non-technical citizen comprehensibility without developer/database jargon, and clean button wrapping at `360px` width.      |

## Liquid Glass Unauthenticated Landing Page Additions

| Key Scope                                                      | Current Telugu Focus                                                                     | Review Focus                                                                                                                                          |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `landing.nav.*`, `landing.controls.*`, `landing.footer.*`      | `గురించి`, `ఎలా పనిచేస్తుంది`, `మ్యాప్ చూడండి`, `వీడియో పాజ్`, `స్వతంత్ర పౌర సాంకేతిక వేదిక`                     | Verify crisp header and mobile drawer button wrapping (`360px`/`390px`), pause control clarity, and pre-launch disclaimer.                            |
| `landing.c1.*`, `landing.c2.*`, `landing.c3.*`, `landing.c4.*` | `ప్రతి రహదారి ముఖ్యమే.`, `RoadSense గురించి`, `గమనించండి. నివేదించండి.`, `మెరుగైన రహదారులు మనతోనే మొదలవుతాయి.` | Confirm natural Telugu rhythm and concise line height across expanded Chapter 01 intro + About section without overflowing onto the clear video area. |
| `landing.showcase.*`                                           | `రహదారి ప్రమాద ఫోటోల ప్రదర్శన`, `దెబ్బతిన్న రహదారి హెచ్చరిక బోర్డు`                                         | Verify concise Telugu accessible alt labels for `P1`–`P3` showcase photographs and header/button fit (`ఖాతా సృష్టించు`, `లాగిన్`).                           |
| `auth.welcome.*`                                               | `స్వాగతం` / `RoadSense`                                                                    | Confirm stacked post-authentication welcome greeting rhythm above `RoadSense` without overlapping or clipping on `360px` mobile screens.              |

## Authenticated Application Redesign Additions

| Key Scope                                             | Current Telugu Focus                                                | Review Focus                                                                                                                      |
| ----------------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `nav.collapseSidebar`, `nav.expandSidebar`            | `సైడ్‌బార్‌ను కుదించండి`, `సైడ్‌బార్‌ను విస్తరించండి`                             | Confirm concise icon-only desktop sidebar toggle labels and hover tooltips fit comfortably in Telugu.                             |
| `home.dashboard.*`                                    | `తిరిగి స్వాగతం`, `పౌర అవలోకనం`, `సమర్పించిన నివేదికలు`, `మీ ఇటీవలి నివేదికల కార్యకలాపాలు` | Confirm natural citizen greeting and concise dashboard summary labels across desktop and `360px` mobile viewports.                |
| `about.media.*`, `guide.media.*`, `report.progress.*` | `సమస్య వర్గం`, `ఫోటో ఆధారం`, `పరిస్థితి వివరాలు`, `సమీక్ష మరియు సమర్పణ`            | Verify 5-stage report progress bar labels wrap cleanly on `360px`/`390px` mobile screens alongside natural photographic captions. |

## Anonymous Reporting & Privacy Disclosure Additions

| Key Scope                                                                                | Current Telugu Focus                                                                               | Review Focus                                                                                                                     |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `routes.reportAnonymous`, `landing.c1.primaryAction`, `landing.c1.primarySupportingNote` | `ప్రమాదాన్ని నివేదించండి`, `ఖాతా అవసరం లేదు.`, `ఖాతా లేకుండా ప్రమాద నివేదన`                                            | Confirm natural concise CTA and subtitle wrapping on landing hero mobile (`360px`) without overlapping clear road video.         |
| `anonymousReport.*`, `legal.privacy.sections.anonymousReporting`                         | `అజ్ఞాత నివేదన`, `కీ-హాష్ చేసిన IP పరిమితి`, `00:00 UTC / 05:30 IST`, `నివేదిక సూచన సంఖ్య`, daily limit error text | Confirm native clarity explaining private photos, no guest-account creation, daily 3/IP limit, and non-confirmed initial status. |
