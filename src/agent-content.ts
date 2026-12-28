import { CONTENT_PAGES } from './content.js';
import { CONTENT_UPDATED, SITE_NAME, SITE_URL } from './site-config.js';
import { DISCLAIMER } from '../shared/types.js';

/** Authored public content only. Never accepts a bill, report or browser state. */
export const PUBLIC_GUIDES = CONTENT_PAGES.filter(page => page.kind === 'guide').map(page => ({
  path: page.path, title: page.heading, description: page.description,
}));
export const PUBLIC_MCP_URL = `${SITE_URL}/mcp/`;
export const PUBLIC_PAGE_PATHS = ['/', '/guides/', ...CONTENT_PAGES.map(page => page.path)];
const absolute = (url: string) => url.startsWith('/') ? `${SITE_URL}${url}` : url;
const link = (label: string, url: string) => `[${label}](${absolute(url)})`;
const footer = `\n\n## Important limitation\n\n${DISCLAIMER}\n\n${link('Privacy and data handling', '/privacy/')} · ${link('How the checker works', '/how-it-works/')}\n`;

export function getPublicMarkdown(pathname: string): { markdown: string; title: string } | null {
  // Normalize only known page paths, without decoding or reflecting arbitrary input.
  const path = pathname.replace(/\/index\.html$/, '/').replace(/\/+$/, '') + '/';
  if (path === '/') {
    return {
      title: SITE_NAME,
      markdown: `# Medical Bill Checker\n\n> A free tool for reviewing an itemized U.S. medical bill and preparing questions for the billing office.\n\nCanonical URL: ${SITE_URL}/\nUpdated: ${CONTENT_UPDATED}\n\n## What it does\n\nPhotograph, upload or paste an itemized medical bill. Add the matching Explanation of Benefits (EOB) if available. Review imported text before checking. The report flags possible repeated charges, selected code and quantity concerns, arithmetic discrepancies and charges above a single claim-wide insurance allowance.\n\nFindings include line references, confidence labels, an amount to investigate when it can be estimated, and questions to ask. Estimates are not corrected balances, payment instructions or guaranteed savings. An allowance difference may be an adjustment, not money owed. A zero estimate does not certify a bill.\n\n## Use the checker\n\n${link('Open the free medical bill checker', '/#checker')}. No account or payment is required. Three fictional example bills are available before entering personal information.\n\nFiles: JPEG, PNG and WebP up to 15 MB; PDF, TXT and CSV up to 5 MB. PDFs may contain up to 20 pages including at most 5 scanned pages. Printed English text recognition runs on the device. Bill and EOB text each support 20,000 characters; a review supports up to 40 service lines.\n\n## Privacy and approval\n\nPhotos and files are read in the browser. Checking sends reviewed text to the app’s server for processing in memory. The app saves no bill history or reports and loads no advertising or analytics scripts. Optional AI requires a separate opt-in when available. A compatible browser assistant needs explicit approval on the page each time before a check shares a limited summary. Hosting and assistant providers have their own processing policies. Remove unnecessary identifiers first.\n\n## Learn before you check\n\n${PUBLIC_GUIDES.map(guide => `- ${link(guide.title, guide.path)}: ${guide.description}`).join('\n')}\n- ${link('About Medical Bill Checker', '/about/')}\n- ${link('Developer and agent documentation', '/developers/')}\n- ${link('Agent instructions', '/llms.txt')}\n${footer}`,
    };
  }
  if (path === '/guides/') return {
    title: 'Medical bill guides',
    markdown: `# Medical bill guides\n\nPractical, source-linked explanations for reading itemized bills, matching insurance documents and preparing specific questions.\n\n${PUBLIC_GUIDES.map(guide => `- ${link(guide.title, guide.path)}: ${guide.description}`).join('\n')}\n${footer}`,
  };
  const page = CONTENT_PAGES.find(page => page.path === path);
  if (!page) return null;
  const sections = page.sections.map(section => [
    `## ${section.heading}`, ...section.paragraphs,
    ...(section.bullets ? [section.bullets.map(item => `- ${item}`).join('\n')] : []),
    ...(section.code ? [`\`\`\`text\n${section.code}\n\`\`\``] : []),
    ...(section.links ? [section.links.map(item => `- ${link(item.label, item.url)}`).join('\n')] : []),
  ].join('\n\n'));
  return { title: page.title, markdown: [
    `# ${page.heading}`, `Canonical URL: ${SITE_URL}${page.path}\nUpdated: ${page.updated}`, page.intro, ...sections,
    ...(page.sources.length ? ['## Sources and further reading', page.sources.map(source => `- ${link(source.label, source.url)}`).join('\n')] : []),
    footer,
  ].join('\n\n') };
}

