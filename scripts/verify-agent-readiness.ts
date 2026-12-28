import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { CONTENT_PAGES } from '../src/content';
import { SITE_URL } from '../src/site-config';
import { EXAMPLES } from '../shared/examples';

const base = new URL(process.argv[2] || SITE_URL).origin;
const checks: Record<string, unknown>[] = [];
const paths = ['/', '/guides/', ...CONTENT_PAGES.map(page => page.path)];

async function representation(path: string, accept: string, format: 'markdown' | 'html', status = 200) {
  const response = await fetch(`${base}${path}`, { headers: { Accept: accept }, signal: AbortSignal.timeout(30_000) });
  const body = await response.text();
  assert.equal(response.status, status, `${path} ${accept}`);
  assert.match(response.headers.get('content-type') || '', new RegExp(`text/${format}`), `${path} ${accept}`);
  assert.match(response.headers.get('vary') || '', /\bAccept\b/i, `${path} Vary`);
  assert.equal(response.headers.get('set-cookie'), null);
  assert.ok(body.length > 100, `${path} empty representation`);
  if (format === 'markdown') {
    assert.match(body, /^# /);
    assert.ok(!body.includes('<!doctype html>'));
    assert.match(response.headers.get('cache-control') || '', /no-store/);
  } else assert.match(body, /<h1\b/);
  checks.push({ path, accept, status, content_type: response.headers.get('content-type'), vary: response.headers.get('vary') });
  return body;
}

for (const path of paths) {
  await representation(path, 'text/markdown', 'markdown');
  await representation(path, 'text/html', 'html');
}
await representation('/__billcheck-readiness-missing/', 'text/markdown', 'markdown', 404);
await representation('/__billcheck-readiness-missing/', 'text/html', 'html', 404);
for (const accept of ['text/markdown;q=0, text/html', 'text/markdown;q=0.2, text/html;q=0.8', '*/*']) {
  await representation('/', accept, 'html');
}
await representation('/', 'text/markdown;q=1, text/html;q=0.5', 'markdown');

for (const path of ['/llms.txt', '/openapi.json', '/.well-known/mcp', '/server.json']) {
  const response = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(30_000) });
  assert.equal(response.status, 200, path);
  const body = await response.text();
  assert.ok(body.length > 100, path);
  assert.ok(!/<!doctype html>/i.test(body), path);
  if (path.endsWith('.json') || path === '/.well-known/mcp') JSON.parse(body);
  checks.push({ path, status: response.status, content_type: response.headers.get('content-type') });
}
const spec = await (await fetch(`${base}/openapi.json`)).json();
assert.match(spec.openapi, /^3\./);
assert.equal(spec.info.title, 'Medical Bill Checker API');
assert.ok(spec.paths['/api/v1/config/']);
assert.ok(spec.paths['/api/v1/analyze/']);
for (const path of ['/api/config/', '/api/v1/config/']) {
  const response = await fetch(`${base}${path}`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-billcheck-api-version'), '1');
  assert.ok(response.headers.get('ratelimit'));
  assert.ok(response.headers.get('ratelimit-policy'));
  assert.match(response.headers.get('cache-control') || '', /no-store/);
  checks.push({ path, version: response.headers.get('x-billcheck-api-version'), rate_limit: response.headers.get('ratelimit'), rate_policy: response.headers.get('ratelimit-policy') });
}
const example = EXAMPLES[0]!;
const versioned = await fetch(`${base}/api/v1/analyze/`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ bill_text: example.bill_text, eob_text: example.eob_text, use_ai: false, consent: false }) });
assert.equal(versioned.status, 200);
assert.equal(versioned.headers.get('x-billcheck-api-version'), '1');
assert.ok(versioned.headers.get('ratelimit'));
assert.match(versioned.headers.get('cache-control') || '', /no-store/);
assert.equal((await versioned.json()).estimated_overcharge_usd, 185);
checks.push({ path: '/api/v1/analyze/', version: '1', synthetic_estimate: 185 });

