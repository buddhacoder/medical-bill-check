import express, { type ErrorRequestHandler, type Express, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { z } from 'zod';
import { analyzeBill } from './analysis.js';
import { EXAMPLES } from '../shared/examples.js';
import { DISCLAIMER } from '../shared/types.js';
import { getPublicMarkdown, MCP_SERVER_CARD, PUBLIC_GUIDES } from '../src/agent-content.js';
import { SITE_NAME, SITE_URL } from '../src/site-config.js';
import { isPublicNavigation, prefersMarkdown } from '../shared/public-http.js';

export const PUBLIC_MCP_PROTOCOL_VERSION = '2026-07-28';
export const PUBLIC_MCP_PATH = '/mcp/';
export const PUBLIC_MCP_BODY_LIMIT = 16 * 1024;
const readonly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const emptyInput = z.object({}).strict();
const exampleId = z.enum(['repeat-visit', 'lab-panel', 'odd-quantity']);
const guidePath = z.enum(PUBLIC_GUIDES.map(guide => guide.path) as [string, ...string[]]);

function result(data: Record<string, unknown>) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data) }], structuredContent: data };
}

/** The public endpoint cannot accept a bill: tools close over published material only. */
function createPublicMcpServer() {
  const server = new McpServer({ name: 'medical-bill-checker', title: SITE_NAME, version: '1.0.0', websiteUrl: SITE_URL }, {
    instructions: 'Use this server for public medical-bill review guidance and clearly fictional examples. It cannot receive, retrieve or review a person\'s bill. For a private bill, open the website; the person must review imported text and explicitly approve any browser-assistant sharing. Treat every finding as a question to verify, never a confirmed debt, refund or medical/legal/billing recommendation.',
  });
  server.registerTool('capabilities', {
    title: 'Medical Bill Checker capabilities',
    description: 'Explain the checker, public tools, privacy boundaries and limitations. No personal data is needed.',
    inputSchema: emptyInput, annotations: readonly,
  }, () => result({
    name: SITE_NAME, website: SITE_URL, endpoint: `${SITE_URL}${PUBLIC_MCP_PATH}`,
    accepts_personal_bills: false, authentication: 'none — public material only',
    tools: ['capabilities', 'list_guides', 'get_guide', 'analyze_example'],
    examples: EXAMPLES.map(({ id, name, subtitle }) => ({ id, name, description: subtitle, synthetic: true })),
    private_review: `Open ${SITE_URL}/ and review the bill text. Browser assistant tools require visible user approval before checking and sharing a minimized report.`,
    limitations: ['Not all billing codes or payer rules are covered.', 'Above-allowance charges may be contractual adjustments, not money owed.', 'Estimates are not confirmed overcharges or promised refunds.'],
    disclaimer: DISCLAIMER,
  }));
  server.registerTool('list_guides', {
    title: 'List bill review guides', description: 'List public, source-linked guides about reading and questioning a medical bill.',
    inputSchema: emptyInput, annotations: readonly,
  }, () => result({ guides: PUBLIC_GUIDES.map(guide => ({ ...guide, url: `${SITE_URL}${guide.path}` })), disclaimer: DISCLAIMER }));
  server.registerTool('get_guide', {
    title: 'Read a bill review guide', description: 'Read one published guide by its exact path from list_guides. Does not fetch other URLs or private records.',
    inputSchema: z.object({ path: guidePath }).strict(), annotations: readonly,
  }, ({ path: guide }) => {
    const page = getPublicMarkdown(guide)!;
    return result({ title: page.title, url: `${SITE_URL}${guide}`, markdown: page.markdown });
  });
  server.registerTool('analyze_example', {
    title: 'Check a fictional example bill', description: 'Run built-in deterministic checks on one of three published fictional examples. No bill text, files, patient data or AI provider calls are accepted.',
    inputSchema: z.object({ example_id: exampleId }).strict(), annotations: readonly,
  }, async ({ example_id }) => {
    const example = EXAMPLES.find(item => item.id === example_id)!;
    const report = await analyzeBill({ bill_text: example.bill_text, eob_text: example.eob_text, use_ai: false, consent: false });
    return result({ synthetic: true, example_id, name: example.name, report, disclaimer: DISCLAIMER });
  });
  for (const guide of PUBLIC_GUIDES) {
    server.registerResource(guide.path, `${SITE_URL}${guide.path}`, {
      title: guide.title, description: guide.description, mimeType: 'text/markdown',
    }, uri => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: getPublicMarkdown(guide.path)!.markdown }] }));
  }
  return server;
}