export function getAgentInstructions(): string {
  return `# Medical Bill Checker\n\n> Free, independent educational review of itemized U.S. medical bills. Identify possible discrepancies and prepare questions; never decide what a person owes or promise savings.\n\n## When to use\n\nUse for repeated-service, quantity, selected bundling or description-code concerns and arithmetic checks. Add a matching EOB for a claim-wide allowed-amount comparison. Do not use for medical decisions, legal conclusions, comprehensive coding audits, coverage determinations, payment advice or fraud accusations.\n\n## Interfaces\n\n- ${link('Checker', '/')}: the user reviews imported text and starts a check.\n- ${link('Developer documentation', '/developers/')}: API limits, errors, privacy and tool contracts.\n- ${link('OpenAPI 3.1', '/openapi.json')}: current configuration and analysis schemas.\n- ${link('MCP server manifest', '/server.json')}: public Streamable HTTP endpoint ${PUBLIC_MCP_URL}.\n- ${link('API catalog', '/.well-known/api-catalog')}.\n\nPublic MCP has capabilities, list_guides, get_guide and analyze_example. It accepts only known guide paths or a fictional example ID (repeat-visit, lab-panel, odd-quantity), never personal bill text or files. It cannot retrieve a user’s report. No authentication or payment is required.\n\nBrowser WebMCP, where supported through document.modelContext, has get_checker_capabilities({}), request_bill_review({}) and get_review_summary({"request_id":"..."}). request_bill_review accepts no data or consent arguments. It immediately returns {"status":"awaiting_approval","request_id":"..."} and asks the person on the page for approval; that response has no report. Preserve import review and optional AI choices; never click approval on the person’s behalf. After the person approves, get_review_summary with that ID returns awaiting_approval, checking, or complete with one limited summary. Allow time between status checks. A completed read consumes the sharing permission; do not expect repeated report reads. Only one pending request or unread summary exists, and it expires after five minutes. Edits, imports, changes to the AI preference, reset, cancellation and leaving the page invalidate it. Unknown, expired, cancelled, consumed or stale IDs return unavailable without bill data. Returned summaries omit raw text and service details but can still be sensitive. No tool enables optional AI or confirms OCR review.\n\n## API versions and quotas\n\nUse GET /api/v1/config/ and POST /api/v1/analyze/ for new JSON API integrations. The original unversioned paths remain compatible aliases with shared rate counters. Responses identify major version 1 with X-BillCheck-API-Version: 1. Configuration reads allow 120 requests per client IP per minute; analysis allows 30 per ten minutes, per server instance. Read RateLimit and RateLimit-Policy and honor Retry-After on 429 responses. Compatible fields may be added within v1; breaking changes use a new major version path. Planned route retirements will be announced on the developer page and in Deprecation and Sunset headers with at least 90 days of notice. No retirement date is currently scheduled.\n\n## Interpret results accurately\n\nA likely label needs question confidence of at least 0.75; it is not a measured probability of an error. If estimate_ready is false, say the estimate is unavailable. Unknown impact is null, not zero. Do not sum individual dollar impacts; overlap is removed in code. Charges above an allowance can be contractual adjustments. Zero does not mean a clean bill. Retain limitations alongside the estimate.\n\n## Privacy\n\nUse fictional examples for integration tests. Do not include bill text in URLs, logs, analytics or public links. Public page Markdown contains only authored guidance. Optional AI processing is separate from browser-assistant sharing. The app stores no bill history; hosting and AI/assistant providers have their own terms.\n\n## Public reading\n\n${CONTENT_PAGES.map(page => `- ${link(page.heading, page.path)}: ${page.description}`).join('\n')}\n- ${link('Full public content', '/llms-full.txt')}.\n\nRequest Accept: text/markdown on these page URLs for Markdown. Unknown pages return 404.\n\n## Pricing\n\nThe checker, guides, JSON API and public MCP are currently free. No account, subscription or per-check fee.\n\n${DISCLAIMER}\n`;
}

export const MCP_MANIFEST = {
  $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
  name: 'app.vercel.medical-bill-checker-five/medical-bill-checker',
  title: SITE_NAME,
  description: 'Medical bill guides and fictional examples. No personal bill input or stored reports.',
  version: '1.0.0',
  websiteUrl: `${SITE_URL}/`,
  remotes: [{ type: 'streamable-http', url: PUBLIC_MCP_URL }],
};

