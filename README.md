# Medical Bill Check

> Curated project snapshot. Live AI inference and deployment have not been independently verified; provider tests described below are mocked. This is an educational screening tool, not a determination of fraud or guaranteed savings. Do not use real patient data without an appropriate privacy and security review. Local artifacts and the social preview image are omitted.

# Medical Bill Checker

A complete, single-deployment medical bill review app. React + Vite + TypeScript provides the checker and prerendered public pages; a small Express backend processes requests. No database or account is needed. Vercel serves static pages through its CDN, negotiates public Markdown through routing middleware, and runs the API and public MCP endpoint through one function; local hosting serves everything from Node.

Medical Bill Checker flags possible billing errors for you to review and dispute. It is not medical, legal, or billing advice, and cannot guarantee accuracy.

## Run it

Requires **Node.js 22.12 or later** and npm.

```sh
cd medical-bill-check
npm install
npm run dev
```

Open **http://127.0.0.1:5173**. Choose one of the three synthetic example bills and click **Check my bill**. All examples work without API credentials. The API runs on port 3001 during development.

For a single production process:

```sh
npm run build
npm start
```

Open **http://127.0.0.1:3001**. Run commands from the project directory so the server can locate `dist/client`.

## Optional AI setup

Copy `.env.example` to `.env` and add your own server-side credentials. Never put a key in a `VITE_` variable, browser code, or a committed file.

```sh
cp .env.example .env
```

| Configuration | Extraction | Atomic judgments |
| --- | --- | --- |
| No keys, or AI unchecked | Local bounded text parser | Explicitly labeled local heuristics |
| `OPENAI_API_KEY` | One strict structured extraction call for bill + EOB | Independent strict JSON-schema answers |
| `TYPESAFE_API_KEY` only | Local parser | TypeSafe System One |
| Both keys | One OpenAI extraction call | TypeSafe System One, preferred |

Optional model settings: `OPENAI_MODEL=gpt-4.1-mini`, `TYPESAFE_MODEL=jev-latest`. Restart the server after changing settings. AI processing is off by default; the user must select it and acknowledge the data-sharing disclosure. A provider failure produces an error rather than silently sending a bill to another provider. Basic checks remain available.

No provider credentials were available when this app was built. Provider request/response contracts are covered by mocked tests; **live AI inference has not been verified**. Model confidence is a signal for review, not proof of billing correctness or a calibrated guarantee.

## Input and output

- Paste a bill, photograph a page, or upload JPG/JPEG, PNG, WebP, TXT, CSV or PDF (including scanned pages). The same options work for the optional EOB. A phone camera chooser is requested with native HTML capture; availability depends on the browser/device. HEIC needs a JPG export or screenshot.
- File reading and English OCR run on the device. Review and correct the extracted text, confirm the dates/quantities/amounts, then accept it. Add a page preserves existing text by default; replacement is explicit. Reading, confirming or cancelling an import makes no analysis request. Select Check my bill to send the reviewed form text.
- Images: 15 MB maximum; documents: 5 MB; PDFs: 20 total pages and no more than 5 scanned pages. Canvas dimensions and recognition time are bounded. Cancel terminates recognition, including during initialization; errors preserve existing input. OCR is not guaranteed to preserve digits or tabular layout.
- `npm run dev` and `npm run build` prepare pinned, licensed OCR assets under `public/ocr/` from npm packages. They load only when recognition is needed, from the same origin. The language/engine download on first use needs a connection; bill images never go to a cloud OCR service. OCR does not use IndexedDB. Public code/language assets may be cached by the browser; they contain no bill data.
- Add an optional EOB covering the **same claim and services**. The supplied schema supports one claim-wide allowed amount and one patient-responsibility amount, not per-line insurance allowances.
- Review the parsed line items, extraction warnings, ranked findings, confidence labels, and questions to ask the billing office. Missing codes or dates remain visible. Partial parsing is marked rather than passed off as a complete audit.
- Use **Clear all** or **Start over** to clear the current browser session's inputs and report. Refreshing also clears them. No browser storage is used.

The easiest local format is:

```text
Date | Code | Description | Units | Amount
2026-08-14 | 99213 | Established patient office visit | 1 | $180.00
2026-08-14 | 99213 | Established patient office visit | 1 | $180.00
Total charges: $360.00
```

