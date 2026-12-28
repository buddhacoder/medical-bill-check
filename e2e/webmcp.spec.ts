import { test, expect, type Page } from '@playwright/test';
import { EXAMPLES } from '../shared/examples';
import { analyzeBill } from '../server/analysis';

// Exercise Chromium's native experimental API, not a replacement implementation.
test.use({ launchOptions: { args: ['--enable-blink-features=WebMCP', '--enable-features=WebMCP'] } });

type NativeTool = { name: string; inputSchema: Record<string, unknown> };
// Chromium 153 uses serialized caller arguments; Chrome 155+ accepts objects.
// Registered tool callbacks receive parsed objects in both versions.
type NativeDocument = Document & { modelContext: { getTools: () => Promise<NativeTool[]>; executeTool: (tool: NativeTool, args: string, options?: { signal?: AbortSignal }) => Promise<string> } };
type TestWindow = Window & { lastReviewCallAbort?: AbortController };

async function nativeTools(page: Page) {
  await expect.poll(() => page.evaluate(async () => (await (document as NativeDocument).modelContext.getTools()).map((tool) => tool.name).sort())).toEqual(['get_checker_capabilities', 'get_review_summary', 'request_bill_review']);
}

async function invoke(page: Page, name: string, args: object = {}): Promise<Record<string, unknown>> {
  // Await the real call. A tool that waits for page approval would deadlock this test.
  return page.evaluate(async ({ name, args }) => {
    const context = (document as NativeDocument).modelContext;
    const tool = (await context.getTools()).find((item) => item.name === name)!;
    const controller = new AbortController();
    (window as TestWindow).lastReviewCallAbort = controller;
    return JSON.parse(await context.executeTool(tool, JSON.stringify(args), { signal: controller.signal })) as Record<string, unknown>;
  }, { name, args });
}

async function requestReview(page: Page) {
  const receipt = await invoke(page, 'request_bill_review');
  expect(receipt.status).toBe('awaiting_approval');
  expect(receipt.request_id).toMatch(/^[0-9a-f-]{36}$/);
  return receipt.request_id as string;
}
const summary = (page: Page, id: string) => invoke(page, 'get_review_summary', { request_id: id });

test('native request returns control before approval and capabilities disclose no bill details', async ({ page }) => {
  let posts = 0;
  page.on('request', (request) => { if (request.url().includes('/api/analyze')) posts++; });
  await page.goto('/');
  await nativeTools(page);
  await page.getByLabel('Itemized medical bill', { exact: true }).fill(`PRIVATE PERSON\n${EXAMPLES[0]!.bill_text}`);
  expect(JSON.stringify(await invoke(page, 'get_checker_capabilities'))).not.toMatch(/PRIVATE PERSON|99213|425|185/);
  const id = await requestReview(page);
  const approval = page.getByRole('region', { name: 'Share a review with your assistant?' });
  await expect(approval).toBeVisible();
  await expect(approval.getByRole('heading')).toBeFocused();
  expect(await summary(page, id)).toMatchObject({ status: 'awaiting_approval' });
  expect(posts).toBe(0);
  await approval.getByRole('button', { name: 'Don’t share' }).click();
  expect(await summary(page, id)).toMatchObject({ status: 'unavailable' });
  expect(posts).toBe(0);
  await expect(approval).toHaveCount(0);
  await expect(page.getByLabel('Itemized medical bill', { exact: true })).toBeFocused();
});

test('native approved check exposes a ready state and one minimized retrieval through the existing API', async ({ page }) => {
  let body: Record<string, unknown> | undefined;
  page.on('request', (request) => { if (request.url().includes('/api/analyze')) body = request.postDataJSON() as Record<string, unknown>; });
  await page.goto('/');
  await nativeTools(page);
  await page.getByRole('button', { name: /The repeat charge/ }).click();
  const id = await requestReview(page);
  await page.getByRole('button', { name: 'Check and allow sharing' }).click();
  const ready = page.getByRole('region', { name: 'Summary ready for your assistant' });
  await expect(ready).toBeVisible();
  await expect(ready).toContainText('It has not been shared yet');
  await expect(ready.getByRole('heading')).toBeFocused();
  expect(await invoke(page, 'request_bill_review')).toMatchObject({ status: 'busy' });
  const value = await summary(page, id);
  expect(value).toMatchObject({ status: 'complete', estimate_ready: true, estimated_overcharge_usd: 185, finding_count: 2 });
  expect(body).toMatchObject({ use_ai: false, consent: false });
  expect(JSON.stringify(value)).not.toMatch(/Office visit|99213|2026-08-14|bill_text|line_items|state|answers/);
  expect(await summary(page, id)).toMatchObject({ status: 'unavailable' });
  await expect(ready).toHaveCount(0);
  await expect(page.locator('.estimate-number')).toHaveText('$185.00');
  const next = await requestReview(page);
  expect(next).not.toBe(id);
  await expect(page.getByRole('region', { name: 'Share a review with your assistant?' })).toBeVisible();
  await page.getByRole('button', { name: 'Don’t share' }).click();
  expect(await summary(page, next)).toMatchObject({ status: 'unavailable' });
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
});

