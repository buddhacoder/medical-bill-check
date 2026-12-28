import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CONTENT_PAGES, CONTENT_UPDATED, SITE_NAME, SITE_URL, render, getPublicMarkdown, getAgentInstructions, PUBLIC_PAGE_PATHS, MCP_MANIFEST, MCP_SERVER_CARD, AI_CATALOG, API_CATALOG, OPENAPI_DOCUMENT } from '../dist/prerender/entry-server.js';

const output = path.resolve('dist/client');
const template = await readFile(path.join(output, 'index.html'), 'utf8');
const publisher = process.env.ADSENSE_PUBLISHER_ID?.trim() || '';
const verification = process.env.GOOGLE_SITE_VERIFICATION?.trim() || '';
if (publisher && !/^ca-pub-\d{16}$/.test(publisher)) throw new Error('ADSENSE_PUBLISHER_ID must be a real ca-pub- identifier with 16 digits.');
if (verification && !/^[A-Za-z0-9_-]{10,200}$/.test(verification)) throw new Error('GOOGLE_SITE_VERIFICATION has an invalid format.');
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const pages = [
  { path: '/', title: 'Medical Bill Checker | Free Medical Billing Error Review', description: 'Check an itemized medical bill for possible errors. Review flagged charges, estimate amounts to investigate, and get questions for your billing office. No account required.', heading: 'Check your medical bill for possible errors.', kind: 'home', updated: CONTENT_UPDATED },
  { path: '/guides/', title: 'Medical Bill Guides | Medical Bill Checker', description: 'Learn how to read an itemized medical bill, compare your EOB, and ask about duplicate-looking charges with practical, source-linked guides.', heading: 'Medical bill guides', kind: 'index', updated: CONTENT_UPDATED },
  ...CONTENT_PAGES,
];

