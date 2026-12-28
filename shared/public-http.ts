/** Explicit Markdown only. Wildcards preserve the ordinary HTML experience. */
export function prefersMarkdown(accept: string | null | undefined): boolean {
  if (!accept || accept.length > 4096) return false;
  const media = accept.split(',').map((entry, index) => {
    const [type = '', ...parameters] = entry.trim().toLowerCase().split(';');
    const qParameter = parameters.map(value => value.trim()).find(value => value.startsWith('q='));
    const value = qParameter?.slice(2) ?? '1';
    const quality = /^(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(value) ? Number(value) : 0;
    return { type: type.trim(), quality, index };
  });
  const markdown = media.find(item => item.type === 'text/markdown');
  if (!markdown || markdown.quality <= 0) return false;
  const html = media.find(item => item.type === 'text/html') ?? media.find(item => item.type === 'text/*') ?? media.find(item => item.type === '*/*');
  return !html || markdown.quality > html.quality || (markdown.quality === html.quality && markdown.index < html.index);
}

export function isPublicNavigation(pathname: string): boolean {
  return !/^\/(api|mcp|assets|ocr|fonts|\.well-known)(\/|$)/.test(pathname)
    && !/^\/(favicon\.svg|social-preview\.png|robots\.txt|sitemap\.xml|llms(?:-full)?\.txt|openapi\.json|mcp\.json|server\.json)\/?$/.test(pathname);
}
