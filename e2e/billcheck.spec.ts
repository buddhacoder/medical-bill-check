import { test, expect, type Page } from '@playwright/test';
import { EXAMPLES } from '../shared/examples';
import { DISCLAIMER, type AnalysisReport } from '../shared/types';

async function checkExample(page: Page, name: string) {
  await page.getByRole('button', { name: new RegExp(name) }).click();
  const confirm = page.getByRole('button', { name: 'Use example', exact: true });
  if (await confirm.isVisible()) await confirm.click();
  await page.getByRole('button', { name: 'Check my bill', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Your medical bill review' })).toBeVisible();
}

async function acceptBillImport(page: Page) {
  const review = page.getByRole('region', { name: 'Review bill text', exact: true });
  await expect(review).toBeVisible();
  await review.getByRole('checkbox', { name: 'I checked the dates, quantities and amounts against my document', exact: true }).check();
  await review.getByRole('button', { name: 'Use this text', exact: true }).click();
}

function textPdf(lines: string[]): Buffer {
  const encoded = lines.map((line, index) => `1 0 0 1 36 ${760 - index * 18} Tm (${line.replace(/[\\()]/g, '\\$&')}) Tj`).join('\n');
  const stream = `BT /F1 9 Tf\n${encoded}\nET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n'; const offsets = [0];
  objects.forEach((body, index) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf);
}

test('desktop bill-to-report flow shows reconciled estimate, questions and reset', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Check your medical bill for/ })).toBeVisible();
  await expect(page.getByText('It is not medical, legal, or billing advice', { exact: false })).toBeVisible();
  await page.screenshot({ path: 'artifacts/billcheck-desktop.png', fullPage: true });
  await checkExample(page, 'The repeat charge');
  await expect(page.locator('.estimate-number')).toHaveText('$185.00');
  await expect(page.locator('.finding')).toHaveCount(2);
  await page.getByText('How this estimate adds up', { exact: false }).click();
  await expect(page.locator('.estimate-breakdown')).toContainText('−$180.00');
  await expect(page.getByRole('button', { name: 'Copy all questions' })).toBeVisible();
  await page.getByText('Review the extracted bill', { exact: false }).click();
  await expect(page.getByRole('table')).toContainText('99213');
  await expect(page.getByRole('table')).toContainText('$425.00');
  await page.screenshot({ path: 'artifacts/billcheck-report.png', fullPage: true });
  await page.getByRole('button', { name: 'Start over' }).click();
  await expect(page.getByLabel('Itemized medical bill', { exact: true })).toHaveValue('');
  await expect(page.getByLabel('Itemized medical bill', { exact: true })).toBeFocused();
  await expect(page.locator('.results')).toHaveCount(0);
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
  expect(errors).toEqual([]);
});

test('other examples find lab arithmetic and uncertain service details', async ({ page }) => {
  await page.goto('/');
  await checkExample(page, 'The extra lab test');
  await expect(page.locator('.estimate-number')).toHaveText('$35.00');
  await expect(page.locator('.finding')).toHaveCount(2);
  await checkExample(page, 'The unusual quantity');
  await expect(page.locator('.estimate-number')).toHaveText('$0.00');
  await expect(page.locator('.findings-list')).toContainText('12');
  await expect(page.locator('.findings-list')).toContainText('71046');
  await expect(page.locator('.unpriced-note')).toContainText('$0 does not mean the bill is correct.');
  await expect(page.getByRole('heading', { name: 'No discrepancies flagged by these checks.' })).toHaveCount(0);
});

test('uploads text and actual PDF locally before checking', async ({ page }) => {
  await page.goto('/');
  const input = page.getByLabel('Upload medical bill', { exact: true });
  await input.setInputFiles({ name: 'synthetic.txt', mimeType: 'text/plain', buffer: Buffer.from(EXAMPLES[0]!.bill_text) });
  await acceptBillImport(page);
  await expect(page.getByLabel('Itemized medical bill', { exact: true })).toContainText('99213');
  await page.getByRole('button', { name: 'Check my bill', exact: true }).click();
  await expect(page.locator('.estimate-number')).toHaveText('$180.00');
  await page.getByRole('button', { name: 'Start over' }).click();
  await input.setInputFiles({ name: 'synthetic.pdf', mimeType: 'application/pdf', buffer: textPdf([
    'Date | Code | Description | Units | Amount',
    '2026-08-14 | 99213 | Office visit | 1 | $180.00',
    '2026-08-14 | 99213 | Office visit | 1 | $180.00',
    'Total charges: $360.00',
  ]) });
  await acceptBillImport(page);
  await expect(page.getByLabel('Itemized medical bill', { exact: true })).toContainText('Total charges: $360.00');
  await page.getByRole('button', { name: 'Check my bill', exact: true }).click();
  await expect(page.locator('.estimate-number')).toHaveText('$180.00');
});

test('empty and unparseable input give actionable errors; edits clear stale results', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Check my bill', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Add the itemized bill');
  await expect(page.getByLabel('Itemized medical bill', { exact: true })).toBeFocused();
  await expect(page.getByLabel('Itemized medical bill', { exact: true })).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('Itemized medical bill', { exact: true })).toHaveAttribute('aria-describedby', 'bill-help form-error');
  await page.getByLabel('Itemized medical bill', { exact: true }).fill('An unreadable bill without any itemized charges');
  await expect(page.getByLabel('Itemized medical bill', { exact: true })).not.toHaveAttribute('aria-invalid', 'true');
  await page.getByRole('button', { name: 'Check my bill', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByLabel('Itemized medical bill', { exact: true })).not.toHaveAttribute('aria-invalid', 'true');
  await checkExample(page, 'The repeat charge');
  await page.getByLabel('Itemized medical bill', { exact: true }).fill(EXAMPLES[1]!.bill_text);
  await expect(page.locator('.results')).toHaveCount(0);
});

test('unsupported files and damaged images show clear guidance', async ({ page }) => {
  await page.goto('/');
  const input = page.getByLabel('Upload medical bill', { exact: true });
  await input.setInputFiles({ name: 'document.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from('not-a-bill') });
  await expect(page.getByRole('alert')).toContainText(/supported|TXT|PDF|format/i);
  await input.setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from('not-a-bill') });
  await expect(page.getByRole('alert')).toContainText(/image|photo|read|open/i);
  await expect(page.getByLabel('Itemized medical bill', { exact: true })).toHaveValue('');
});

test('mobile entry and report stay within the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.screenshot({ path: 'artifacts/billcheck-mobile.png', fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await checkExample(page, 'The repeat charge');
  await expect(page.locator('.estimate-number')).toHaveText('$185.00');
  await page.screenshot({ path: 'artifacts/billcheck-mobile-report.png', fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(page.getByRole('button', { name: 'Start over' })).toBeVisible();
});

test('AI is optional and requires the visible opt-in before its request', async ({ page, request }) => {
  const example = EXAMPLES[0]!;
  const response = await request.post('/api/analyze', { data: { bill_text: example.bill_text, eob_text: example.eob_text } });
  const report = await response.json();
  await page.route('**/api/config', route => route.fulfill({ json: { provider: 'typesafe', ai_available: true, extraction_provider: 'openai', max_text_length: 20000, max_line_items: 40 } }));
  const requests: Record<string, unknown>[] = [];
  await page.route('**/api/analyze', route => { requests.push(route.request().postDataJSON()); return route.fulfill({ json: report }); });
  await page.goto('/');
  const optIn = page.getByLabel('Include optional AI-assisted checks');
  await expect(optIn).not.toBeChecked();
  await checkExample(page, 'The repeat charge');
  expect(requests[0]).toMatchObject({ use_ai: false, consent: false });
  await expect(page.getByText(/OpenAI for extraction and TypeSafe for structured checks/)).toBeVisible();
  await optIn.check();
  await page.getByRole('button', { name: 'Check my bill', exact: true }).click();
  await expect(page.locator('.results')).toBeVisible();
  expect(requests[1]).toMatchObject({ use_ai: true, consent: true });
});

test('partial bills escalate visibly instead of implying a clean zero-dollar result', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Itemized medical bill', { exact: true }).fill([
    'Date | Code | Description | Units | Amount',
    '- | 99213 | Office visit | 1 | $180.00',
    '- | 99213 | Office visit | 1 | $180.00',
    'Total charges: $360.00',
  ].join('\n'));
  await page.getByRole('button', { name: 'Check my bill', exact: true }).click();
  await expect(page.locator('.estimate-number')).toHaveText('Not yet estimated');
  await expect(page.getByText('Needs your review', { exact: false })).toBeVisible();
  await expect(page.locator('.confidence-badge')).toContainText('Possible');
});

test('incomplete reports with no findings direct users to the extracted bill', async ({ page, request }) => {
  const example = EXAMPLES[0]!;
  const response = await request.post('/api/analyze', { data: { bill_text: example.bill_text, eob_text: example.eob_text } });
  const report = await response.json() as AnalysisReport;
  report.estimate_ready = false;
  report.findings = [];
  report.warnings = ['Some bill details could not be read reliably.'];
  await page.route('**/api/analyze', route => route.fulfill({ json: report }));
  await page.goto('/');
  await checkExample(page, 'The repeat charge');

  await expect(page.locator('.estimate-number')).toHaveText('Not yet estimated');
  await expect(page.locator('.estimate-breakdown')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'More details needed to finish this review.' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No discrepancies flagged by these checks.' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Copy all questions' })).toHaveCount(0);
  await expect(page.getByRole('table')).toBeVisible();
  const extractedSummary = page.locator('summary').filter({ hasText: 'Review the extracted bill' });
  await extractedSummary.click();
  await expect(page.getByRole('table')).not.toBeVisible();
  await page.getByRole('button', { name: 'Review extracted lines', exact: true }).click();
  await expect(extractedSummary).toBeFocused();
  await expect(page.getByRole('table')).toBeVisible();
});

test('oversized EOB validation opens and focuses only the affected field', async ({ page }) => {
  await page.goto('/');
  const exampleButton = page.getByRole('button', { name: /The repeat charge/ });
  await exampleButton.click();
  await expect(exampleButton).toHaveAttribute('aria-pressed', 'true');
  await expect(exampleButton).toBeFocused();
  const eobInput = page.getByLabel('Explanation of Benefits', { exact: true });
  await eobInput.fill('x'.repeat(20001));
  await page.locator('.eob-toggle').click();
  await page.getByRole('button', { name: 'Check my bill', exact: true }).click();

  await expect(eobInput).toBeVisible();
  await expect(eobInput).toBeFocused();
  await expect(eobInput).toHaveAttribute('aria-invalid', 'true');
  await expect(eobInput).toHaveAttribute('aria-describedby', 'form-error');
  await expect(page.getByLabel('Itemized medical bill', { exact: true })).not.toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('alert')).toContainText('under 20,000 characters');
  await page.getByRole('button', { name: 'Clear all', exact: true }).click();
  await expect(page.getByLabel('Itemized medical bill', { exact: true })).toBeFocused();
});

test('a zero with no findings stays distinct from issues that cannot be priced', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.no-eob-note')).toContainText('No EOB? You can still check this bill.');
  const bill = page.getByLabel('Itemized medical bill', { exact: true });
  await bill.fill('2026-08-14 | 99213 | Established patient office visit | 1 | $180.00\nTotal charges: $180.00');
  await page.getByRole('button', { name: 'Check my bill', exact: true }).click();
  await expect(page.locator('.estimate-number')).toHaveText('$0.00');
  await expect(page.getByRole('heading', { name: 'No discrepancies flagged by these checks.' })).toBeVisible();
  await expect(page.locator('.unpriced-note')).toHaveCount(0);
  await expect(page.locator('.results')).toContainText(/no insurance allowance comparison/i);

  await bill.fill('2026-08-14 | 99213 | Established patient office visit | 1 | $180.00\nTotal charges: $200.00');
  await page.getByRole('button', { name: 'Check my bill', exact: true }).click();
  await expect(page.locator('.estimate-number')).toHaveText('$0.00');
  await expect(page.locator('.finding')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'The line amounts and stated total differ' })).toBeVisible();
  await expect(page.locator('.finding-amount')).toContainText('$20.00');
  await expect(page.locator('.unpriced-note')).toContainText('$0 does not mean the bill is correct.');
  await page.getByText('Preview what gets copied', { exact: true }).click();
  await expect(page.locator('.call-sheet')).toContainText('$0 does not mean the bill is correct.');
  await expect(page.locator('.call-sheet')).toContainText('$20.00');

  await bill.fill([
    '2026-08-14 | 99213 | Established patient office visit | 1 | $180.00',
    '2026-08-14 | 99213 | Established patient office visit | 1 | $180.00',
    '2026-08-21 | 99213 | Established patient office visit | 12 | $2160.00',
    'Total charges: $2520.00',
  ].join('\n'));
  await page.getByRole('button', { name: 'Check my bill', exact: true }).click();
  await expect(page.locator('.estimate-number')).toHaveText('$180.00');
  await expect(page.locator('.unpriced-note')).toContainText(/not included|excluded/i);
});

test('report distinguishes comparison confidence and EOB missing amounts from actual zero', async ({ page }) => {
  await page.goto('/');
  await checkExample(page, 'The repeat charge');
  const comparison = page.locator('.amount-comparison');
  await expect(comparison).toBeVisible();
  await expect(comparison).toContainText('Bill total');
  await expect(comparison).toContainText('$425.00');
  await expect(comparison).toContainText('EOB allowed amount');
  await expect(comparison).toContainText('$240.00');
  await expect(comparison).toContainText('EOB patient responsibility');
  await expect(comparison).toContainText('$40.00');
  await expect(page.locator('.confidence-help')).toContainText(/assessment/i);
  await expect(page.locator('.confidence-help')).toContainText(/not.*proof/i);
  const allowanceFinding = page.locator('.finding').filter({ has: page.getByRole('heading', { name: 'Total charges exceed the EOB allowance' }) });
  await expect(allowanceFinding.locator('.confidence-badge')).toContainText('Number comparison');
  const duplicateFinding = page.locator('.finding').filter({ has: page.getByRole('heading', { name: 'A service may be billed twice' }) });
  await expect(duplicateFinding.locator('.confidence-badge')).toContainText('% check confidence');

  const eob = page.getByLabel('Explanation of Benefits', { exact: true });
  await eob.fill('Patient responsibility: $0.00');
  await page.getByRole('button', { name: 'Check my bill', exact: true }).click();
  await expect(comparison.locator('div').filter({ has: page.getByText('EOB allowed amount', { exact: true }) })).toContainText('Not found');
  await expect(comparison.locator('div').filter({ has: page.getByText('EOB patient responsibility', { exact: true }) })).toContainText('$0.00');
  await eob.fill('Allowed amount: $0.00');
  await page.getByRole('button', { name: 'Check my bill', exact: true }).click();
  await expect(comparison.locator('div').filter({ has: page.getByText('EOB allowed amount', { exact: true }) })).toContainText('$0.00');
  await expect(comparison.locator('div').filter({ has: page.getByText('EOB patient responsibility', { exact: true }) })).toContainText('Not found');
});

test('edit details keeps source text and report until a real edit, then reruns the check', async ({ page }) => {
  await page.goto('/');
  await checkExample(page, 'The repeat charge');
  const bill = page.getByLabel('Itemized medical bill', { exact: true });
  await page.getByRole('button', { name: 'Edit bill details', exact: true }).click();
  await expect(bill).toBeFocused();
  await expect(bill).toHaveValue(EXAMPLES[0]!.bill_text);
  await expect(page.locator('.estimate-number')).toHaveText('$185.00');
  await bill.fill('2026-08-14 | 99213 | Established patient office visit | 1 | $180.00\nTotal charges: $180.00');
  await expect(page.locator('.results')).toHaveCount(0);
  await page.getByRole('button', { name: 'Check my bill', exact: true }).click();
  await expect(page.locator('.estimate-number')).toHaveText('$0.00');
  await expect(page.getByRole('heading', { name: 'No discrepancies flagged by these checks.' })).toBeVisible();
});

test('the copied call sheet matches its preview and retains context and limitations', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => {
      (window as Window & { copiedBillCheckText?: string }).copiedBillCheckText = text;
    } } });
  });
  await page.goto('/');
  await checkExample(page, 'The repeat charge');
  await page.getByText('Preview what gets copied', { exact: true }).click();
  const callSheet = page.locator('.call-sheet');
  await expect(callSheet).toBeVisible();
  await expect(callSheet).toContainText('Medical Bill Checker review questions');
  await expect(callSheet).toContainText('$425.00');
  await expect(callSheet).toContainText('$240.00');
  await expect(callSheet).toContainText('$40.00');
  await expect(callSheet).toContainText(/not guaranteed savings|not.*amount you owe/i);
  await expect(callSheet).toContainText(/Lines 1 and 2/);
  await expect(callSheet).toContainText(/Likely/);
  await expect(callSheet).toContainText(DISCLAIMER);
  await page.getByRole('button', { name: 'Copy all questions', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Copied', exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as Window & { copiedBillCheckText?: string }).copiedBillCheckText)).toBe(await callSheet.textContent());
  await expect(page.getByRole('button', { name: 'Copy all questions', exact: true })).toBeVisible();
  await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error('Clipboard permission unavailable'); }; });
  await page.getByRole('button', { name: 'Copy all questions', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: /preview below/i })).toBeVisible();
  await expect(callSheet).toBeVisible();
});

test('photo controls precede upload and failed replacements preserve bill and EOB text', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Take a photo', exact: true })).toBeVisible();
  const bill = page.getByLabel('Itemized medical bill', { exact: true });
  await bill.fill(EXAMPLES[0]!.bill_text);
  await page.getByLabel('Upload medical bill', { exact: true }).setInputFiles({ name: 'replacement.pdf', mimeType: 'application/pdf', buffer: Buffer.from('damaged PDF') });
  await expect(page.getByRole('alert')).toContainText('Your previous bill text is still in the form.');
  await expect(bill).toHaveValue(EXAMPLES[0]!.bill_text);
  await page.locator('.eob-toggle').click();
  const eob = page.getByLabel('Explanation of Benefits', { exact: true });
  await eob.fill(EXAMPLES[0]!.eob_text);
  await page.getByLabel('Upload insurance EOB', { exact: true }).setInputFiles({ name: 'replacement.pdf', mimeType: 'application/pdf', buffer: Buffer.from('damaged PDF') });
  await expect(page.getByRole('alert').filter({ hasText: 'Your previous EOB text is still in the form.' })).toBeVisible();
  await expect(eob).toHaveValue(EXAMPLES[0]!.eob_text);
});

test('examples preserve entered details until confirmed and untouched demos switch directly', async ({ page }) => {
  await page.goto('/');
  const bill = page.getByLabel('Itemized medical bill', { exact: true });
  await bill.fill(EXAMPLES[0]!.bill_text);
  await page.locator('.eob-toggle').click();
  const eob = page.getByLabel('Explanation of Benefits', { exact: true });
  await eob.fill(EXAMPLES[0]!.eob_text);
  await page.getByRole('button', { name: 'Check my bill', exact: true }).click();
  await expect(page.locator('.estimate-number')).toHaveText('$185.00');
  await page.getByRole('button', { name: /The extra lab test/ }).click();
  await expect(page.locator('.example-confirm')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Keep my bill', exact: true })).toBeFocused();
  await expect(bill).toHaveValue(EXAMPLES[0]!.bill_text);
  await expect(eob).toHaveValue(EXAMPLES[0]!.eob_text);
  await expect(page.locator('.estimate-number')).toHaveText('$185.00');
  await page.getByRole('button', { name: 'Keep my bill', exact: true }).click();
  await expect(page.locator('.example-confirm')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /The extra lab test/ })).toBeFocused();
  await expect(bill).toHaveValue(EXAMPLES[0]!.bill_text);
  await expect(eob).toHaveValue(EXAMPLES[0]!.eob_text);
  await page.getByRole('button', { name: /The extra lab test/ }).click();
  await page.getByRole('button', { name: 'Use example', exact: true }).click();
  await expect(page.getByRole('button', { name: /The extra lab test/ })).toBeFocused();
  await expect(bill).toHaveValue(EXAMPLES[1]!.bill_text);
  await expect(page.locator('.results')).toHaveCount(0);
  await page.getByRole('button', { name: /The unusual quantity/ }).click();
  await expect(page.locator('.example-confirm')).toHaveCount(0);
  await expect(bill).toHaveValue(EXAMPLES[2]!.bill_text);
});

test('320px layout and enlarged root text keep the report and copy controls within the page', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto('/');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await checkExample(page, 'The repeat charge');
  await page.getByText('Preview what gets copied', { exact: true }).click();
  await page.getByText('Review the extracted bill', { exact: false }).click();
  await expect(page.locator('.extracted-mobile')).toBeVisible();
  await expect(page.locator('.extracted-mobile')).toContainText('99213');
  await expect(page.getByRole('table')).not.toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  const enlargedLayout = await page.evaluate(() => ({
    width: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    overflowing: [...document.querySelectorAll<HTMLElement>('body *')].filter(element => element.getBoundingClientRect().right > window.innerWidth + 1).slice(0, 15).map(element => ({ tag: element.tagName, className: element.className, right: element.getBoundingClientRect().right })),
  }));
  expect(enlargedLayout.scrollWidth, JSON.stringify(enlargedLayout)).toBeLessThanOrEqual(enlargedLayout.width);
  await expect(page.getByRole('button', { name: 'Edit bill details', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy all questions', exact: true })).toBeVisible();
});