`Amount` is the **extended amount for the whole line**. Medical Bill Checker does not multiply it by units. Local mode supports common dated, delimited, and plain-text rows; it cannot understand every provider's layout. Maximum: 20,000 characters per bill/EOB and 40 bill lines. Simplify unusual layouts or enable AI after reviewing its disclosure.

## How the checks work

Application code controls parsing, question selection, routing, confidence thresholds, ranking, explanations, and all arithmetic. The model never decides what code executes and never calculates the estimate.

1. **Extraction:** one optional OpenAI structured-output call extracts bill lines and EOB amounts. Local parsing is always available. Missing totals are calculated from parsed lines and labeled; uncertain/incomplete extraction produces warnings.
2. **Atomic questions:** `askQuestions(state, questions)` returns typed `{ value, confidence }` answers over the same state. Duplicate, bundle, quantity, description/code, and per-line 0–2 severity questions are independent. TypeSafe batches them; OpenAI uses bounded parallel requests. Question count, concurrency, and time are bounded.
3. **Deterministic checks:** integer-cent calculations check the line sum and compare each line and the total against the claim-wide EOB allowance. A line above the claim allowance is a screening observation, not proof that a line exceeded its own allowed rate.
4. **Composition:** supported findings at confidence **≥ 0.75** are labeled likely; lower-confidence findings are possible and need review. Code links each finding to source lines, creates the billing-office question, and ranks by dollar impact.

The estimate covers high-confidence corroborated extra duplicate charges, supported unbundled charges, and the aggregate billed amount above the allowance. **Overlapping dollars are subtracted.** A $425 bill with a $240 allowance and a $180 duplicate has $185 of unique charges to investigate, not $365. The report exposes the components and overlap adjustment. Repeated lines are grouped so three identical $100 lines count at most $200 extra. Credits reduce the net bill. The estimate cannot exceed the positive bill amount. If extraction is incomplete, the UI shows **Not yet estimated** and asks the user to review the parsed data instead of implying a clean $0 result.

Quantity concerns and description/code mismatches have no reliable correction price in this schema, so their impact is unknown and excluded. Math discrepancies are shown separately and excluded from the requested estimate formula. A zero estimate does not mean the bill is correct.