// The compatibility card has no stable published schema; do not advertise a dead schema URL.
const { $schema: _registrySchema, ...serverCardFields } = MCP_MANIFEST;
export const MCP_SERVER_CARD = {
  ...serverCardFields,
  remotes: [{ type: 'streamable-http', url: PUBLIC_MCP_URL, supportedProtocolVersions: ['2026-07-28', '2025-11-25', '2025-06-18'] }],
};

export const AI_CATALOG = {
  specVersion: '1.0',
  entries: [{ identifier: 'urn:air:medical-bill-checker-five.vercel.app:mcp:medical-bill-checker', type: 'application/mcp-server-card+json', url: `${SITE_URL}/.well-known/mcp` }],
};

export const API_CATALOG = {
  linkset: [{
    anchor: `${SITE_URL}/api/v1/`,
    'service-desc': [{ href: `${SITE_URL}/openapi.json`, type: 'application/vnd.oai.openapi+json' }],
    'service-doc': [{ href: `${SITE_URL}/developers/`, type: 'text/html' }],
  }],
};

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const money = { type: 'number', description: 'Amount in U.S. dollars. Computed by code using integer cents.' };
const nullableMoney = { ...money, type: ['number', 'null'] };
const versionHeaders = { 'X-BillCheck-API-Version': { description: 'API major version.', schema: { type: 'string', const: '1' } } };
const quotaHeaders = {
  ...versionHeaders,
  RateLimit: { description: 'Current rate quota using structured fields. Per client IP and server instance.', schema: { type: 'string' } },
  'RateLimit-Policy': { description: 'Rate policy using structured fields. Configuration: 120 per 60 seconds; analysis: 30 per 600 seconds. Aliases share counters.', schema: { type: 'string' } },
};
const errorResponse = (description: string) => ({ description, headers: versionHeaders, content: { 'application/json': { schema: ref('Error') } } });
const rateLimitResponse = {
  ...errorResponse('Rate limit exceeded. Wait for Retry-After before trying again.'),
  headers: { ...quotaHeaders, 'Retry-After': { description: 'Seconds to wait before retrying.', schema: { type: 'integer', minimum: 0 } } },
};
const reportFields = {
  state: ref('BillState'), findings: { type: 'array', items: ref('Finding') }, estimated_overcharge_usd: money,
  estimate_ready: { type: 'boolean', description: 'If false, the amount must not be presented as a usable estimate.' },
  estimate: { type: 'object', required: ['duplicate_usd', 'unbundled_usd', 'above_allowed_usd', 'overlap_removed_usd', 'explanation'], properties: { duplicate_usd: money, unbundled_usd: money, above_allowed_usd: money, overlap_removed_usd: money, explanation: { type: 'string' } } },
  warnings: { type: 'array', items: { type: 'string' } }, provider: { type: 'string', enum: ['local', 'openai', 'typesafe'] },
  extraction_method: { type: 'string', enum: ['local', 'openai'] }, total_source: { type: 'string', enum: ['stated', 'calculated'] },
  checks_run: { type: 'array', items: { type: 'string' } }, answers: { type: 'object', additionalProperties: ref('Answer') },
};

