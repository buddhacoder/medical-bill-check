import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { PUBLIC_MCP_PROTOCOL_VERSION } from '../server/public-agent.js';
import { PUBLIC_GUIDES, PUBLIC_PAGE_PATHS } from '../src/agent-content.js';
import { SITE_URL } from '../src/site-config.js';
import { prefersMarkdown } from '../shared/public-http.js';
import proxy from '../middleware.js';

const accept = 'application/json, text/event-stream';
function rpcResponse(res: { body: unknown; text: string }) {
  if (res.text.startsWith('event:') || res.text.startsWith('data:')) {
    const data = res.text.split('\n').find(line => line.startsWith('data: '));
    if (!data) throw new Error('No MCP response data');
    return JSON.parse(data.slice(6));
  }
  return res.body as Record<string, any>;
}
const legacy = (method: string, params?: unknown) => ({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) });
const modern = (method: string, params: Record<string, unknown> = {}) => ({ ...legacy(method), params: { ...params, _meta: {
  'io.modelcontextprotocol/protocolVersion': PUBLIC_MCP_PROTOCOL_VERSION,
  'io.modelcontextprotocol/clientCapabilities': {},
  'io.modelcontextprotocol/clientInfo': { name: 'synthetic-test', version: '1.0.0' },
} } });
afterEach(() => vi.unstubAllEnvs());

