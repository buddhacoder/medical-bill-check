import { describe, expect, it } from 'vitest';
import { CONTENT_PAGES } from '../src/content';
import { API_CATALOG, getAgentInstructions, getPublicMarkdown, MCP_MANIFEST, OPENAPI_DOCUMENT, PUBLIC_GUIDES, PUBLIC_PAGE_PATHS } from '../src/agent-content';
import { DISCLAIMER } from '../shared/types';
import { SITE_URL } from '../src/site-config';
import { analyzeBill } from '../server/analysis';
import { EXAMPLES } from '../shared/examples';

describe('public agent content contracts', () => {
  it('renders the same authored pages as Markdown, with no arbitrary route reflection', () => {
    for (const pathname of PUBLIC_PAGE_PATHS) {
      const result = getPublicMarkdown(pathname);
      expect(result?.markdown).toContain('# ');
      expect(result?.markdown).toContain(DISCLAIMER);
      expect(result?.markdown.length).toBeGreaterThan(300);
      expect(getPublicMarkdown(`${pathname}index.html`)).toEqual(result);
    }
    expect(getPublicMarkdown('/private-example-marker')).toBeNull();
    expect(getPublicMarkdown('/api/analyze/')).toBeNull();
    expect(getPublicMarkdown('/privacy/?bill_text=private-example-marker')).toBeNull();
  });

  it('exposes only authored guides through the public guide catalog', () => {
    expect(PUBLIC_GUIDES).toHaveLength(3);
    expect(PUBLIC_GUIDES.map(guide => guide.path)).toEqual(CONTENT_PAGES.filter(page => page.kind === 'guide').map(page => page.path));
    for (const guide of PUBLIC_GUIDES) expect(getPublicMarkdown(guide.path)?.markdown).toContain('## Sources and further reading');
  });

  it('makes the separate public and private workflows explicit without fictional identity', () => {
    const instructions = getAgentInstructions();
    expect(instructions).toContain('never personal bill text or files');
    expect(instructions).toContain('never click approval on the person’s behalf');
    expect(instructions).toContain('get_review_summary({"request_id":"..."})');
    expect(instructions).toContain('consumes the sharing permission');
    expect(instructions).toContain('expires after five minutes');
    expect(instructions).toContain('No account, subscription or per-check fee');
    expect(instructions).toContain('If estimate_ready is false');
    const publicContent = PUBLIC_PAGE_PATHS.map(path => getPublicMarkdown(path)?.markdown).join('\n');
    expect(publicContent).not.toMatch(/mailto:|tel:|PostalAddress|AggregateRating|HIPAA compliant/);
    expect(getPublicMarkdown('/privacy/')?.markdown).toContain('requesting assistant');
  });

  it('links discovery to this actual app instead of its hosting provider', () => {
    expect(MCP_MANIFEST.remotes).toEqual([{ type: 'streamable-http', url: `${SITE_URL}/mcp/` }]);
    expect(MCP_MANIFEST.name).toBe('app.vercel.medical-bill-checker-five/medical-bill-checker');
    expect(MCP_MANIFEST.description.length).toBeLessThanOrEqual(100);
    expect(API_CATALOG.linkset[0]?.['service-desc'][0]?.href).toBe(`${SITE_URL}/openapi.json`);
    expect(OPENAPI_DOCUMENT.servers).toEqual([{ url: SITE_URL }]);
    expect(Object.keys(OPENAPI_DOCUMENT.paths).sort()).toEqual(['/api/v1/analyze/', '/api/v1/config/']);
    expect(OPENAPI_DOCUMENT.paths['/api/v1/config/'].get.responses['200'].headers).toHaveProperty('RateLimit');
    expect(OPENAPI_DOCUMENT.paths['/api/v1/analyze/'].post.responses['429'].headers).toHaveProperty('Retry-After');
    expect(OPENAPI_DOCUMENT.info.description).toContain('at least 90 days ahead');
    expect(JSON.stringify(MCP_MANIFEST)).not.toMatch(/smithery|registryId|repository/);
  });

  it('keeps advertised analysis fields and limits aligned with an actual synthetic report', async () => {
    const report = await analyzeBill({ bill_text: EXAMPLES[0]!.bill_text, use_ai: false });
    const schemas = OPENAPI_DOCUMENT.components.schemas;
    expect(schemas.AnalysisReport.required.sort()).toEqual(Object.keys(report).sort());
    expect(schemas.Finding.required.slice().sort()).toEqual(Object.keys(report.findings[0]!).sort());
    expect(schemas.AnalyzeRequest.additionalProperties).toBe(false);
    expect(schemas.AnalyzeRequest.properties.bill_text.maxLength).toBe(20_000);
    expect(schemas.AnalyzeRequest.properties.use_ai.default).toBe(false);
    expect(schemas.BillState.properties.bill.properties.line_items.maxItems).toBe(40);
  });
});
