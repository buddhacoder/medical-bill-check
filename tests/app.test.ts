import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp, getConfig } from '../server/app.js';
import { EXAMPLES } from '../shared/examples.js';
import type { AnalysisReport, AppConfig } from '../shared/types.js';

const localConfig: AppConfig = { provider: 'local', ai_available: false, extraction_provider: 'local', max_line_items: 40, max_text_length: 20000 };
afterEach(() => vi.unstubAllEnvs());

describe('in-memory API', () => {
  it('advertises basic mode without keys and never exposes credentials', async () => {
    vi.stubEnv('OPENAI_API_KEY', ''); vi.stubEnv('TYPESAFE_API_KEY', '');
    expect(getConfig()).toEqual(localConfig);
    const res = await request(createApp()).get('/api/config');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.body).toEqual(localConfig);
    expect(JSON.stringify(res.body)).not.toContain('API_KEY');
  });

  it('serves health independently of provider availability', async () => {
    const res = await request(createApp()).get('/api/health');
    expect(res.status).toBe(200); expect(res.body).toEqual({ status: 'ok' });
  });

  it('never calls an AI provider for basic checks even when credentials are configured', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'synthetic-key-not-real');
    vi.stubEnv('TYPESAFE_API_KEY', 'synthetic-key-not-real');
    const outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected external call'));
    try {
      const example = EXAMPLES[0]!;
      const res = await request(createApp()).post('/api/analyze').send({ bill_text: example.bill_text, eob_text: example.eob_text, use_ai: false });
      expect(res.status).toBe(200);
      expect(res.body.provider).toBe('local');
      expect(outbound).not.toHaveBeenCalled();
    } finally { outbound.mockRestore(); }
  });

  it.each(EXAMPLES)('checks synthetic $id through the real route', async (example) => {
    const res = await request(createApp()).post('/api/analyze').send({ bill_text: example.bill_text, eob_text: example.eob_text });
    expect(res.status).toBe(200);
    expect(res.body.provider).toBe('local');
    expect(res.body.state.bill.line_items.length).toBeGreaterThan(1);
    expect(res.body.findings.length).toBeGreaterThan(0);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.headers['etag']).toBeUndefined();
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('rejects malformed, empty, oversized and unknown request fields before analysis', async () => {
    const analyze = vi.fn(); const app = createApp({ analyze });
    for (const body of [{}, { bill_text: ' ' }, { bill_text: 'x'.repeat(20001) }, { bill_text: 'bill here', reference: { bundled_codes: {} } }]) {
      expect((await request(app).post('/api/analyze').send(body)).status).toBe(400);
    }
    expect((await request(app).post('/api/analyze').type('json').send('{broken')).status).toBe(400);
    expect((await request(app).post('/api/analyze').send({ bill_text: 'x'.repeat(140000) })).status).toBe(413);
    expect(analyze).not.toHaveBeenCalled();
  });

  it('rejects cross-origin posts and unsupported content types', async () => {
    const analyze = vi.fn(); const app = createApp({ analyze });
    expect((await request(app).post('/api/analyze').set('Origin', 'https://untrusted.invalid').send({ bill_text: 'some bill' })).status).toBe(403);
    expect((await request(app).post('/api/analyze').type('text').send('some bill')).status).toBe(415);
    expect(analyze).not.toHaveBeenCalled();
  });

  it.each(['medical-bill-checker.vercel.app', 'medical-bill-checker-preview.vercel.app'])('accepts same-origin HTTPS checks on Vercel at %s', async (host) => {
    vi.stubEnv('VERCEL', '1'); vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('TRUST_PROXY_HOPS', undefined); vi.stubEnv('APP_ORIGIN', undefined);
    const analyze = vi.fn().mockResolvedValue({ provider: 'local' });
    const app = createApp({ analyze, config: () => localConfig, serveClient: false });
    const res = await request(app).post('/api/analyze')
      .set('Host', host).set('Origin', `https://${host}`)
      .set('X-Forwarded-Proto', 'https').set('X-Forwarded-For', '198.51.100.23')
      .send({ bill_text: 'synthetic bill text' });
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(analyze).toHaveBeenCalledOnce();
  });

  it('keeps foreign origins blocked behind the Vercel proxy', async () => {
    vi.stubEnv('VERCEL', '1'); vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('TRUST_PROXY_HOPS', undefined); vi.stubEnv('APP_ORIGIN', undefined);
    const analyze = vi.fn();
    const res = await request(createApp({ analyze, serveClient: false })).post('/api/analyze')
      .set('Host', 'medical-bill-checker.vercel.app').set('Origin', 'https://untrusted.invalid')
      .set('X-Forwarded-Proto', 'https').set('X-Forwarded-For', '198.51.100.23')
      .send({ bill_text: 'synthetic bill text' });
    expect(res.status).toBe(403);
    expect(analyze).not.toHaveBeenCalled();
  });

  it('trusts only the nearest platform proxy and leaves local forwarding untrusted', async () => {
    vi.stubEnv('TRUST_PROXY_HOPS', undefined);
    for (const vercel of ['1', undefined]) {
      vi.stubEnv('VERCEL', vercel);
      const app = createApp({ serveClient: false });
      app.get('/request-context', (req, res) => res.json({ ip: req.ip, protocol: req.protocol }));
      const res = await request(app).get('/request-context')
        .set('X-Forwarded-Proto', 'https')
        .set('X-Forwarded-For', '203.0.113.99, 198.51.100.23');
      expect(res.status).toBe(200);
      expect(res.body.protocol).toBe(vercel ? 'https' : 'http');
      if (vercel) expect(res.body.ip).toBe('198.51.100.23');
      else expect(res.body.ip).not.toMatch(/203\.0\.113\.99|198\.51\.100\.23/);
    }
  });

  it('does not trust a forwarded HTTPS origin on a local server by default', async () => {
    vi.stubEnv('VERCEL', undefined); vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('TRUST_PROXY_HOPS', undefined); vi.stubEnv('APP_ORIGIN', undefined);
    const analyze = vi.fn();
    const res = await request(createApp({ analyze, serveClient: false })).post('/api/analyze')
      .set('Host', 'local.example').set('Origin', 'https://local.example')
      .set('X-Forwarded-Proto', 'https').send({ bill_text: 'synthetic bill text' });
    expect(res.status).toBe(403);
    expect(analyze).not.toHaveBeenCalled();
  });

  it('disables frontend serving for the API adapter and retains local static pages with real 404s', async () => {
    const clientDirectory = mkdtempSync(path.join(tmpdir(), 'billcheck-static-test-'));
    const html = '<!doctype html><title>Synthetic frontend fixture</title>';
    try {
      writeFileSync(path.join(clientDirectory, 'index.html'), html);
      const local = createApp({ clientDirectory });
      expect((await request(local).get('/')).text).toBe(html);
      const missing = await request(local).get('/unknown-page');
      expect(missing.status).toBe(404);
      expect(missing.headers['x-robots-tag']).toBe('noindex, nofollow');
      expect(missing.text).not.toBe(html);
      const apiOnly = createApp({ clientDirectory, serveClient: false });
      expect((await request(apiOnly).get('/')).status).toBe(404);
      expect((await request(apiOnly).get('/unknown-page')).status).toBe(404);
      expect((await request(apiOnly).get('/api/health')).body).toEqual({ status: 'ok' });
      const unknownApi = await request(apiOnly).get('/api/unknown');
      expect(unknownApi.status).toBe(404);
      expect(unknownApi.headers['cache-control']).toContain('no-store');
      expect(unknownApi.type).toBe('application/json');
    } finally {
      rmSync(clientDirectory, { recursive: true, force: true });
    }
  });

  it('requires explicit consent for AI and refuses unavailable AI', async () => {
    const analyze = vi.fn(); const app = createApp({ analyze, config: () => localConfig });
    expect((await request(app).post('/api/analyze').send({ bill_text: 'some bill', use_ai: true })).status).toBe(400);
    expect((await request(app).post('/api/analyze').send({ bill_text: 'some bill', use_ai: true, consent: true })).status).toBe(503);
    expect(analyze).not.toHaveBeenCalled();
  });

  it('redacts unexpected provider errors', async () => {
    const analyze = vi.fn().mockRejectedValue(new Error('SECRET upstream key + PRIVATE patient text'));
    const res = await request(createApp({ analyze })).post('/api/analyze').send({ bill_text: 'some bill' });
    expect(res.status).toBe(502);
    expect(JSON.stringify(res.body)).not.toMatch(/SECRET|PRIVATE|upstream key/);
  });

  it('releases the concurrency slot after failures', async () => {
    const analyze = vi.fn().mockRejectedValue(new Error('failure'));
    const app = createApp({ analyze, maxConcurrent: 1 });
    for (let i = 0; i < 2; i++) expect((await request(app).post('/api/analyze').send({ bill_text: 'some bill' })).status).toBe(502);
    expect(analyze).toHaveBeenCalledTimes(2);
  });

  it('bounds active analyses without storing input in a queue', async () => {
    let release: (report: AnalysisReport) => void = () => {};
    let started: () => void = () => {};
    const ready = new Promise<void>(resolve => { started = resolve; });
    const analyze = vi.fn(() => { started(); return new Promise<AnalysisReport>(resolve => { release = resolve; }); });
    const app = createApp({ analyze, maxConcurrent: 1 });
    const first = request(app).post('/api/analyze').send({ bill_text: 'some bill' }).then(res => res);
    await ready;
    const second = await request(app).post('/api/analyze').send({ bill_text: 'other bill' });
    expect(second.status).toBe(503);
    release({ provider: 'local' } as AnalysisReport);
    expect((await first).status).toBe(200);
    expect(analyze).toHaveBeenCalledTimes(1);
  });
});

