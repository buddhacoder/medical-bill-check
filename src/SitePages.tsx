import { ArrowRight, ChevronRight } from 'lucide-react';
import { CONTENT_PAGES, type ContentPage } from './content';
import { GuideLinks, SiteFooter, SiteHeader } from './SiteChrome';

export function normalizePath(path: string) {
  const directory = path.replace(/\/index\.html$/, '/');
  return directory === '/' ? '/' : `${directory.replace(/\/+$/, '')}/`;
}

export function GuideIndex() {
  return <><a className="skip-link" href="#page-content">Skip to guides</a><SiteHeader /><main id="page-content" className="content-page"><div className="page-opening"><h1>Understand the charges.<br />Prepare your questions.</h1><p>Practical guides for reading an itemized medical bill, comparing your insurance paperwork, and talking with the billing office.</p></div><GuideLinks /><div className="guide-cta"><div><h2>Have your itemized bill ready?</h2><p>Take a photo, upload a file or paste the charges to prepare specific questions.</p></div><a className="primary-button" href="/#checker">Check a bill for free<ArrowRight size={18} /></a></div></main><SiteFooter /></>;
}

export function ArticlePage({ page }: { page: ContentPage }) {
  return <><a className="skip-link" href="#page-content">Skip to content</a><SiteHeader /><main id="page-content" className="content-page">
    <nav className="breadcrumbs" aria-label="Breadcrumb"><a href="/">Home</a><ChevronRight size={14} />{page.kind === 'guide' && <><a href="/guides/">Bill guides</a><ChevronRight size={14} /></>}<span aria-current="page">{page.heading}</span></nav>
    <header className="article-opening"><h1>{page.heading}</h1><p>{page.intro}</p><span className="article-date">Updated <time dateTime={page.updated}>{new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${page.updated}T00:00:00Z`))}</time></span></header>
    <div className="article-layout"><aside className="article-toc"><nav aria-label="On this page"><strong>On this page</strong>{page.sections.map(section => <a key={section.id} href={`#${section.id}`}>{section.heading}</a>)}{page.sources.length > 0 && <a href="#sources">Sources & further reading</a>}</nav><a className="inline-link" href="/#checker">Check your bill<ArrowRight size={16} /></a></aside>
      <article className="article-body" style={{ overflowWrap: 'anywhere' }}>{page.sections.map(section => <section key={section.id} id={section.id}><h2>{section.heading}</h2>{section.paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}{section.bullets && <ul>{section.bullets.map(item => <li key={item}>{item}</li>)}</ul>}{section.code && <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: '.875rem' }}><code>{section.code}</code></pre>}{section.links && <ul>{section.links.map(link => <li key={link.url}><a href={link.url}>{link.label}</a></li>)}</ul>}</section>)}
        {page.sources.length > 0 && <section id="sources" className="article-sources"><h2>Sources & further reading</h2><p>{page.kind === 'developer' ? 'These primary sources describe the protocols and browser capabilities referenced above. Availability can change as the specifications evolve.' : 'These sources explain the billing terms and general guidance used here. They do not endorse this checker.'}</p><ul>{page.sources.map(source => <li key={source.url}><a href={source.url} rel="noreferrer">{source.label}</a></li>)}</ul></section>}
      </article></div>
    <div className="guide-cta"><div><h2>Turn your bill into specific questions.</h2><p>Use the free checker, then verify the findings against your documents.</p></div><a className="primary-button" href="/#checker">Check a bill for free<ArrowRight size={18} /></a></div>
    {page.kind === 'guide' && <section className="related-guides"><h2>More help with your bill</h2><div className="guide-links">{CONTENT_PAGES.filter(other => other.kind === 'guide' && other.path !== page.path).map(other => <a key={other.path} href={other.path}><span>{other.heading}</span><ArrowRight size={18} /></a>)}</div></section>}
  </main><SiteFooter /></>;
}

export function NotFound() {
  return <><SiteHeader /><main className="not-found"><h1>This page isn’t here.</h1><p>You can still check a medical bill or find help in the bill guides.</p><a className="primary-button" href="/">Go to the checker<ArrowRight size={18} /></a><a className="inline-link" href="/guides/">Browse the guides</a></main><SiteFooter /></>;
}