**Billed charges are not the same as money owed.** Insurers often adjust charges to an allowed amount. The estimate is an amount to clarify, not a confirmed refund, debt, or promised savings. Patient responsibility is displayed separately. See [CMS: how to read an EOB](https://www.cms.gov/initiatives/your-patient-rights/medical-bill-rights/get-help/medical-bill-guides-resources/how-read-health-insurance-explanation-benefits).

The small bundled-code map is illustrative and incomplete. It is not a comprehensive payer policy or licensed codebook. Modifiers, repeat services, medical necessity, payer rules, and dates can change whether separate billing is appropriate. See [CMS NCCI 2026, Chapter 10](https://www.cms.gov/files/document/10-chapter10-ncci-medicare-policy-manual-2026-final.pdf).

## Privacy and deployment

Bill content is held only in browser state and request memory. There is no database, upload directory, analytics, request-body logger, cookie, browser persistence, or result cache. API responses use `Cache-Control: no-store`. Clear/reset and page refresh remove the visible browser state; JavaScript runtime memory is reclaimed normally, not cryptographically erased.

Basic mode sends text only to your Medical Bill Checker server. Optional AI mode sends bill text or structured lines to the configured provider(s). OpenAI requests specify `store: false`; provider and hosting retention policies still apply independently. This app is not a HIPAA compliance certification. Use synthetic or de-identified examples until your hosting/provider arrangements are suitable for your intended data.

To deploy with Docker:

```sh
docker build -t billcheck .
docker run --rm -p 3001:3001 --env-file .env -e HOST=0.0.0.0 billcheck
```

If no `.env` exists, omit `--env-file .env`. The image serves UI + API on port 3001 as a non-root user. You can also deploy the project to a Node-compatible host with `npm ci && npm run build` as the build command and `npm start` as the start command. Set `HOST=0.0.0.0`, the host's `PORT`, and `APP_ORIGIN` to the canonical HTTPS URL. If a trusted reverse proxy terminates HTTPS, configure `TRUST_PROXY_HOPS` to that exact proxy count; leave it at zero otherwise.

Use HTTPS and disable request/response-body capture at the hosting/proxy layer. The built-in per-IP rate limit and global concurrency cap are deliberately small; a public paid-AI deployment should additionally use the host's access controls and provider spending limits. Current deployment details are below.

## Deploy on Vercel

Production: [Medical Bill Checker](https://medical-bill-checker-five.vercel.app). The Vercel project is `medical-bill-checker` in the `buddhacoders` team. `vercel.json` serves the Vite build from `dist/client` and routes `/api/*` to one Express function in `api/index.ts`. Local `npm start` and Docker still serve both layers in one Node process.

```bash
vercel link --yes --project medical-bill-checker
vercel pull --yes --environment=production
vercel build --prod
node scripts/check-vercel-routing.mjs
vercel deploy --prebuilt --prod
```

The project pins Node 22. Deploy without API keys for basic checks and all three synthetic examples. Configure optional AI keys in Vercel's environment settings only if needed; never upload `.env` files or put secrets in `VITE_*` values. Leave `APP_ORIGIN` and `TRUST_PROXY_HOPS` unset on Vercel: the app validates the actual request origin and trusts the platform's single proxy hop. For a canonical-only origin policy, `APP_ORIGIN` may be set deliberately, but preview hostnames will then be rejected.

Static security headers are set at the CDN because static files do not pass through Express. API responses remain `no-store, private`; analysis uses request memory. Rate limits and concurrency limits are per function instance, not a distributed usage quota. The function limit is 120 seconds. Platform logging/retention policies still apply separately; this deployment does not establish HIPAA compliance.

The adapter follows [Vercel's Node runtime](https://vercel.com/docs/functions/runtimes/node-js) and [project configuration](https://vercel.com/docs/project-configuration/vercel-json). Deployment verification uses synthetic examples only, including HTTPS-origin checks and PDF-worker asset loading.

## Verify

```sh
npm run check                 # Strict types, unit/API tests, production build
npx playwright install chromium
npm run test:e2e              # Synthetic browser tests against the production server
npm audit
```

Tests use synthetic bills only. Do not use real patient data in screenshots or test fixtures. Browser tests require a fresh production build and reserve port 3101. The Node production build and browser workflow were executed locally. The Dockerfile is included; its image was not built here because the Docker daemon was not running.

## Files

| Path | Purpose |
| --- | --- |
| `src/` | Single-page UI, local file reading, responsive styling |
| `shared/types.ts` | Typed bill, questions, answers, findings and report contracts |
| `shared/examples.ts` | Three synthetic bills with intentional errors |
| `server/parser.ts` | Local parsing and one-call structured extraction |
| `server/questions.ts`, `server/providers.ts` | Atomic questions and interchangeable provider implementations |
| `server/reference.ts`, `server/analysis.ts` | Limited seed references and deterministic calculations |
| `server/app.ts`, `server/index.ts` | Validated, bounded API and single-process production hosting |
| `tests/`, `e2e/` | Calculation, parser, provider, API, and browser verification |
| `Dockerfile`, `.env.example` | Deployment and server-only configuration |
| `context/`, `docs/REVIEW.md` | Project specification, progress and review boundaries |

API reference: [TypeSafe System One](https://docs.typesafe.ai/api), [OpenAI Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs).

## Public pages, discovery and advertising

`npm run build` builds the browser bundle, renders the same React routes into HTML, generates canonical/social metadata, factual structured data, `robots.txt`, `sitemap.xml` and a real 404 page, then bundles the Node server. Guides work without JavaScript. The interactive checker requires it. There is no crawler-specific version of the site.

- `/`: checker, fictional preview, instructions and FAQ.
- `/guides/`: guide index, linking to three original, source-linked bill guides.
- `/how-it-works/`: actual checks, estimate calculation and limitations.
- `/privacy/`: request processing, optional AI, hosting, clearing and sharing.
- `/about/`: purpose, scope, price and limitations.
- `/developers/`: JSON API, public MCP, browser WebMCP, limits and privacy contracts.

Canonical links and generic sharing use `src/site-config.ts`. Update its `SITE_URL` when adopting a custom domain and redeploy; do not point canonical links at localhost or individual preview deployments. Vercel redirects public paths to trailing-slash URLs. Existing API requests follow same-origin redirects with their POST body intact.

The site uses self-hosted Source Sans 3 (SIL Open Font License in `public/fonts/LICENSE.md`) and a locally served 1200×630 social preview. No runtime request to a font or image provider is needed. Site sharing uses the canonical homepage only; report details are included only in the separate, explicit copy/print actions.

**Advertisements are off.** No ad scripts, analytics, session replay, cookies or bill persistence were added. Optional build-time `ADSENSE_PUBLISHER_ID` and `GOOGLE_SITE_VERIFICATION` can add genuine ownership verification metadata; they do not activate ads. See [the search and advertising launch guide](docs/SEARCH_AND_ADVERTISING.md) for account, consent, contact, placement and measurement requirements. Never place ad scripts in the checker document.

## Browser assistants and public MCP

In a browser that implements the current experimental WebMCP API, the checker registers `get_checker_capabilities({})`, `request_bill_review({})` and `get_review_summary({request_id})` through `document.modelContext`. Capabilities contain no current user or bill data. A review request returns an opaque ID immediately, displays a disclosure on the page and requires a fresh **Check and allow sharing** action. The assistant retrieves the approved summary once using that ID. This avoids holding a tool call open while a person reads the disclosure. It uses the currently reviewed inputs and the existing AI preference. Tools cannot set that preference, assert consent or confirm OCR text.

The shared summary contains readiness, the estimate, up to five findings with line numbers, confidence, dollar impact and fixed question templates, plus counts and limitations. It omits raw text, service descriptions, codes, dates, filenames, full structured bill state and arbitrary model text. Even this reduced summary may be sensitive; the requesting assistant's own provider policies apply. Only one operation is retained in browser memory; its ID and any unread summary expire five minutes after the request. Edits, imports, reset, navigation or cancellation invalidate pending sharing, including completed unread summaries. Cancellation aborts the browser request but cannot guarantee that upstream processing already received will stop. Browsers without WebMCP retain the ordinary form.

The separate, public Streamable HTTP MCP endpoint is **`/mcp/`**. It is stateless, requires no account, and exposes `capabilities`, `list_guides`, `get_guide` and `analyze_example`. The last two accept only a known public guide path or built-in fictional example ID. They cannot accept a person's bill, access the browser session or retrieve a saved report. No AI provider is called by public MCP tools. Unknown fields are rejected; inputs and request rate are bounded.

Public discovery includes `/llms.txt`, `/llms-full.txt`, `/openapi.json`, `/server.json`, `/.well-known/mcp` and `/.well-known/api-catalog`. Public page URLs support `Accept: text/markdown` with `Vary: Accept` and uncached Markdown responses; ordinary navigations receive HTML. Unknown pages preserve HTTP 404 with useful links in either representation. Discovery metadata describes the actual product; no public contact/address or registry verification is invented.

Canonical JSON routes are `/api/v1/config/` and `/api/v1/analyze/`. Existing unversioned routes remain supported and share the same handlers and limits. `X-BillCheck-API-Version: 1`, `RateLimit` and `RateLimit-Policy` advertise the contract and remaining quota; HTTP 429 includes `Retry-After`. Configuration requests allow 120 per minute, while analyses allow 30 per ten minutes per client, per server instance. Compatible fields may be added to v1; breaking changes require a new major route. Planned retirement will be announced in the developer documentation and through `Deprecation`/`Sunset` headers at least 90 days in advance. No current route has a retirement date.

After a production build, verify local or deployed routes with synthetic data:

```sh
npx tsx scripts/verify-public.ts https://medical-bill-checker-five.vercel.app
npx tsx scripts/verify-agent-readiness.ts https://medical-bill-checker-five.vercel.app
```

The WebMCP E2E tests use the installed Chromium implementation with the experimental feature enabled; protocol unit tests also cover cancellation and failure paths. This does not imply that every browser or assistant currently supports WebMCP. See [agent-readiness decisions and release evidence](docs/AGENT_READINESS.md).
