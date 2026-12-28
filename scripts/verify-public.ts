import { writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { CONTENT_PAGES } from '../src/content';
import { SITE_URL } from '../src/site-config';
import { EXAMPLES } from '../shared/examples';

const base = new URL(process.argv[2] || SITE_URL).origin;
const checks: Record<string, unknown>[] = [];
const paths = ['/', '/guides/', ...CONTENT_PAGES.map(page => page.path)];
let homepage = '';
for (const route of paths) {
  const response = await fetch(`${base}${route}`);
  const html = await response.text();
  assert.equal(response.status, 200, route);
  assert.match(html, /<h1\b/);
  assert.ok(html.includes(`rel="canonical" href="${SITE_URL}${route}"`), route);
  assert.match(html, /application\/ld\+json/);
  assert.match(html, /og:image/);
  assert.equal(response.headers.get('set-cookie'), null);
  assert.match(response.headers.get('content-security-policy') || '', /script-src 'self'/);
  assert.ok(!/pagead2\.googlesyndication\.com|google-analytics\.com|googletagmanager\.com/.test(html));
  if (route === '/') { homepage = html; assert.ok(html.includes('Take a photo')); assert.ok(html.includes('capture="environment"')); assert.match(response.headers.get('content-security-policy') || '', /wasm-unsafe-eval/); }
  checks.push({ path: route, status: response.status, html_bytes: Buffer.byteLength(html), canonical: true, prerendered: true });
}
const sitemap = await fetch(`${base}/sitemap.xml`);
assert.equal(sitemap.status, 200);
const xml = await sitemap.text();
assert.equal((xml.match(/<loc>/g) || []).length, paths.length);
for (const route of paths) assert.ok(xml.includes(`${SITE_URL}${route}</loc>`));
const robots = await fetch(`${base}/robots.txt`);
assert.equal(robots.status, 200);
assert.ok((await robots.text()).includes(`Sitemap: ${SITE_URL}/sitemap.xml`));
checks.push({ path: '/sitemap.xml + /robots.txt', canonical_pages: paths.length, status: 200 });

const assets = [...new Set([...homepage.matchAll(/(?:src|href)="(\/assets\/[^" ]+)"/g)].map(match => match[1]))];
assets.push('/fonts/source-sans-3.woff2', '/social-preview.png', '/favicon.svg', '/ocr/worker.min.js', '/ocr/core/tesseract-core-lstm.wasm.js', '/ocr/core/tesseract-core-simd-lstm.wasm', '/ocr/core/tesseract-core-relaxedsimd-lstm.wasm', '/ocr/lang/eng.traineddata.gz');
for (const asset of assets) {
  const response = await fetch(`${base}${asset}`);
  assert.equal(response.status, 200, asset);
  assert.ok(!(response.headers.get('content-type') || '').includes('text/html'), asset);
  checks.push({ path: asset, status: response.status, content_type: response.headers.get('content-type') });
}
for (const route of ['/no-such-page/', '/assets/no-such-file.js', '/api/no-such-route']) {
  const response = await fetch(`${base}${route}`);
  assert.equal(response.status, 404, route);
  checks.push({ path: route, status: response.status });
}
const configResponse = await fetch(`${base}/api/config`);
assert.equal(configResponse.status, 200);
assert.match(configResponse.headers.get('cache-control') || '', /no-store/);
const config = await configResponse.json();
checks.push({ path: '/api/config', status: 200, provider: config.provider, ai_available: config.ai_available });
for (const [i, example] of EXAMPLES.entries()) {
  const response = await fetch(`${base}/api/analyze`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ bill_text: example.bill_text, eob_text: example.eob_text, use_ai: false, consent: false }),
  });
  assert.equal(response.status, 200, example.id);
  assert.match(response.headers.get('cache-control') || '', /no-store/);
  assert.match(response.headers.get('x-robots-tag') || '', /noindex/);
  assert.equal(response.headers.get('set-cookie'), null);
  const report = await response.json();
  assert.equal(report.estimated_overcharge_usd, [185, 35, 0][i]);
  assert.equal(report.findings.length, 2);
  checks.push({ path: '/api/analyze', example: example.id, status: 200, estimate: report.estimated_overcharge_usd, findings: report.findings.length, redirect_url: response.url });
}
const foreign = await fetch(`${base}/api/analyze`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://example.org' }, body: '{}' });
assert.equal(foreign.status, 403);
checks.push({ path: '/api/analyze', foreign_origin_status: foreign.status });
const result = { checked_at: new Date().toISOString(), base, passed: true, ownership_meta_present: homepage.includes('name="google-site-verification"'), advertising_scripts: 'off', checks };
if (process.argv[3]) await writeFile(process.argv[3], `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result, null, 2));
