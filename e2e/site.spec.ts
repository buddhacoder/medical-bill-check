import { expect, test } from '@playwright/test';
import { EXAMPLES } from '../shared/examples';

const PUBLIC_URL = 'https://medical-bill-checker-five.vercel.app/';
const PUBLIC_PATHS = [
  '/',
  '/guides/',
  '/guides/read-medical-bill/',
  '/guides/compare-bill-and-eob/',
  '/guides/question-duplicate-charge/',
  '/how-it-works/',
  '/privacy/',
  '/about/',
  '/developers/',
];

test('public pages return distinct useful HTML and metadata before JavaScript runs', async ({ request }) => {
  const titles = new Set<string>();
  const descriptions = new Set<string>();
  for (const path of PUBLIC_PATHS) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    expect(response.headers()['content-type'], path).toContain('text/html');
    const html = await response.text();
    const canonical = new URL(path, PUBLIC_URL).href;
    expect(html.match(/<h1(?:\s[^>]*)?>/g), `${path} has one primary heading`).toHaveLength(1);
    expect(html).not.toContain('<div id="root"></div>');
    expect(html).toContain('Medical Bill Checker');
    expect(html).toContain('not medical, legal, or billing advice');
    expect(html.match(/<link rel="canonical"[^>]*>/g), path).toEqual([`<link rel="canonical" href="${canonical}" />`]);
    expect(html).toContain(`<meta property="og:url" content="${canonical}"`);
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
    expect(html).toContain(`property="og:image" content="${PUBLIC_URL}social-preview.png"`);
    expect(html).not.toMatch(/<(?:script|iframe)[^>]*\b(?:src|srcdoc)=["'][^"']*(?:googlesyndication|doubleclick|google-analytics|googletagmanager)/i);

    const title = html.match(/<title>([^<]+)<\/title>/)?.[1];
    const description = html.match(/<meta name="description" content="([^"]+)"/)?.[1];
    expect(title, path).toBeTruthy();
    expect(description, path).toBeTruthy();
    titles.add(title!);
    descriptions.add(description!);

    const structured = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1];
    expect(structured, path).toBeTruthy();
    const json = JSON.parse(structured!) as { '@graph': { '@type': string; url?: string }[] };
    expect(json['@graph'].find(item => item['@type'] === 'WebPage')?.url).toBe(canonical);
    expect(json['@graph'].find(item => item['@type'] === 'SoftwareApplication')?.url).toBe(PUBLIC_URL);
    expect(html).toContain('name="is-agentic-site-type" content="app"');
    if (path !== '/') expect(json['@graph'].some(item => item['@type'] === 'BreadcrumbList')).toBe(true);
    // Content must exist in the HTTP response, not just in a JavaScript asset.
    if (path.startsWith('/guides/') && path !== '/guides/') {
      expect(html).toContain('Sources &amp; further reading');
      expect(html).toContain('https://www.cms.gov/');
      expect((html.match(/<p(?:\s[^>]*)?>/g) ?? []).length).toBeGreaterThan(10);
    }
  }
  expect(titles.size).toBe(PUBLIC_PATHS.length);
  expect(descriptions.size).toBe(PUBLIC_PATHS.length);
  const image = await request.get('/social-preview.png');
  expect(image.status()).toBe(200);
  expect(image.headers()['content-type']).toContain('image/png');
  const png = await image.body();
  expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
});

test('sitemap contains only canonical public pages and missing routes stay 404', async ({ request }) => {
  const sitemap = await request.get('/sitemap.xml');
  expect(sitemap.status()).toBe(200);
  const xml = await sitemap.text();
  const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
  expect(urls.sort()).toEqual(PUBLIC_PATHS.map(path => new URL(path, PUBLIC_URL).href).sort());
  expect(urls.join('\n')).not.toMatch(/\/api\/|\/404|#|\?/);
  const robots = await request.get('/robots.txt');
  expect(robots.status()).toBe(200);
  expect(await robots.text()).toContain('Disallow: /api/');
  expect(await robots.text()).toContain(`Sitemap: ${PUBLIC_URL}sitemap.xml`);
  for (const path of ['/this-page-does-not-exist/', '/assets/missing-review-script.js']) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(404);
    expect(await response.text()).not.toContain('id="home-title"');
  }
});

test.describe('without JavaScript', () => {
  // Avoid animation-dependent actionability after anchor jumps in a no-script context.
  test.use({ javaScriptEnabled: false, reducedMotion: 'reduce' });
  test('guides remain readable and navigable', async ({ page }) => {
    await page.goto('/guides/');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Understand the charges.');
    await page.getByRole('link', { name: /Compare a bill with your EOB/ }).click();
    await expect(page).toHaveURL(/\/guides\/compare-bill-and-eob\/$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('How to compare your medical bill with an EOB');
    await page.getByRole('navigation', { name: 'On this page' }).getByRole('link', { name: 'Why a $200 difference may not be $200 in savings' }).click();
    await expect(page).toHaveURL(/#example-of-an-allowance-difference$/);
    await expect(page.getByRole('heading', { name: 'Why a $200 difference may not be $200 in savings' })).toBeVisible();
    await expect(page.locator('#sources a[href^="https://www.cms.gov/"]').first()).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Important limitation' })).toContainText('cannot guarantee accuracy');
    await page.getByRole('link', { name: 'Check your bill', exact: true }).click();
    await expect(page).toHaveURL('http://127.0.0.1:3101/#checker');
    await expect(page.getByLabel('Itemized medical bill', { exact: true })).toBeVisible();
  });
});

test('a synthetic bill report makes no advertising or tracking requests and creates no cookies', async ({ page, context }) => {
  const outsideRequests: string[] = [];
  const errors: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.protocol.startsWith('http') && url.origin !== 'http://127.0.0.1:3101') outsideRequests.push(url.href);
  });
  page.on('pageerror', error => errors.push(error.message));
  const response = await page.goto('/');
  expect(response?.headers()['content-security-policy']).toContain("script-src 'self'");
  await page.getByLabel('Itemized medical bill', { exact: true }).fill(EXAMPLES[0]!.bill_text);
  await page.getByRole('button', { name: 'Check my bill', exact: true }).click();
  await expect(page.locator('.estimate-number')).toHaveText('$180.00');
  expect(outsideRequests).toEqual([]);
  expect(errors).toEqual([]);
  expect(await context.cookies()).toEqual([]);
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
});

