import { expect, test, type Browser, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { EXAMPLES } from '../shared/examples';

const ORIGIN = 'http://127.0.0.1:3101';
const CHECKED_LABEL = 'I checked the dates, quantities and amounts against my document';
const BILL = [
  'Date | Code | Description | Units | Amount',
  '2026-08-14 | 99213 | Office visit | 1 | $180.00',
  '2026-08-14 | 99213 | Office visit | 1 | $180.00',
  'Total charges: $360.00',
].join('\n');
const PHOTO_BILL = [
  'Date Code Description Quantity Charge',
  '2026-08-14 99213 Office visit Qty 1 $180.00',
  '2026-08-14 99213 Office visit Qty 1 $180.00',
  'Total charges: $360.00',
].join('\n');

// These fixtures contain only synthetic text. Reading them goes through the real
// browser image decoder, PDF renderer and OCR worker; no recognition is mocked.
async function photograph(browser: Browser, text = PHOTO_BILL) {
  const sheet = await browser.newPage({ viewport: { width: 1300, height: 360 }, deviceScaleFactor: 1 });
  await sheet.setContent('<!doctype html><html><body><pre></pre></body></html>');
  await sheet.locator('pre').evaluate((element, value) => { element.textContent = value; }, text);
  await sheet.addStyleTag({ content: 'html,body { margin: 0; background: #fff; color: #000; } pre { margin: 0; padding: 40px; font: 32px/1.8 Arial,sans-serif; white-space: pre; }' });
  const png = await sheet.screenshot({ type: 'png' });
  const jpeg = await sheet.screenshot({ type: 'jpeg', quality: 100 });
  await sheet.close();
  return { png, jpeg, width: 1300, height: 360 };
}

function imageOnlyPdf(image: { jpeg: Buffer; width: number; height: number }): Buffer {
  const drawing = 'q 612 0 0 169.48 0 620 cm /Scan Do Q';
  const bodies = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
    Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Scan 4 0 R >> >> /Contents 5 0 R >>'),
    Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.jpeg.length} >>\nstream\n`), image.jpeg, Buffer.from('\nendstream')]),
    Buffer.from(`<< /Length ${Buffer.byteLength(drawing)} >>\nstream\n${drawing}\nendstream`),
  ];
  const chunks = [Buffer.from('%PDF-1.4\n')];
  const offsets: number[] = [];
  for (const [index, body] of bodies.entries()) {
    offsets.push(chunks.reduce((length, part) => length + part.length, 0));
    chunks.push(Buffer.from(`${index + 1} 0 obj\n`), body, Buffer.from('\nendobj\n'));
  }
  const xref = chunks.reduce((length, part) => length + part.length, 0);
  chunks.push(Buffer.from(`xref\n0 6\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`));
  return Buffer.concat(chunks);
}

async function uploadText(page: Page, text: string, field: 'bill' | 'EOB' = 'bill') {
  await page.getByLabel(field === 'bill' ? 'Upload medical bill' : 'Upload insurance EOB', { exact: true }).setInputFiles({ name: 'synthetic-page.txt', mimeType: 'text/plain', buffer: Buffer.from(text) });
  const review = page.getByRole('region', { name: `Review ${field} text`, exact: true });
  await expect(review).toBeVisible();
  return review;
}

async function expectPrivateStorage(page: Page) {
  expect(await page.context().cookies()).toEqual([]);
  expect(await page.evaluate(async () => ({ local: localStorage.length, session: sessionStorage.length, databases: (await indexedDB.databases()).map(database => database.name) }))).toEqual({ local: 0, session: 0, databases: [] });
}

test('a phone photo is read on device, corrected and confirmed before an explicit bill check', async ({ page, browser, context }) => {
  test.setTimeout(90_000);
  const image = await photograph(browser);
  await mkdir('artifacts', { recursive: true });
  await writeFile('artifacts/ocr-synthetic-bill.png', image.png);
  await writeFile('artifacts/ocr-synthetic-bill.jpg', image.jpeg);
  await page.setViewportSize({ width: 390, height: 844 });
  const requests: string[] = [];
  const posts: Record<string, unknown>[] = [];
  const errors: string[] = [];
  context.on('request', request => {
    requests.push(request.url());
    if (/\/api\/analyze\/?$/.test(new URL(request.url()).pathname) && request.method() === 'POST') posts.push(request.postDataJSON());
  });
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  expect(requests.some(url => /\/ocr\//.test(url))).toBe(false);
  const camera = page.getByLabel('Photograph medical bill', { exact: true });
  await expect(camera).toHaveAttribute('capture', 'environment');
  await expect(camera).toHaveAttribute('accept', 'image/*');
  await expect(page.getByRole('button', { name: 'Take a photo', exact: true })).toBeVisible();
  await camera.setInputFiles({ name: 'synthetic-bill.png', mimeType: 'image/png', buffer: image.png });
  const check = page.getByRole('button', { name: 'Check my bill', exact: true });
  await expect(check).toBeDisabled();
  const review = page.getByRole('region', { name: 'Review bill text', exact: true });
  await expect(review).toBeVisible({ timeout: 60_000 });
  const extracted = review.getByLabel('Text read from your bill', { exact: true });
  const recognized = await extracted.inputValue();
  expect(recognized.match(/99213/g)).toHaveLength(2);
  expect(recognized).toContain('360.00');
  await review.getByText('View original photo', { exact: true }).click();
  await expect(review.getByRole('img', { name: 'Original bill photo', exact: true })).toBeVisible();
  await expect(page.getByLabel('Itemized medical bill', { exact: true })).toHaveValue('');
  await expect(review.getByRole('button', { name: 'Use this text', exact: true })).toBeDisabled();
  expect(posts).toEqual([]);
  await review.getByRole('checkbox', { name: CHECKED_LABEL, exact: true }).check();
  await extracted.fill(BILL);
  await expect(review.getByRole('checkbox', { name: CHECKED_LABEL, exact: true })).not.toBeChecked();
  await review.getByRole('checkbox', { name: CHECKED_LABEL, exact: true }).check();
  await review.getByRole('button', { name: 'Use this text', exact: true }).click();
  await expect(review).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Take a photo', exact: true })).toBeFocused();
  await expect(page.getByLabel('Itemized medical bill', { exact: true })).toHaveValue(BILL);
  expect(posts).toEqual([]);
  await check.click();
  await expect(page.locator('.estimate-number')).toHaveText('$180.00');
  await expect(page.locator('.findings-list')).toContainText(/Lines 1 and 2/);
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({ bill_text: BILL, use_ai: false, consent: false });
  const outside = requests.filter(url => new URL(url).protocol.startsWith('http') && new URL(url).origin !== ORIGIN);
  expect(outside).toEqual([]);
  expect(requests.some(url => /\/ocr\//.test(url))).toBe(true);
  await expectPrivateStorage(page);
  expect(errors).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'artifacts/phone-photo-report.png', fullPage: true });
});

test('an image-only PDF reaches real OCR and unedited recognized text produces a report', async ({ page, browser }) => {
  test.setTimeout(90_000);
  const scan = imageOnlyPdf(await photograph(browser));
  await mkdir('artifacts', { recursive: true });
  await writeFile('artifacts/ocr-synthetic-scanned-bill.pdf', scan);
  await page.goto('/');
  await page.getByLabel('Upload medical bill', { exact: true }).setInputFiles({ name: 'synthetic-scanned-bill.pdf', mimeType: 'application/pdf', buffer: scan });
  const review = page.getByRole('region', { name: 'Review bill text', exact: true });
  await expect(review).toBeVisible({ timeout: 60_000 });
  const text = review.getByLabel('Text read from your bill', { exact: true });
  const recognized = await text.inputValue();
  expect(recognized.match(/99213/g)).toHaveLength(2);
  expect(recognized).toContain('360.00');
  await review.getByRole('checkbox', { name: CHECKED_LABEL, exact: true }).check();
  await review.getByRole('button', { name: 'Use this text', exact: true }).click();
  await expect(page.getByLabel('Itemized medical bill', { exact: true })).toHaveValue(recognized.trim());
  await page.getByRole('button', { name: 'Check my bill', exact: true }).click();
  await expect(page.locator('.estimate-number')).toHaveText('$180.00');
  await expectPrivateStorage(page);
});

test('switching a demo cannot discard a pending personal import without confirmation', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /The repeat charge/ }).click();
  const review = await uploadText(page, BILL);
  const candidate = review.getByLabel('Text read from your bill', { exact: true });
  await page.getByRole('button', { name: /The extra lab test/ }).click();
  await expect(page.getByRole('group', { name: 'Replace your entered bill?', exact: true })).toBeVisible();
  await expect(candidate).toHaveValue(BILL);
  await page.getByRole('button', { name: 'Keep my bill', exact: true }).click();
  await expect(review).toBeVisible();
  await expect(candidate).toHaveValue(BILL);
  await page.getByRole('button', { name: /The extra lab test/ }).click();
  await page.getByRole('button', { name: 'Use example', exact: true }).click();
  await expect(review).toHaveCount(0);
  await expect(page.getByLabel('Itemized medical bill', { exact: true })).toHaveValue(EXAMPLES[1]!.bill_text);
  await expect(page.getByRole('button', { name: 'Check my bill', exact: true })).toBeEnabled();
});

test('review cancellation preserves input and each accepted page explicitly adds or replaces', async ({ page }) => {
  await page.goto('/');
  const bill = page.getByLabel('Itemized medical bill', { exact: true });
  const first = '2026-08-14 | 99213 | Office visit | 1 | $180.00';
  const second = '2026-08-14 | 85025 | Complete blood count | 1 | $65.00';
  await bill.fill(first);
  let review = await uploadText(page, second);
  await expect(page.getByRole('button', { name: 'Check my bill', exact: true })).toBeDisabled();
  await expect(bill).toHaveValue(first);
  await expect(review.getByRole('radio', { name: 'Add a page', exact: true })).toBeChecked();
  await review.getByRole('button', { name: 'Cancel import', exact: true }).click();
  await expect(review).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Take a photo', exact: true })).toBeFocused();
  await expect(bill).toHaveValue(first);
  review = await uploadText(page, second);
  await review.getByRole('checkbox', { name: CHECKED_LABEL, exact: true }).check();
  await review.getByRole('button', { name: 'Add to existing text', exact: true }).click();
  await expect(bill).toHaveValue(new RegExp(`${first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+${second.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  review = await uploadText(page, BILL);
  await review.getByRole('radio', { name: 'Replace existing text', exact: true }).check();
  await review.getByRole('checkbox', { name: CHECKED_LABEL, exact: true }).check();
  await review.getByRole('button', { name: 'Use this text', exact: true }).click();
  await expect(bill).toHaveValue(BILL);
  await expectPrivateStorage(page);
});

test('cancelling a reader that is still loading preserves the bill and ignores late work', async ({ page, browser }) => {
  const image = await photograph(browser);
  let markRequested!: () => void;
  let finishAsset!: () => void;
  const requested = new Promise<void>(resolve => { markRequested = resolve; });
  const released = new Promise<void>(resolve => { finishAsset = resolve; });
  await page.route('**/ocr/worker.min.js', async route => {
    markRequested();
    await released;
    await route.abort().catch(() => {});
  });
  await page.goto('/');
  const bill = page.getByLabel('Itemized medical bill', { exact: true });
  await bill.fill(BILL);
  await page.getByLabel('Photograph medical bill', { exact: true }).setInputFiles({ name: 'cancelled-photo.png', mimeType: 'image/png', buffer: image.png });
  try {
    await requested;
    await expect(page.getByRole('button', { name: 'Check my bill', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Cancel import', exact: true }).click();
    await expect(bill).toHaveValue(BILL);
    await expect(page.getByRole('button', { name: 'Take a photo', exact: true })).toBeFocused();
    await expect(page.getByRole('button', { name: 'Check my bill', exact: true })).toBeEnabled();
  } finally {
    finishAsset();
  }
  await page.getByRole('button', { name: 'Check my bill', exact: true }).click();
  await expect(page.locator('.estimate-number')).toHaveText('$180.00');
  await expect(page.getByRole('region', { name: 'Review bill text', exact: true })).toHaveCount(0);
  await expect(bill).toHaveValue(BILL);
  await expectPrivateStorage(page);
});

test('EOB photography has the same review protection and stays separate from bill text', async ({ page, browser }) => {
  test.setTimeout(90_000);
  const eobText = 'Allowed amount: $240.00\nPatient responsibility: $40.00';
  const image = await photograph(browser, eobText);
  await page.goto('/');
  const bill = page.getByLabel('Itemized medical bill', { exact: true });
  await bill.fill(EXAMPLES[0]!.bill_text);
  await page.locator('.eob-toggle').click();
  const camera = page.getByLabel('Photograph insurance EOB', { exact: true });
  await expect(camera).toHaveAttribute('capture', 'environment');
  await expect(camera).toHaveAttribute('accept', 'image/*');
  await expect(page.getByRole('button', { name: 'Photograph EOB', exact: true })).toBeVisible();
  await camera.setInputFiles({ name: 'synthetic-eob.png', mimeType: 'image/png', buffer: image.png });
  const review = page.getByRole('region', { name: 'Review EOB text', exact: true });
  await expect(review).toBeVisible({ timeout: 60_000 });
  await expect(review.getByLabel('Text read from your EOB', { exact: true })).toHaveValue(/240.00/);
  await expect(page.getByLabel('Explanation of Benefits', { exact: true })).toHaveValue('');
  await review.getByLabel('Text read from your EOB', { exact: true }).fill(eobText);
  await review.getByRole('checkbox', { name: CHECKED_LABEL, exact: true }).check();
  await review.getByRole('button', { name: 'Use this text', exact: true }).click();
  await expect(bill).toHaveValue(EXAMPLES[0]!.bill_text);
  await page.getByRole('button', { name: 'Check my bill', exact: true }).click();
  await expect(page.locator('.estimate-number')).toHaveText('$185.00');
  await expectPrivateStorage(page);
});

test('oversized images preserve the previous input and offer a recoverable error', async ({ page }) => {
  await page.goto('/');
  const bill = page.getByLabel('Itemized medical bill', { exact: true });
  await bill.fill(BILL);
  await page.getByLabel('Upload medical bill', { exact: true }).setInputFiles({ name: 'too-large.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(15 * 1024 * 1024 + 1) });
  await expect(page.getByRole('alert')).toContainText(/15 MB|15MB/);
  await expect(bill).toHaveValue(BILL);
  await expect(page.getByRole('button', { name: 'Check my bill', exact: true })).toBeEnabled();
  await page.getByLabel('Photograph medical bill', { exact: true }).setInputFiles({ name: 'unsupported-photo.heic', mimeType: 'image/heic', buffer: Buffer.from('synthetic unsupported format') });
  await expect(page.getByRole('alert')).toContainText(/HEIC.*JPG/);
  await expect(bill).toHaveValue(BILL);
});

for (const width of [320, 390]) {
  test(`phone review at ${width}px has readable text, usable controls and no sideways scrolling`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/#checker');
    const review = await uploadText(page, BILL);
    const reviewText = review.getByLabel('Text read from your bill', { exact: true });
    expect(await reviewText.evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16);
    for (const textSize of ['100%', '200%']) {
      await page.addStyleTag({ content: `html { font-size: ${textSize}; }` });
      const bounds = await page.evaluate(() => ({ viewport: innerWidth, content: document.documentElement.scrollWidth }));
      expect(bounds.content, `${width}px at ${textSize}`).toBeLessThanOrEqual(bounds.viewport + 1);
      for (const button of await review.getByRole('button').all()) {
        const size = await button.boundingBox();
        expect(size?.height).toBeGreaterThanOrEqual(44);
      }
    }
    await page.addStyleTag({ content: 'html { font-size: 100%; }' });
    await review.screenshot({ path: `artifacts/phone-import-review-${width}.png` });
  });
}
