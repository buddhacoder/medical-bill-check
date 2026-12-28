import App from './App';
import { CONTENT_PAGES } from './content';
import { ArticlePage, GuideIndex, normalizePath, NotFound } from './SitePages';

export default function SiteRoot({ path }: { path: string }) {
  const current = normalizePath(path);
  if (current === '/') return <App />;
  if (current === '/guides/') return <GuideIndex />;
  const page = CONTENT_PAGES.find(candidate => candidate.path === current);
  return page ? <ArticlePage page={page} /> : <NotFound />;
}