describe('versioned API compatibility and shared quotas', () => {
  const configRoutes = ['/api/config/', '/api/v1/config/'];
  const analyzeRoutes = ['/api/analyze/', '/api/v1/analyze/'];
  const input = { bill_text: EXAMPLES[0]!.bill_text, eob_text: EXAMPLES[0]!.eob_text, use_ai: false };

  it('returns the same configuration and deterministic report through both supported route versions', async () => {
    const app = createApp({ config: () => localConfig, serveClient: false });
    const reports: AnalysisReport[] = [];
    for (const route of configRoutes) {
      const res = await request(app).get(route);
      expect(res.status).toBe(200); expect(res.body).toEqual(localConfig);
      expect(res.headers['ratelimit']).toMatch(/r=\d+/);
      expect(res.headers['ratelimit-policy']).toMatch(/q=120; w=60/);
      expect(res.headers['x-billcheck-api-version']).toBe('1');
      expect(res.headers['cache-control']).toContain('no-store');
      expect(res.headers.deprecation).toBeUndefined(); expect(res.headers.sunset).toBeUndefined();
    }
    for (const route of analyzeRoutes) {
      const res = await request(app).post(route).send(input);
      expect(res.status).toBe(200); expect(res.body.estimated_overcharge_usd).toBe(185);
      expect(res.headers['ratelimit-policy']).toMatch(/q=30; w=600/);
      expect(res.headers['x-billcheck-api-version']).toBe('1');
      expect(res.headers['cache-control']).toContain('no-store');
      expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
      expect(res.headers['set-cookie']).toBeUndefined(); expect(res.headers.etag).toBeUndefined();
      reports.push(res.body);
    }
    expect(reports[0]).toEqual(reports[1]);
  });

  it.each(analyzeRoutes)('preserves consent, origin, JSON validation and method errors at %s', async route => {
    const analyze = vi.fn(); const app = createApp({ analyze, config: () => localConfig, serveClient: false });
    const responses = [
      [await request(app).post(route).send({ bill_text: 'synthetic bill', use_ai: true }), 400],
      [await request(app).post(route).send({ bill_text: 'synthetic bill', use_ai: true, consent: true }), 503],
      [await request(app).post(route).set('Origin', 'https://untrusted.invalid').send(input), 403],
      [await request(app).post(route).type('text').send('synthetic bill'), 415],
      [await request(app).post(route).send({ bill_text: 'synthetic bill', hidden: true }), 400],
      [await request(app).post(route).type('json').send('{broken'), 400],
      [await request(app).get(route), 404],
    ] as const;
    for (const [res, status] of responses) {
      expect(res.status).toBe(status); expect(res.type).toBe('application/json');
      expect(res.headers['x-billcheck-api-version']).toBe('1');
      expect(res.headers['cache-control']).toContain('no-store');
    }
    expect(analyze).not.toHaveBeenCalled();
  });

  it('retains configuration method parity and headers on unknown API routes', async () => {
    const app = createApp({ serveClient: false });
    for (const route of configRoutes) {
      const res = await request(app).post(route).send({});
      expect(res.status).toBe(404); expect(res.headers['x-billcheck-api-version']).toBe('1');
    }
    for (const route of ['/api/health/', '/api/missing/', '/api/v1/missing/']) {
      const res = await request(app).get(route);
      expect(res.headers['x-billcheck-api-version']).toBe('1');
      expect(res.headers['cache-control']).toContain('no-store');
    }
  });

  it('shares the existing analysis quota across aliases and sends Retry-After when either exceeds it', async () => {
    const analyze = vi.fn().mockResolvedValue({ provider: 'local' });
    const app = createApp({ analyze, serveClient: false });
    for (let index = 0; index < 30; index++) {
      expect((await request(app).post(analyzeRoutes[index % 2]!).send(input)).status).toBe(200);
    }
    for (const route of analyzeRoutes) {
      const res = await request(app).post(route).send(input);
      expect(res.status).toBe(429); expect(res.headers['ratelimit']).toMatch(/r=0/);
      expect(res.headers['ratelimit-policy']).toMatch(/q=30; w=600/);
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      expect(Number(res.headers['retry-after'])).toBeLessThanOrEqual(600);
      expect(res.headers['cache-control']).toContain('no-store');
      expect(res.headers['x-billcheck-api-version']).toBe('1');
    }
    expect(analyze).toHaveBeenCalledTimes(30);
  });

  it('shares a bounded read quota across config aliases without using the analysis allowance', async () => {
    const analyze = vi.fn().mockResolvedValue({ provider: 'local' });
    const app = createApp({ analyze, config: () => localConfig, serveClient: false });
    for (let index = 0; index < 120; index++) {
      expect((await request(app).get(configRoutes[index % 2]!)).status).toBe(200);
    }
    for (const route of configRoutes) {
      const res = await request(app).get(route);
      expect(res.status).toBe(429); expect(res.headers['ratelimit']).toMatch(/r=0/);
      expect(res.headers['ratelimit-policy']).toMatch(/q=120; w=60/);
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      expect(Number(res.headers['retry-after'])).toBeLessThanOrEqual(60);
      expect(res.headers['cache-control']).toContain('no-store');
    }
    expect((await request(app).post('/api/v1/analyze/').send(input)).status).toBe(200);
    expect(analyze).toHaveBeenCalledOnce();
  });

  it('shares concurrency slots across supported route versions', async () => {
    let release: (report: AnalysisReport) => void = () => {};
    let started: () => void = () => {};
    const ready = new Promise<void>(resolve => { started = resolve; });
    const analyze = vi.fn(() => { started(); return new Promise<AnalysisReport>(resolve => { release = resolve; }); });
    const app = createApp({ analyze, maxConcurrent: 1, serveClient: false });
    const first = request(app).post('/api/analyze/').send(input).then(res => res);
    await ready;
    expect((await request(app).post('/api/v1/analyze/').send(input)).status).toBe(503);
    release({ provider: 'local' } as AnalysisReport);
    expect((await first).status).toBe(200); expect(analyze).toHaveBeenCalledOnce();
  });
});
