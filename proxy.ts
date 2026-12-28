import { next } from '@vercel/functions';
import { getPublicMarkdown } from './src/agent-content.js';
import { SITE_URL } from './src/site-config.js';
import { DISCLAIMER } from './shared/types.js';
import { isPublicNavigation, prefersMarkdown } from './shared/public-http.js';

/** Public content only; no request bodies, bill fields, cookies or model calls. */
export default function proxy(request: Request) {
  const pathname = new URL(request.url).pathname;
  if (!['GET', 'HEAD'].includes(request.method) || !isPublicNavigation(pathname)) return next();
  if (!prefersMarkdown(request.headers.get('accept'))) return next({ headers: { Vary: 'Accept' } });
  const page = getPublicMarkdown(pathname);
  const headers = new Headers({ 'Content-Type': 'text/markdown; charset=utf-8', Vary: 'Accept', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  if (!page) headers.set('X-Robots-Tag', 'noindex, nofollow');
  const body = page?.markdown ?? `# Page not found\n\nThis page does not exist on Medical Bill Checker.\n\n- [Check a medical bill](${SITE_URL}/)\n- [Read the guides](${SITE_URL}/guides/)\n- [Agent and developer documentation](${SITE_URL}/developers/)\n\n${DISCLAIMER}\n`;
  return new Response(request.method === 'HEAD' ? null : body, { status: page ? 200 : 404, headers });
}