let nextId = 1;
async function rpc(method: string, params: Record<string, unknown> = {}, version?: string) {
  const id = nextId++;
  const response = await fetch(`${base}/mcp/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(version ? { 'MCP-Protocol-Version': version } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    signal: AbortSignal.timeout(30_000),
  });
  assert.equal(response.status, 200, `${method} HTTP`);
  assert.match(response.headers.get('cache-control') || '', /no-store/);
  assert.equal(response.headers.get('set-cookie'), null);
  assert.equal(response.headers.get('mcp-session-id'), null);
  const contentType = response.headers.get('content-type') || '';
  const text = await response.text();
  const messages = contentType.includes('text/event-stream')
    ? text.split('\n').filter(line => line.startsWith('data:')).map(line => JSON.parse(line.slice(5).trim()))
    : [JSON.parse(text)];
  const result = messages.find(item => item.id === id);
  assert.ok(result, `${method} response id`);
  return result;
}

const initialized = await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'billcheck-release-verification', version: '1.0.0' } });
assert.ok(initialized.result?.serverInfo?.name, 'MCP initialize');
const version = initialized.result.protocolVersion;
checks.push({ path: '/mcp/', method: 'initialize', protocol_version: version, server: initialized.result.serverInfo });
const listed = await rpc('tools/list', {}, version);
assert.deepEqual(listed.result.tools.map((tool: { name: string }) => tool.name).sort(), ['analyze_example', 'capabilities', 'get_guide', 'list_guides']);
checks.push({ path: '/mcp/', method: 'tools/list', tools: listed.result.tools.map((tool: { name: string }) => tool.name) });

for (const [name, args] of [
  ['capabilities', {}],
  ['list_guides', {}],
  ['get_guide', { path: CONTENT_PAGES.find(page => page.kind === 'guide')!.path }],
  ['analyze_example', { example_id: 'repeat-visit' }],
] as const) {
  const called = await rpc('tools/call', { name, arguments: args }, version);
  assert.ok(called.result && !called.error && !called.result.isError, `${name} call`);
  assert.ok(called.result.content?.length > 0, `${name} content`);
  if (name === 'analyze_example') {
    assert.equal(called.result.structuredContent.synthetic, true);
    assert.equal(called.result.structuredContent.report.provider, 'local');
    assert.equal(called.result.structuredContent.report.estimated_overcharge_usd, 185);
  }
  checks.push({ path: '/mcp/', method: 'tools/call', tool: name, passed: true });
}
const sentinel = 'SYNTHETIC_PRIVATE_INPUT_MUST_NOT_BE_ACCEPTED';
const rejected = await rpc('tools/call', { name: 'analyze_example', arguments: { example_id: 'repeat-visit', bill_text: sentinel } }, version);
assert.ok(rejected.error || rejected.result?.isError, 'Public MCP rejects extra private bill text');
assert.ok(!JSON.stringify(rejected).includes(sentinel), 'No private-input echo');
checks.push({ path: '/mcp/', private_input_rejected: true, private_input_echoed: false });

const modern = await fetch(`${base}/mcp/`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/call', 'Mcp-Name': 'capabilities' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 100, method: 'tools/call', params: { name: 'capabilities', arguments: {}, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {}, 'io.modelcontextprotocol/clientInfo': { name: 'billcheck-release-verification', version: '1.0.0' } } } }),
  signal: AbortSignal.timeout(30_000),
});
assert.equal(modern.status, 200, 'Modern MCP call');
assert.match(modern.headers.get('cache-control') || '', /no-store/);
const modernBody = await modern.json();
assert.equal(modernBody.result.structuredContent.accepts_personal_bills, false);
checks.push({ path: '/mcp/', protocol_version: '2026-07-28', tool: 'capabilities', passed: true });

const result = { checked_at: new Date().toISOString(), base, passed: true, checks };
if (process.argv[3]) await writeFile(process.argv[3], `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result, null, 2));