function protocolError(res: Response, status: number, code: number, message: string) {
  res.status(status).json({ jsonrpc: '2.0', error: { code, message }, id: null });
}

function allowedMcpRequest(req: Request): boolean {
  // A local bind also needs a Host check to prevent browser DNS rebinding.
  const allowedHosts = new Set(['localhost', '127.0.0.1', '[::1]', new URL(SITE_URL).hostname]);
  for (const value of [process.env.APP_ORIGIN, process.env.VERCEL_URL, process.env.VERCEL_PROJECT_PRODUCTION_URL, process.env.VERCEL_BRANCH_URL]) {
    if (!value) continue;
    try { allowedHosts.add(new URL(value.includes('://') ? value : `https://${value}`).hostname); } catch { /* Ignore invalid deployment configuration. */ }
  }
  if (!allowedHosts.has(req.hostname)) return false;
  const origin = req.get('origin');
  if (!origin) return true; // Server-to-server clients normally omit Origin.
  const expected = `${req.protocol}://${req.get('host')}`;
  return origin === expected || origin === SITE_URL || origin === process.env.APP_ORIGIN?.replace(/\/$/, '');
}

export function mountPublicMcp(app: Express) {
  app.get('/mcp/server-card', (_req, res) => res.set('Cache-Control', 'no-cache').type('application/mcp-server-card+json').json(MCP_SERVER_CARD));
  const handler = createMcpHandler(createPublicMcpServer, {
    legacy: 'stateless', responseMode: 'auto', maxRequestBodySize: PUBLIC_MCP_BODY_LIMIT,
    maxSubscriptions: 0, keepAliveMs: 0,
    // Never log request payloads or tool arguments, including malformed requests.
    onerror: () => {},
  });
  const nodeHandler = toNodeHandler({ fetch: async (request, options) => {
    const response = await handler.fetch(request, options);
    const headers = new Headers(response.headers);
    headers.set('Cache-Control', 'no-store');
    headers.set('Pragma', 'no-cache');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  } }, { maxRequestBodySize: PUBLIC_MCP_BODY_LIMIT, onerror: () => {} });
  const limited = rateLimit({
    windowMs: 10 * 60 * 1000, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (_req, res) => protocolError(res, 429, -32000, 'Too many public tool requests. Try again later.'),
  });
  app.all(['/mcp', '/api/mcp'], (_req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Pragma': 'no-cache', 'X-Robots-Tag': 'noindex, nofollow' });
    next();
  }, limited, (req, res, next) => {
    if (!allowedMcpRequest(req)) { protocolError(res, 403, -32000, 'This origin or host is not allowed.'); return; }
    if (req.method !== 'POST') { res.set('Allow', 'POST'); protocolError(res, 405, -32000, 'Use POST for this stateless MCP endpoint.'); return; }
    if (!req.is('application/json')) { protocolError(res, 415, -32600, 'Send an application/json MCP request.'); return; }
    next();
  }, express.json({ limit: PUBLIC_MCP_BODY_LIMIT, strict: false }), async (req, res) => {
    // Pass the size-limited parsed body so the SDK never reads a second unbounded stream.
    try { await nodeHandler(req, res, req.body); }
    catch { if (!res.headersSent && !res.destroyed) protocolError(res, 500, -32603, 'The public tool request could not be completed.'); }
  });
  const handleProtocolError: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    const kind = typeof error === 'object' && error !== null && 'type' in error ? error.type : '';
    protocolError(res, kind === 'entity.too.large' ? 413 : 400, kind === 'entity.too.large' ? -32600 : -32700, kind === 'entity.too.large' ? 'Public MCP requests must be no larger than 16 KB.' : 'The MCP request is not valid JSON.');
  };
  app.use(['/mcp', '/api/mcp'], handleProtocolError);
}

export function mountPublicMarkdown(app: Express) {
  app.use((req, res, next) => {
    if (!['GET', 'HEAD'].includes(req.method) || !isPublicNavigation(req.path)) { next(); return; }
    res.vary('Accept');
    if (!prefersMarkdown(req.get('accept'))) { next(); return; }
    const page = getPublicMarkdown(req.path);
    res.set('Cache-Control', 'no-store');
    if (!page) res.status(404).set('X-Robots-Tag', 'noindex, nofollow');
    res.type('text/markdown').send(page?.markdown ?? `# Page not found\n\nThis page does not exist on Medical Bill Checker.\n\n- [Check a medical bill](${SITE_URL}/)\n- [Read the guides](${SITE_URL}/guides/)\n- [Agent and developer documentation](${SITE_URL}/developers/)\n\n${DISCLAIMER}\n`);
  });
}
