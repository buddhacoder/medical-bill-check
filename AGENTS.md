# AGENTS.md

Medical Bill Checker: a React + Vite front end and a small Express back end in TypeScript, with no database or accounts. It flags possible billing errors for a person to review. See `README.md` for product behaviour.

## Setup and commands

Use Node 22 (`engines.node` is `22.x`).

```sh
npm ci
npm run dev        # API on 127.0.0.1:3001, web on 127.0.0.1:5173
npm run typecheck  # tsc --noEmit
npm run test       # vitest run (tests/**/*.test.ts)
npm run build      # client, prerendered pages and server bundle into dist/
npm run check      # typecheck, test, build
npm start          # serve dist/ after a build
scripts/check.sh   # npm ci, then typecheck, test, build (what CI runs)
```

Browser tests are separate and not in CI: `npx playwright install chromium webkit`, `npm run build`, `npm run test:e2e` (uses port 3101).

No API keys are needed. Optional settings are listed in `.env.example`.

## OCR prebuild

`scripts/prepare-ocr.mjs` runs before `dev` and `build`. It only copies files from installed packages (`tesseract.js`, `tesseract.js-core`, `@tesseract.js-data/eng`) into `public/ocr/` (worker, three WASM cores, English data, licenses) and writes `licenses/NOTICE.txt`. It needs `npm ci` first and no network.

`public/ocr/` is committed. After changing those packages, run the script, commit the result, update the versions hard-coded in its `NOTICE.txt` text, and check the worker protocol in `src/ocr.ts`.

## Structure

| Path | Contents |
| --- | --- |
| `src/` | React UI, file reading and OCR, public page content, WebMCP tools, prerender entry |
| `server/` | Express app, parser, questions, providers, analysis, public MCP and Markdown |
| `shared/` | Types, the three synthetic example bills, content negotiation helpers |
| `api/index.ts` | Vercel function wrapping the Express app (no static serving) |
| `proxy.ts`, `middleware.ts`, `vercel.json` | Vercel Markdown negotiation, routes and headers |
| `scripts/` | OCR prep, prerender, check script, deployment verifiers |
| `tests/`, `e2e/` | Vitest and Playwright |

## Conventions

- ES modules and strict TypeScript. Server code imports local modules with a `.js` suffix.
- Code does all money arithmetic (integer cents), thresholds and ranking. A model only extracts text and answers typed questions.
- Never log or store bill text, and never return upstream provider errors to the client. API responses stay `no-store`.
- AI is off unless the request sets `use_ai` and `consent`. Public MCP tools never accept a person's bill.
- Use only synthetic bills in tests and fixtures. Keep credentials server-side, never in `VITE_*`.
- Security headers live in both `server/app.ts` and `vercel.json`. Change them together.
- Describe findings as possible errors to verify, never as fraud, debt or guaranteed savings.

## Glossary

- **EOB**: Explanation of Benefits, the insurer's statement for a claim.
- **Allowed amount**: the claim-wide amount on the EOB. Charges above it may be normal adjustments.
- **Unbundling**: billing a component separately when a billed panel may already include it.
- **Extraction**: turning bill and EOB text into a `BillState`; `incomplete` holds the estimate back.
- **Atomic question**: one typed yes/no or 0-2 severity check over a `BillState`.
- **Provider**: who answers questions: `local` heuristics, `openai` or `typesafe`.
- **Finding**: one flagged item with confidence and a question for the billing office. `likely` means confidence of 0.75 or more, otherwise `possible`.