describe('public MCP, no private input surface', () => {
  it.each(['2025-11-25', '2025-06-18'])('honors the published legacy protocol version %s', async protocolVersion => {
    const res = await request(createApp({ serveClient: false })).post('/mcp/').set('Accept', accept).send(legacy('initialize', {
      protocolVersion, capabilities: {}, clientInfo: { name: 'synthetic-test', version: '1' },
    }));
    expect(res.status).toBe(200); expect(rpcResponse(res).result.protocolVersion).toBe(protocolVersion);
  });
  it('serves an app-owned public server card at the slash-canonical path', async () => {
    const res = await request(createApp({ serveClient: false })).get('/mcp/server-card/');
    expect(res.status).toBe(200); expect(res.type).toBe('application/mcp-server-card+json');
    expect(JSON.stringify(res.body)).toContain(`${SITE_URL}/mcp/`);
  });
  it('initializes a real SDK server without a persistent session and lists strict read-only tools', async () => {
    const app = createApp({ serveClient: false });
    const init = await request(app).post('/mcp/').set('Accept', accept).send(legacy('initialize', {
      protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'synthetic-test', version: '1.0.0' },
    }));
    expect(init.status).toBe(200);
    expect(rpcResponse(init).result.serverInfo.name).toBe('medical-bill-checker');
    expect(init.headers['mcp-session-id']).toBeUndefined();
    expect(init.headers['set-cookie']).toBeUndefined();
    expect(init.headers['cache-control']).toContain('no-store');
    const listed = await request(app).post('/mcp/').set('Accept', accept).send(legacy('tools/list'));
    const tools = rpcResponse(listed).result.tools;
    expect(tools.map((tool: { name: string }) => tool.name)).toEqual(['capabilities', 'list_guides', 'get_guide', 'analyze_example']);
    for (const tool of tools) {
      expect(tool.inputSchema.additionalProperties).toBe(false);
      expect(tool.annotations.readOnlyHint).toBe(true);
      expect(tool.annotations.openWorldHint).toBe(false);
    }
  });

  it('serves modern per-request discovery and calls without a legacy handshake', async () => {
    const app = createApp({ serveClient: false });
    const discovered = await request(app).post('/mcp/').set('Accept', accept).set('MCP-Protocol-Version', PUBLIC_MCP_PROTOCOL_VERSION).set('Mcp-Method', 'server/discover').send(modern('server/discover'));
    expect(discovered.status).toBe(200);
    expect(rpcResponse(discovered).error).toBeUndefined();
    const invoked = await request(app).post('/mcp/').set('Accept', accept).set('MCP-Protocol-Version', PUBLIC_MCP_PROTOCOL_VERSION).set('Mcp-Method', 'tools/call').set('Mcp-Name', 'capabilities').send(modern('tools/call', { name: 'capabilities', arguments: {} }));
    expect(invoked.status).toBe(200);
    expect(rpcResponse(invoked).result.structuredContent.accepts_personal_bills).toBe(false);
  });

  it('reads only known public guides, also available as MCP resources', async () => {
    const app = createApp({ serveClient: false });
    const invoke = (method: string, params?: unknown) => request(app).post('/mcp/').set('Accept', accept).send(legacy(method, params));
    const list = rpcResponse(await invoke('tools/call', { name: 'list_guides', arguments: {} }));
    expect(list.result.structuredContent.guides).toHaveLength(PUBLIC_GUIDES.length);
    const guide = rpcResponse(await invoke('tools/call', { name: 'get_guide', arguments: { path: PUBLIC_GUIDES[0]!.path } }));
    expect(guide.result.structuredContent.markdown).toContain('# ');
    const resource = rpcResponse(await invoke('resources/read', { uri: `${SITE_URL}${PUBLIC_GUIDES[0]!.path}` }));
    expect(resource.result.contents[0].text).toBe(guide.result.structuredContent.markdown);
    for (const pathname of ['https://untrusted.invalid/private', '/../../.env', '/api/analyze/']) {
      const denied = rpcResponse(await invoke('tools/call', { name: 'get_guide', arguments: { path: pathname } }));
      expect(denied.result?.isError || denied.error).toBeTruthy();
    }
  });

  it('runs all three synthetic examples locally even when model credentials exist', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'synthetic-not-a-secret'); vi.stubEnv('TYPESAFE_API_KEY', 'synthetic-not-a-secret');
    const outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No network calls allowed'));
    try {
      const app = createApp({ serveClient: false });
      for (const [example_id, estimate] of [['repeat-visit', 185], ['lab-panel', 35], ['odd-quantity', 0]] as const) {
        const res = await request(app).post('/mcp/').set('Accept', accept).send(legacy('tools/call', { name: 'analyze_example', arguments: { example_id } }));
        const output = rpcResponse(res).result.structuredContent;
        expect(output.synthetic).toBe(true);
        expect(output.report.provider).toBe('local');
        expect(output.report.estimated_overcharge_usd).toBe(estimate);
      }
      expect(outbound).not.toHaveBeenCalled();
    } finally { outbound.mockRestore(); }
  });

  it('rejects injected private fields, unknown tools, malformed methods and unsupported transport requests', async () => {
    const analyze = vi.fn(); const app = createApp({ serveClient: false, analyze });
    const cases = [
      legacy('tools/call', { name: 'analyze_example', arguments: { example_id: 'repeat-visit', bill_text: 'PRIVATE SENTINEL', use_ai: true } }),
      legacy('tools/call', { name: 'analyze_example', arguments: { example_id: 'patient-report' } }),
      legacy('tools/call', { name: 'analyze_bill', arguments: { bill_text: 'PRIVATE SENTINEL' } }),
      legacy('not/a/method'),
      { jsonrpc: '2.0', id: 1, method: 42 },
    ];
    for (const body of cases) {
      const res = await request(app).post('/mcp/').set('Accept', accept).send(body);
      const decoded = rpcResponse(res);
      expect(decoded.error || decoded.result?.isError).toBeTruthy();
      expect(res.text).not.toContain('PRIVATE SENTINEL');
    }
    expect(analyze).not.toHaveBeenCalled();
    expect((await request(app).get('/mcp/')).status).toBe(405);
    expect((await request(app).delete('/mcp/')).status).toBe(405);
    expect((await request(app).post('/mcp/').type('text').send('not json')).status).toBe(415);
    const broken = await request(app).post('/mcp/').set('Accept', accept).type('json').send('{broken PRIVATE SENTINEL');
    expect(broken.status).toBe(400); expect(broken.body.error.code).toBe(-32700); expect(broken.text).not.toContain('PRIVATE');
    const oversized = await request(app).post('/mcp/').set('Accept', accept).send({ raw: 'x'.repeat(17_000) });
    expect(oversized.status).toBe(413); expect(oversized.body.error.code).toBe(-32600);
  });

  it('rejects foreign Origin and rebinding Host while allowing configured deployment hosts', async () => {
    const app = createApp({ serveClient: false });
    expect((await request(app).post('/mcp/').set('Origin', 'https://untrusted.invalid').set('Accept', accept).send(legacy('tools/list'))).status).toBe(403);
    expect((await request(app).post('/mcp/').set('Host', 'rebind.invalid').set('Accept', accept).send(legacy('tools/list'))).status).toBe(403);
    vi.stubEnv('VERCEL_URL', 'example-deployment.vercel.app');
    expect((await request(app).post('/mcp/').set('Host', 'example-deployment.vercel.app').set('Accept', accept).send(legacy('tools/list'))).status).toBe(200);
  });
});

