import { renderToString } from 'react-dom/server';
import SiteRoot from './SiteRoot';
export { CONTENT_PAGES } from './content';
export { SITE_NAME, SITE_URL, CONTENT_UPDATED } from './site-config';
export { getPublicMarkdown, getAgentInstructions, PUBLIC_PAGE_PATHS, MCP_MANIFEST, MCP_SERVER_CARD, AI_CATALOG, API_CATALOG, OPENAPI_DOCUMENT } from './agent-content';
export function render(path: string) { return renderToString(<SiteRoot path={path} />); }