for (const method of ['native', 'clipboard'] as const) {
  test(`${method} site sharing excludes entered bill data and the current fragment`, async ({ page }) => {
    const captured: unknown[] = [];
    await page.exposeFunction('__capturePublicShare', (value: unknown) => { captured.push(value); });
    await page.addInitScript((shareMethod) => {
      const capture = (window as unknown as { __capturePublicShare: (value: unknown) => Promise<void> }).__capturePublicShare;
      Object.defineProperty(navigator, 'share', { configurable: true, value: shareMethod === 'native' ? (value: ShareData) => capture(value) : undefined });
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (value: string) => capture(value) } });
    }, method);
    await page.goto('/#private-example-marker');
    await page.getByLabel('Itemized medical bill', { exact: true }).fill(`${EXAMPLES[0]!.bill_text}\nSynthetic private note: not-for-sharing`);
    await page.getByRole('button', { name: 'Share this checker', exact: true }).click();
    await expect.poll(() => captured.length).toBe(1);
    if (method === 'native') {
      expect(captured[0]).toMatchObject({ title: 'Medical Bill Checker', url: PUBLIC_URL });
    } else {
      expect(captured[0]).toBe(PUBLIC_URL);
      await expect(page.getByText('Website link copied. No bill details included.')).toBeVisible();
    }
    expect(JSON.stringify(captured)).not.toMatch(/private-example-marker|not-for-sharing|99213|180\.00/);
    await expect(page.getByLabel('Itemized medical bill', { exact: true })).toContainText('not-for-sharing');
  });
}

test('help opens separately without losing bill input and return to the checker loads a fresh document', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Itemized medical bill', { exact: true }).fill(EXAMPLES[0]!.bill_text);
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Privacy (opens in a new tab)', exact: true }).click();
  const help = await popupPromise;
  await expect(help).toHaveURL('http://127.0.0.1:3101/privacy/');
  await expect(help.getByRole('heading', { level: 1 })).toHaveText('What happens to your bill data');
  await expect(page.getByLabel('Itemized medical bill', { exact: true })).toHaveValue(EXAMPLES[0]!.bill_text);
  expect(await help.evaluate(() => window.opener === null)).toBe(true);
  await help.evaluate(() => { (window as unknown as { __guideDocumentMarker?: boolean }).__guideDocumentMarker = true; });
  await help.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Check a bill', exact: true }).click();
  await expect(help).toHaveURL('http://127.0.0.1:3101/#checker');
  await expect(help.getByLabel('Itemized medical bill', { exact: true })).toHaveValue('');
  expect(await help.evaluate(() => (window as unknown as { __guideDocumentMarker?: boolean }).__guideDocumentMarker)).toBeUndefined();
  await expect(page.getByLabel('Itemized medical bill', { exact: true })).toHaveValue(EXAMPLES[0]!.bill_text);
  await help.close();
});

test('index.html aliases hydrate as the intended pages and provide release screenshots', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/index.html');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Check your medical bill for possible errors.');
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', PUBLIC_URL);
  await page.screenshot({ path: 'artifacts/site-home-desktop.png' });
  await page.getByRole('button', { name: 'Try an example bill', exact: true }).click();
  await expect(page.getByLabel('Itemized medical bill', { exact: true })).toContainText('99213');
  await page.goto('/guides/compare-bill-and-eob/index.html');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('How to compare your medical bill with an EOB');
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `${PUBLIC_URL}guides/compare-bill-and-eob/`);
  await page.screenshot({ path: 'artifacts/site-guide-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Check your medical bill');
  await page.screenshot({ path: 'artifacts/site-home-mobile.png' });
  expect(errors).toEqual([]);
});

test('guides fit a 320px viewport with normal and enlarged text', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  for (const path of ['/guides/', '/guides/compare-bill-and-eob/', '/about/', '/developers/']) {
    await page.goto(path);
    for (const textSize of ['100%', '200%']) {
      await page.evaluate(value => { document.documentElement.style.fontSize = value; }, textSize);
      const bounds = await page.evaluate(() => ({ width: window.innerWidth, document: document.documentElement.scrollWidth, body: document.body.scrollWidth }));
      expect(bounds.document, `${path}, text ${textSize}`).toBeLessThanOrEqual(bounds.width + 1);
      expect(bounds.body, `${path}, text ${textSize}`).toBeLessThanOrEqual(bounds.width + 1);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.getByRole('complementary', { name: 'Important limitation' })).toBeVisible();
    }
  }
});