export const OPENAPI_DOCUMENT = {
  openapi: '3.1.0',
  info: {
    title: 'Medical Bill Checker API', version: '1.0.0',
    description: 'Free educational bill review. No API key is required. Use the v1 paths for new integrations; original /api/config/ and /api/analyze/ remain compatible aliases. Compatible fields may be added within v1; breaking changes use a new major path. Planned retirements will be announced on the developer page and through Deprecation and Sunset headers at least 90 days ahead. No retirement date is currently scheduled. Analysis receives medical-bill text: obtain informed user permission, omit unnecessary identifiers, and never log or publicly cache payloads. Prefer the visible checker for personal bills. Estimates are amounts to investigate, not balances or guaranteed savings. Public MCP guides and fictional examples are documented separately.',
  },
  servers: [{ url: SITE_URL }],
  externalDocs: { description: 'Developer, MCP and browser WebMCP documentation', url: `${SITE_URL}/developers/` },
  security: [],
  paths: {
    '/api/v1/config/': { get: {
      operationId: 'getCheckerConfiguration', summary: 'Read current processing availability and text limits',
      description: '120 requests per client IP per minute, per server instance. Shares its rate counter with the unversioned /api/config/ alias. Read RateLimit and RateLimit-Policy; honor Retry-After on a 429 response.',
      responses: { '200': { description: 'Current configuration; no-store response.', headers: quotaHeaders, content: { 'application/json': { schema: ref('AppConfig') } } }, '429': rateLimitResponse },
    } },
    '/api/v1/analyze/': { post: {
      operationId: 'analyzeReviewedMedicalBill', summary: 'Review user-approved itemized bill text',
      description: 'Processes in request memory and returns a full structured report. This response may contain health information. A consent boolean is a caller assertion, not evidence of human review. Optional AI must be explicitly requested by the person after provider disclosure. Default basic checks still process text on this server. Body limit 128 KB; 30 requests per client per ten minutes; up to three concurrent analyses per server instance. Origin headers, when supplied, must be accepted by the service. No general cross-origin browser API.',
      requestBody: { required: true, content: { 'application/json': { schema: ref('AnalyzeRequest'), example: { bill_text: 'SYNTHETIC EXAMPLE\n2026-08-14 | 99213 | Office visit | 1 | $180.00\nTotal charges: $180.00', use_ai: false, consent: false } } } },
      responses: {
        '200': { description: 'Full report. Cache-Control: no-store, private. Retain warnings and estimate_ready when displaying results.', headers: quotaHeaders, content: { 'application/json': { schema: ref('AnalysisReport') } } },
        '400': errorResponse('Invalid request, JSON or missing AI consent.'), '403': errorResponse('Origin not accepted.'), '413': errorResponse('Request body exceeds 128 KB.'), '415': errorResponse('Content-Type must be application/json.'), '422': errorResponse('Bill text cannot be analyzed.'), '429': rateLimitResponse, '502': errorResponse('Analysis failed.'), '503': errorResponse('AI unavailable or server busy.'),
      },
    } },
  },
  components: { schemas: {
    Error: { type: 'object', required: ['error'], properties: { error: { type: 'string' } } },
    AppConfig: { type: 'object', required: ['provider', 'ai_available', 'extraction_provider', 'max_text_length', 'max_line_items'], properties: { provider: { type: 'string', enum: ['local', 'openai', 'typesafe'] }, ai_available: { type: 'boolean' }, extraction_provider: { type: 'string', enum: ['local', 'openai'] }, max_text_length: { type: 'integer' }, max_line_items: { type: 'integer' } } },
    AnalyzeRequest: { type: 'object', additionalProperties: false, required: ['bill_text'], properties: { bill_text: { type: 'string', minLength: 5, maxLength: 20000 }, eob_text: { type: 'string', maxLength: 20000 }, use_ai: { type: 'boolean', default: false }, consent: { type: 'boolean', default: false, description: 'Required true with use_ai. Set only after the person has explicitly agreed to the disclosed AI provider processing.' } } },
    LineItem: { type: 'object', required: ['code', 'description', 'units', 'amount_usd', 'date_of_service'], properties: { code: { type: ['string', 'null'] }, description: { type: 'string' }, units: { type: 'number' }, amount_usd: money, date_of_service: { type: ['string', 'null'], format: 'date' } } },
    BillState: { type: 'object', required: ['bill', 'eob', 'reference'], properties: { bill: { type: 'object', required: ['line_items', 'total_usd'], properties: { line_items: { type: 'array', maxItems: 40, items: ref('LineItem') }, total_usd: money } }, eob: { oneOf: [{ type: 'null' }, { type: 'object', required: ['allowed_amount_usd', 'patient_responsibility_usd'], properties: { allowed_amount_usd: nullableMoney, patient_responsibility_usd: nullableMoney } }] }, reference: { type: 'object', properties: { bundled_codes: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } } } } } },
    Answer: { type: 'object', required: ['value', 'confidence'], properties: { value: { type: ['boolean', 'number'] }, confidence: { type: 'number', minimum: 0, maximum: 1 } } },
    Finding: { type: 'object', required: ['id', 'kind', 'title', 'explanation', 'line_indices', 'confidence', 'label', 'severity', 'dollar_impact_usd', 'included_in_estimate_usd', 'question'], properties: { id: { type: 'string' }, kind: { type: 'string', enum: ['duplicate_line_item', 'unbundling_detected', 'quantity_looks_wrong', 'description_code_mismatch', 'exceeds_allowed_amount', 'math_error'] }, title: { type: 'string' }, explanation: { type: 'string' }, line_indices: { type: 'array', description: 'Zero-based indices in state.bill.line_items.', items: { type: 'integer', minimum: 0 } }, confidence: { type: 'number', minimum: 0, maximum: 1 }, label: { type: 'string', enum: ['likely', 'possible'] }, severity: { type: 'integer', enum: [0, 1, 2] }, dollar_impact_usd: nullableMoney, included_in_estimate_usd: money, question: { type: 'string' } } },
    AnalysisReport: { type: 'object', required: Object.keys(reportFields), properties: reportFields },
  } },
};