test('edits, AI preference changes and unfinished import review invalidate or block requests', async ({ page }) => {
  let posts = 0;
  await page.route('**/api/config', (route) => route.fulfill({ json: { provider: 'openai', ai_available: true, extraction_provider: 'openai', max_text_length: 20000, max_line_items: 40 } }));
  page.on('request', (request) => { if (request.url().includes('/api/analyze')) posts++; });
  await page.goto('/');
  await nativeTools(page);
  const bill = page.getByLabel('Itemized medical bill', { exact: true });
  await bill.fill(EXAMPLES[0]!.bill_text);
  const edited = await requestReview(page);
  await expect(page.getByRole('button', { name: 'Check and allow sharing' })).toBeVisible();
  await bill.fill(EXAMPLES[1]!.bill_text);
  expect(await summary(page, edited)).toMatchObject({ status: 'unavailable' });
  const preference = await requestReview(page);
  await expect(page.getByRole('button', { name: 'Check and allow sharing' })).toBeVisible();
  await page.getByRole('checkbox', { name: 'Include optional AI-assisted checks' }).check();
  expect(await summary(page, preference)).toMatchObject({ status: 'unavailable' });
  await page.getByRole('checkbox', { name: 'Include optional AI-assisted checks' }).uncheck();
  await page.getByLabel('Upload medical bill', { exact: true }).setInputFiles({ name: 'synthetic.txt', mimeType: 'text/plain', buffer: Buffer.from(EXAMPLES[0]!.bill_text) });
  await expect(page.getByRole('region', { name: 'Review bill text', exact: true })).toBeVisible();
  expect(await invoke(page, 'request_bill_review')).toMatchObject({ status: 'busy' });
  expect(posts).toBe(0);
  await expect(page.getByRole('checkbox', { name: 'I checked the dates, quantities and amounts against my document', exact: true })).not.toBeChecked();
});

test('completed caller signal does not revoke page approval; UI cancellation suppresses late results', async ({ page }) => {
  const report = await analyzeBill({ bill_text: EXAMPLES[0]!.bill_text, use_ai: false });
  let release: () => void = () => {};
  const heldResponse = new Promise<void>((resolve) => { release = resolve; });
  let requested = false;
  await page.route('**/api/analyze', async (route) => { requested = true; await heldResponse; await route.fulfill({ json: report }).catch(() => {}); });
  try {
    await page.goto('/');
    await nativeTools(page);
    await page.getByLabel('Itemized medical bill', { exact: true }).fill(EXAMPLES[0]!.bill_text);
    const id = await requestReview(page);
    await page.evaluate(() => (window as TestWindow).lastReviewCallAbort?.abort());
    await expect(page.getByRole('region', { name: 'Share a review with your assistant?' })).toBeVisible();
    await page.getByRole('button', { name: 'Check and allow sharing' }).click();
    await expect.poll(() => requested).toBe(true);
    expect(await summary(page, id)).toMatchObject({ status: 'checking' });
    await page.getByRole('button', { name: 'Cancel sharing' }).click();
    expect(await summary(page, id)).toMatchObject({ status: 'unavailable' });
    await expect(page.getByRole('region', { name: 'Checking for your assistant' })).toHaveCount(0);
    release();
    await expect(page.getByRole('button', { name: 'Check my bill', exact: true })).toBeEnabled();
    await expect(page.getByLabel('Itemized medical bill', { exact: true })).toBeFocused();
    await expect(page.locator('.results')).toHaveCount(0);
  } finally { release(); }
});

test('editing a completed unread summary and clearing a new request revoke their IDs', async ({ page }) => {
  await page.goto('/');
  await nativeTools(page);
  await page.getByRole('button', { name: /The repeat charge/ }).click();
  const id = await requestReview(page);
  await page.getByRole('button', { name: 'Check and allow sharing' }).click();
  await expect(page.getByRole('region', { name: 'Summary ready for your assistant' })).toBeVisible();
  await page.getByLabel('Itemized medical bill', { exact: true }).fill(EXAMPLES[1]!.bill_text);
  expect(await summary(page, id)).toMatchObject({ status: 'unavailable' });
  await expect(page.locator('.results')).toHaveCount(0);
  const next = await requestReview(page);
  await page.getByRole('button', { name: 'Clear all', exact: true }).click();
  expect(await summary(page, next)).toMatchObject({ status: 'unavailable' });
  await expect(page.getByLabel('Itemized medical bill', { exact: true })).toHaveValue('');
});