describe('public Markdown content negotiation', () => {
  it.each([
    [undefined, false], ['*/*', false], ['text/*', false], ['text/markdown', true], ['Text/Markdown;Q=1', true],
    ['text/html, text/markdown', false], ['text/markdown, text/html', true],
    ['text/markdown;q=0, text/html', false], ['text/markdown;q=0.4, text/html;q=0.9', false],
    ['text/markdown;q=0.9, text/html;q=0.4', true], ['text/markdown;q=oops', false],
    ['text/markdown;q=1.2', false], ['text/markdown;q=0.3,*/*;q=0.8', false],
  ])('handles Accept %s without changing ordinary navigation', (header, expected) => expect(prefersMarkdown(header)).toBe(expected));

  it('serves all authored pages and useful unknown-page 404s as Markdown, with cache separation', async () => {
    const app = createApp({ serveClient: false });
    for (const pathname of PUBLIC_PAGE_PATHS) {
      const res = await request(app).get(pathname).set('Accept', 'text/markdown');
      expect(res.status).toBe(200); expect(res.type).toBe('text/markdown'); expect(res.text).toMatch(/^# /);
      expect(res.headers.vary).toContain('Accept'); expect(res.headers['cache-control']).toContain('no-store');
    }
    for (const pathname of ['/missing/', '/missing.html']) {
      const res = await request(app).get(pathname).set('Accept', 'text/markdown');
      expect(res.status).toBe(404); expect(res.type).toBe('text/markdown'); expect(res.text).toContain('/guides/');
      expect(res.headers['x-robots-tag']).toContain('noindex');
    }
    expect((await request(app).get('/api/config/').set('Accept', 'text/markdown')).type).toBe('application/json');
  });

  it('preserves actual HTML for q=0 and browser Accept headers', async () => {
    const clientDirectory = mkdtempSync(path.join(tmpdir(), 'billcheck-negotiation-'));
    const html = '<!doctype html><title>Real page fixture</title>';
    writeFileSync(path.join(clientDirectory, 'index.html'), html);
    try {
      const app = createApp({ clientDirectory });
      for (const header of ['text/html', '*/*', 'text/markdown;q=0,text/html', 'text/markdown;q=0.2,text/html;q=1']) {
        const res = await request(app).get('/').set('Accept', header);
        expect(res.status).toBe(200); expect(res.text).toBe(html); expect(res.type).toBe('text/html'); expect(res.headers.vary).toContain('Accept');
      }
    } finally { rmSync(clientDirectory, { recursive: true }); }
  });

  it('uses the same negotiation before Vercel static cache and leaves API/assets untouched', async () => {
    for (const pathname of ['/', '/guides/', '/missing/', '/missing.html']) {
      const res = proxy(new Request(`${SITE_URL}${pathname}`, { headers: { Accept: 'text/markdown' } }));
      expect(res.status).toBe(pathname.includes('missing') ? 404 : 200);
      expect(res.headers.get('content-type')).toContain('text/markdown'); expect(res.headers.get('cache-control')).toBe('no-store');
    }
    for (const pathname of ['/api/config/', '/mcp/', '/assets/index.js', '/fonts/font.woff2', '/.well-known/api-catalog', '/server.json']) {
      const res = proxy(new Request(`${SITE_URL}${pathname}`, { headers: { Accept: 'text/markdown' } }));
      expect(res.headers.get('x-middleware-next')).toBe('1');
    }
    const html = proxy(new Request(SITE_URL, { headers: { Accept: 'text/markdown;q=0,text/html' } }));
    expect(html.headers.get('x-middleware-next')).toBe('1'); expect(html.headers.get('vary')).toBe('Accept');
    const head = proxy(new Request(SITE_URL, { method: 'HEAD', headers: { Accept: 'text/markdown' } }));
    expect(await head.text()).toBe(''); expect(head.headers.get('content-type')).toContain('text/markdown');
  });
});
