import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

// Check Vercel's compiled routes, where trailing-slash behavior differs from Express.
const { routes } = JSON.parse(await readFile('.vercel/output/config.json', 'utf8'));
for (const pathname of ['/api/', '/api/config/', '/api/analyze/', '/api/v1/config/', '/api/v1/analyze/', '/api/no-such-route/']) {
  const rewrite = routes.find(route => route.dest?.startsWith('/api') && route.src && new RegExp(route.src).test(pathname));
  assert.ok(rewrite, `${pathname} must resolve to the Express function after Vercel's canonical redirect`);
  const privateHeaders = routes.find(route => route.headers?.['Cache-Control']?.includes('no-store') && new RegExp(route.src).test(pathname));
  assert.ok(privateHeaders, `${pathname} must receive no-store headers`);
}
const mcpRoute = routes.find(route => route.dest?.startsWith('/api') && route.src && new RegExp(route.src).test('/mcp/'));
assert.ok(mcpRoute, 'Public /mcp/ must resolve to the Express MCP endpoint');
const mcpHeaders = routes.find(route => route.headers?.['Cache-Control']?.includes('no-store') && route.src && new RegExp(route.src).test('/mcp/'));
assert.ok(mcpHeaders, 'Public MCP responses must not be stored by the CDN');
const cardRoute = routes.find(route => route.dest === '/.well-known/mcp' && route.src && new RegExp(route.src).test('/mcp/server-card/'));
assert.ok(cardRoute, 'The slash-canonical server card must resolve to its published JSON artifact');
for (const pathname of ['/.well-known/mcp', '/mcp/server-card/']) {
  assert.ok(routes.some(route => route.headers?.['Content-Type']?.startsWith('application/mcp-server-card+json') && route.src && new RegExp(route.src).test(pathname)), `${pathname} needs its server-card media type`);
}
const filesystemIndex = routes.findIndex(route => route.handle === 'filesystem');
const middlewareIndex = routes.findIndex(route => route.middlewarePath);
assert.ok(middlewareIndex >= 0, 'Public Markdown negotiation needs compiled Routing Middleware');
assert.ok(filesystemIndex < 0 || middlewareIndex < filesystemIndex, 'Markdown negotiation must precede static HTML lookup');
const middleware = routes[middlewareIndex];
for (const pathname of ['/', '/about/', '/guides/', '/unknown-page/', '/unknown.html']) {
  assert.ok(new RegExp(middleware.src).test(pathname), `${pathname} must reach Markdown negotiation`);
}
for (const pathname of ['/api/analyze/', '/api/v1/analyze/', '/api/v1/config/', '/mcp/', '/assets/index.js', '/ocr/worker.min.js', '/fonts/site.woff2', '/.well-known/mcp']) {
  assert.ok(!new RegExp(middleware.src).test(pathname), `${pathname} must bypass navigation middleware`);
}
console.log('Compiled Vercel API, public MCP, discovery media types and pre-cache Markdown routes passed.');