function metadata(page) {
  const canonical = `${SITE_URL}${page.path}`;
  const website = { '@type': 'WebSite', '@id': `${SITE_URL}/#website`, name: SITE_NAME, url: `${SITE_URL}/`, inLanguage: 'en-US' };
  const software = {
    '@type': 'SoftwareApplication', '@id': `${SITE_URL}/#application`, name: SITE_NAME, url: `${SITE_URL}/`,
    description: 'Free review of itemized U.S. medical bills for possible errors and questions to ask the billing office. Estimates are amounts to investigate, not guaranteed savings.',
    applicationCategory: 'FinanceApplication', applicationSubCategory: 'Medical bill review', operatingSystem: 'Any',
    browserRequirements: 'A modern browser with JavaScript enabled for bill checking.', inLanguage: 'en-US', isAccessibleForFree: true,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD', url: `${SITE_URL}/` },
    featureList: ['Review pasted, photographed or uploaded itemized bill text', 'Optional comparison with a matching Explanation of Benefits', 'Possible discrepancies with confidence labels', 'Questions for the billing office', 'No account required'],
  };
  const breadcrumbs = [{ '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_URL}/` }];
  if (page.kind === 'guide') breadcrumbs.push({ '@type': 'ListItem', position: 2, name: 'Bill guides', item: `${SITE_URL}/guides/` });
  if (page.path !== '/') breadcrumbs.push({ '@type': 'ListItem', position: breadcrumbs.length + 1, name: page.heading, item: canonical });
  const graph = [website, software, { '@type': 'WebPage', '@id': canonical, url: canonical, name: page.title, description: page.description, inLanguage: 'en-US', dateModified: page.updated, isPartOf: { '@id': website['@id'] }, about: { '@id': software['@id'] }, ...(page.kind === 'home' ? { mainEntity: { '@id': software['@id'] } } : {}) }];
  if (page.path !== '/') graph.push({ '@type': 'BreadcrumbList', itemListElement: breadcrumbs });
  return `<title>${escape(page.title)}</title>
<meta name="description" content="${escape(page.description)}" />
<link rel="canonical" href="${canonical}" />
<link rel="alternate" type="text/markdown" href="${canonical}" />
<link rel="service-desc" type="application/vnd.oai.openapi+json" href="${SITE_URL}/openapi.json" />
<link rel="service-doc" href="${SITE_URL}/developers/" />
<link rel="alternate" type="application/json" title="Medical Bill Checker MCP server manifest" href="${SITE_URL}/server.json" />
<meta name="is-agentic-site-type" content="app" />
<meta name="robots" content="index, follow, max-image-preview:large" />
<meta property="og:type" content="website" />
<meta property="og:locale" content="en_US" />
<meta property="og:site_name" content="${SITE_NAME}" />
<meta property="og:title" content="${escape(page.title)}" />
<meta property="og:description" content="${escape(page.description)}" />
<meta property="og:url" content="${canonical}" />
<meta property="og:image" content="${SITE_URL}/social-preview.png" />
<meta property="og:image:width" content="1200" /><meta property="og:image:height" content="630" />
<meta property="og:image:alt" content="Medical Bill Checker. Review possible errors and prepare questions for your billing office." />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="${escape(page.title)}" />
<meta name="twitter:description" content="${escape(page.description)}" />
<meta name="twitter:image" content="${SITE_URL}/social-preview.png" />
${verification ? `<meta name="google-site-verification" content="${escape(verification)}" />` : ''}
${publisher && page.kind === 'guide' ? `<meta name="google-adsense-account" content="${publisher}" />` : ''}
<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replaceAll('<', '\\u003c')}</script>`;
}

for (const page of pages) {
  const directory = path.join(output, page.path);
  await mkdir(directory, { recursive: true });
  const html = template.replace(/<title>[\s\S]*?<\/title>/, '').replace(/<meta name="description"[^>]*>/, '')
    .replace('</head>', `${metadata(page)}\n</head>`).replace('<div id="root"></div>', `<div id="root">${render(page.path)}</div>`);
  if (!html.includes('<h1') || html.includes('<div id="root"></div>')) throw new Error(`Prerender failed for ${page.path}`);
  await writeFile(path.join(directory, 'index.html'), html);
}
const notFound = template.replace(/<title>[\s\S]*?<\/title>/, '<title>Page not found | Medical Bill Checker</title>')
  .replace('</head>', '<meta name="robots" content="noindex, nofollow" /></head>')
  .replace('<div id="root"></div>', `<div id="root">${render('/404/')}</div>`);
await writeFile(path.join(output, '404.html'), notFound);
await writeFile(path.join(output, 'robots.txt'), `User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${SITE_URL}/sitemap.xml\n`);
await writeFile(path.join(output, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${pages.map(page => `<url><loc>${SITE_URL}${page.path}</loc><lastmod>${page.updated}</lastmod></url>`).join('')}</urlset>\n`);
await writeFile(path.join(output, 'llms.txt'), getAgentInstructions());
await writeFile(path.join(output, 'llms-full.txt'), PUBLIC_PAGE_PATHS.map(pagePath => getPublicMarkdown(pagePath)?.markdown).filter(Boolean).join('\n\n---\n\n'));
await mkdir(path.join(output, '.well-known'), { recursive: true });
for (const manifestPath of ['server.json', 'mcp.json', '.well-known/mcp.json']) {
  await writeFile(path.join(output, manifestPath), `${JSON.stringify(MCP_MANIFEST, null, 2)}\n`);
}
await writeFile(path.join(output, '.well-known/api-catalog'), `${JSON.stringify(API_CATALOG, null, 2)}\n`);
await writeFile(path.join(output, '.well-known/mcp'), `${JSON.stringify(MCP_SERVER_CARD, null, 2)}\n`);
await writeFile(path.join(output, '.well-known/ai-catalog.json'), `${JSON.stringify(AI_CATALOG, null, 2)}\n`);
await writeFile(path.join(output, 'openapi.json'), `${JSON.stringify(OPENAPI_DOCUMENT, null, 2)}\n`);
if (publisher) await writeFile(path.join(output, 'ads.txt'), `google.com, ${publisher.replace('ca-', '')}, DIRECT, f08c47fec0942fa0\n`);
console.log(`Prerendered ${pages.length} public pages plus 404. Advertising scripts: off. Verification: ${verification ? 'configured' : 'not configured'}.`);
