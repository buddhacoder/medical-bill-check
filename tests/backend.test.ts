import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXAMPLES } from '../shared/examples.js';
import type { Answers, BillState, Extraction, Question } from '../shared/types.js';
import { analyzeBill, composeReport } from '../server/analysis.js';
import { extractBill, MAX_LINE_ITEMS } from '../server/parser.js';
import { askQuestions, getProvider, MAX_QUESTIONS, ProviderError } from '../server/providers.js';
import { buildQuestions, localAnswer } from '../server/questions.js';
import { BUNDLED_CODES } from '../server/reference.js';

const header = 'Date | Code | Description | Units | Amount';
const row = (amount = '100.00', description = 'Office visit', code = '99213', date = '2026-08-14', units = 1) => `${date} | ${code} | ${description} | ${units} | $${amount}`;
const bill = (rows: string[], total?: string) => [header, ...rows, ...(total ? [`Total charges: $${total}`] : [])].join('\n');
const extractionOf = (state: BillState): Extraction => ({ state, warnings: [], total_source: 'stated', incomplete: false, method: 'local' });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('local parsing and deterministic calculation', () => {
  it('runs all three examples without credentials and reconciles overlapping dollars', async () => {
    const reports = await Promise.all(EXAMPLES.map(example => analyzeBill({ ...example, use_ai: false })));
    expect(reports[0]!.estimated_overcharge_usd).toBe(185);
    expect(reports[0]!.estimate).toMatchObject({ duplicate_usd: 180, above_allowed_usd: 185, overlap_removed_usd: 180 });
    expect(reports[0]!.findings.reduce((sum, item) => sum + item.included_in_estimate_usd, 0)).toBe(185);
    expect(reports[1]!.estimated_overcharge_usd).toBe(35);
    expect(reports[1]!.findings.map(f => f.kind)).toContain('math_error');
    expect(reports[2]!.estimated_overcharge_usd).toBe(0);
    expect(reports[2]!.findings.map(f => f.kind)).toEqual(expect.arrayContaining(['quantity_looks_wrong', 'description_code_mismatch']));
    expect(reports.every(report => report.provider === 'local')).toBe(true);
  });

  it('counts n-1 rows for three identical charges, not every possible pair', async () => {
    const report = await analyzeBill({ bill_text: bill([row(), row(), row()], '300.00') });
    expect(report.estimate.duplicate_usd).toBe(200);
    expect(report.estimated_overcharge_usd).toBe(200);
    expect(report.findings.filter(f => f.kind === 'duplicate_line_item')).toHaveLength(2);
  });

  it('finds later exact duplicates when the first same-code row differs', async () => {
    const report = await analyzeBill({ bill_text: bill([row('90.00', 'Established visit'), row(), row()], '290.00') });
    expect(report.estimate.duplicate_usd).toBe(100);
    expect(report.findings.find(f => f.id === 'duplicate_1_2')?.included_in_estimate_usd).toBe(100);
  });

  it('asks about the same description/date under different codes without estimating an unconfirmed duplicate', async () => {
    const report = await analyzeBill({ bill_text: bill([row(), row('100.00', 'Office visit', '99214')], '200.00') });
    expect(report.findings.some(f => f.kind === 'duplicate_line_item')).toBe(true);
    expect(report.estimate.duplicate_usd).toBe(0);
  });

  it('treats amount as extended line total and uses exact cents arithmetic', async () => {
    const report = await analyzeBill({ bill_text: bill([row('0.10', 'Supply A', '-', '2026-08-14', 3), row('0.20', 'Supply B', '-')], '0.30') });
    expect(report.state.bill.total_usd).toBe(0.3);
    expect(report.findings.some(f => f.kind === 'math_error')).toBe(false);
  });

  it('preserves credits, excludes them from overcharges and caps the estimate to net charges', async () => {
    const report = await analyzeBill({ bill_text: bill([row(), row(), row(), row('-150.00', 'Credit adjustment', '-')], '150.00') });
    expect(report.state.bill.line_items[3]!.amount_usd).toBe(-150);
    expect(report.findings.some(f => f.kind === 'math_error')).toBe(false);
    expect(report.estimated_overcharge_usd).toBe(150);
    expect(report.estimate.overlap_removed_usd).toBe(50);
  });

  it('subtracts complete and partial same-code/date reversals from suspicious charge dollars', async () => {
    for (const [credit, expected] of [['-180.00', 0], ['-60.00', 120]] as const) {
      const total = credit === '-180.00' ? '280.00' : '400.00';
      const report = await analyzeBill({ bill_text: bill([row('180.00'), row('180.00'), row(credit, 'Office visit reversal'), row('100.00', 'Blood count', '85025')], total) });
      expect(report.estimated_overcharge_usd).toBe(expected);
      expect(report.estimate.duplicate_usd).toBe(expected);
      expect(report.warnings.join(' ')).toContain('credit');
    }
  });

  it('does not estimate a bundled component when the parent panel has a matching credit', async () => {
    const report = await analyzeBill({ bill_text: bill([row('160.00', 'Metabolic panel', '80053'), row('35.00', 'Glucose', '82947'), row('-160.00', 'Panel reversal', '80053')], '35.00') });
    expect(report.estimated_overcharge_usd).toBe(0);
    expect(report.findings.find(f => f.kind === 'unbundling_detected')?.label).toBe('possible');
  });

  it('reads EOB values directly after their labels, including a one-line pasted summary', async () => {
    const report = await analyzeBill({ bill_text: bill([row('180.00')], '180.00'), eob_text: 'Allowed amount: $140.00 Patient responsibility: $20.00' });
    expect(report.state.eob).toEqual({ allowed_amount_usd: 140, patient_responsibility_usd: 20 });
    expect(report.estimate.above_allowed_usd).toBe(40);
    const ambiguous = await extractBill(bill([row()], '100.00'), 'Allowed amount: $40.00\nAllowed amount: $60.00');
    expect(ambiguous.state.eob!.allowed_amount_usd).toBeNull();
  });

  it('never treats a total due as total charges', async () => {
    const report = await analyzeBill({ bill_text: `${bill([row('180.00')])}\nTotal due: $40.00\nTotal insurance payments: $140.00` });
    expect(report.state.bill.total_usd).toBe(180);
    expect(report.total_source).toBe('calculated');
    expect(report.findings.some(f => f.kind === 'math_error')).toBe(false);
  });

  it('uses a calculated total only as display fallback and suppresses an unavailable math check', async () => {
    const report = await analyzeBill({ bill_text: bill([row('75.10'), row('75.10')]) });
    expect(report.total_source).toBe('calculated');
    expect(report.state.bill.total_usd).toBe(150.2);
    expect(report.findings.some(f => f.kind === 'math_error')).toBe(false);
  });

  it('marks skipped and ambiguous rows incomplete without asserting math errors or an estimate', async () => {
    const report = await analyzeBill({ bill_text: `${bill([row(), row()])}\nUnreadable charge $???\nTotal charges: $450.00` });
    expect(report.estimated_overcharge_usd).toBe(0);
    expect(report.findings.some(f => f.kind === 'math_error')).toBe(false);
    expect(report.findings.filter(f => f.kind === 'duplicate_line_item').every(f => f.label === 'possible')).toBe(true);
    expect(report.warnings.join(' ')).toContain('incomplete');
  });

  it('handles CSV, tabs and ordinary dated lines including dollar commas', async () => {
    const csv = await extractBill('Date,Code,Description,Units,Amount\n08/14/2026,99213,"Office visit, established",1,"$1,200.00"\nTotal charges: $1,200.00');
    expect(csv.state.bill.line_items[0]).toMatchObject({ amount_usd: 1200, date_of_service: '2026-08-14', description: 'Office visit, established' });
    expect(csv.incomplete).toBe(false);
    const tab = await extractBill('Date\tCode\tDescription\tUnits\tAmount\n2026-08-14\t99213\tOffice visit\t1\t$100.00\nTotal: $100.00');
    expect(tab.state.bill.line_items[0]!.code).toBe('99213');
    const plain = await extractBill('08/14/2026 99213 Office visit units: 1 $180.00\nTotal charges: $180.00');
    expect(plain.state.bill.line_items[0]).toMatchObject({ units: 1, amount_usd: 180, description: 'Office visit' });
    expect(plain.incomplete).toBe(false);
  });

  it('preserves modifiers, treats missing dates cautiously and avoids different-date unbundling', async () => {
    const modified = await analyzeBill({ bill_text: bill([row('160.00', 'Comprehensive metabolic panel', '80053'), row('35.00', 'Glucose', '82947-91')], '195.00') });
    expect(modified.state.bill.line_items[1]!.code).toBe('82947-91');
    expect(modified.findings.find(f => f.kind === 'unbundling_detected')?.label).toBe('possible');
    expect(modified.estimated_overcharge_usd).toBe(0);
    const dated = await analyzeBill({ bill_text: bill([row('160.00', 'Comprehensive metabolic panel', '80053'), row('35.00', 'Glucose', '82947', '2026-08-15')], '195.00') });
    expect(dated.findings.some(f => f.kind === 'unbundling_detected')).toBe(false);
    const missing = await analyzeBill({ bill_text: bill([row('100.00', 'Office visit', '99213', '-'), row('100.00', 'Office visit', '99213', '-')], '200.00') });
    expect(missing.estimated_overcharge_usd).toBe(0);
    expect(missing.findings[0]!.label).toBe('possible');
  });

  it('preserves a separate modifier column or common plain-text modifier instead of estimating unbundling', async () => {
    const report = await analyzeBill({ bill_text: 'Date | Code | Modifier | Description | Units | Amount\n2026-08-14 | 80053 | - | Metabolic panel | 1 | $160.00\n2026-08-14 | 82947 | 91 | Glucose | 1 | $35.00\nTotal charges: $ 195.00' });
    expect(report.state.bill.line_items[1]!.code).toBe('82947-91');
    expect(report.total_source).toBe('stated');
    expect(report.estimated_overcharge_usd).toBe(0);
    const plain = await extractBill('08/14/2026 82947 91 Glucose units: 1 $35.00\nTotal: $35.00');
    expect(plain.state.bill.line_items[0]!.code).toBe('82947-91');
  });

  it('prefers a same-date unmodified bundling parent over an earlier unclear one', () => {
    const state: BillState = { bill: { line_items: [
      { code: '80053', description: 'CMP', units: 1, amount_usd: 100, date_of_service: null },
      { code: '80053', description: 'CMP', units: 1, amount_usd: 100, date_of_service: '2026-08-14' },
      { code: '82947', description: 'Glucose', units: 1, amount_usd: 30, date_of_service: '2026-08-14' },
    ], total_usd: 230 }, eob: null, reference: { bundled_codes: BUNDLED_CODES } };
    expect(buildQuestions(state).find(q => q.kind === 'unbundling_detected')!.line_indices).toEqual([1, 2]);
  });

  it('does not count repeated bundled components or line-vs-allowance comparisons twice', async () => {
    const report = await analyzeBill({ bill_text: bill([row('160.00', 'Metabolic panel', '80053'), row('35.00', 'Glucose', '82947'), row('35.00', 'Glucose', '82947')], '230.00'), eob_text: 'Allowed amount: $100.00\nPatient responsibility: $20.00' });
    expect(report.estimated_overcharge_usd).toBe(130);
    expect(report.estimate).toMatchObject({ duplicate_usd: 35, unbundled_usd: 70, above_allowed_usd: 130, overlap_removed_usd: 105 });
    expect(report.findings.filter(f => f.id.startsWith('allowed_line_')).every(f => f.included_in_estimate_usd === 0)).toBe(true);
    expect(report.findings.reduce((sum, f) => sum + f.included_in_estimate_usd, 0)).toBe(130);
  });

  it('uses the exact .75 confidence boundary and never includes semantic-only guesses', async () => {
    const extraction = await extractBill(bill([row(), row()], '200.00'));
    const questions = buildQuestions(extraction.state);
    const answers: Answers = Object.fromEntries(questions.map(q => [q.id, localAnswer(extraction.state, q)]));
    answers.duplicate_0_1 = { value: true, confidence: 0.749 };
    expect(composeReport(extraction, questions, answers, 'openai').estimated_overcharge_usd).toBe(0);
    answers.duplicate_0_1.confidence = 0.75;
    const accepted = composeReport(extraction, questions, answers, 'openai');
    expect(accepted.estimated_overcharge_usd).toBe(100);
    expect(accepted.findings[0]!.label).toBe('likely');
  });

  it('rejects excessive lines and keeps maximum valid question fanout bounded', async () => {
    await expect(extractBill(bill(Array.from({ length: MAX_LINE_ITEMS + 1 }, () => row()), '4100.00'))).rejects.toMatchObject({ name: 'BillInputError' });
    const extraction = await extractBill(bill(Array.from({ length: MAX_LINE_ITEMS }, (_, i) => i === 0 ? row('100.00', 'Panel', '80053') : row('100.00', 'Glucose', '82947')), '4000.00'));
    expect(buildQuestions(extraction.state).length).toBeLessThanOrEqual(MAX_QUESTIONS);
  });

  it('returns actionable input errors and does not invoke remote services in local mode', async () => {
    const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock); vi.stubEnv('OPENAI_API_KEY', 'test-key');
    await expect(extractBill('not an itemized bill')).rejects.toMatchObject({ name: 'BillInputError' });
    await analyzeBill({ bill_text: EXAMPLES[0]!.bill_text, use_ai: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('provider contracts using mocked synthetic input only', () => {
  const state: BillState = { bill: { line_items: [{ code: '99213', description: 'Office visit', units: 1, amount_usd: 100, date_of_service: '2026-08-14' }], total_usd: 100 }, eob: null, reference: { bundled_codes: {} } };
  const question: Question = { id: 'quantity_0', kind: 'quantity_looks_wrong', line_indices: [0], instructions: 'Are the units implausible?', answer_type: 'boolean' };
  const completion = (value: unknown) => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value), refusal: null } }] }), { status: 200 });

  it('prefers TypeSafe when configured, otherwise OpenAI, otherwise local', () => {
    vi.stubEnv('OPENAI_API_KEY', ''); vi.stubEnv('TYPESAFE_API_KEY', ''); expect(getProvider()).toBe('local');
    vi.stubEnv('OPENAI_API_KEY', 'test'); expect(getProvider()).toBe('openai');
    vi.stubEnv('TYPESAFE_API_KEY', 'test'); expect(getProvider()).toBe('typesafe');
  });

  it('uses strict OpenAI JSON schema, store:false and identical state for parallel questions', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'synthetic-test-key');
    const fetchMock = vi.fn().mockImplementation(async () => completion({ value: false, confidence: 0.9 })); vi.stubGlobal('fetch', fetchMock);
    const answers = await askQuestions(state, [question, { ...question, id: 'quantity_1' }], 'openai');
    expect(answers.quantity_0).toEqual({ value: false, confidence: 0.9 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url, options] of fetchMock.mock.calls) {
      expect(url).toBe('https://api.openai.com/v1/chat/completions');
      const body = JSON.parse(options.body);
      expect(body.store).toBe(false);
      expect(body.response_format.json_schema.strict).toBe(true);
      expect(body.response_format.json_schema.schema.additionalProperties).toBe(false);
      expect(JSON.parse(body.messages[1].content)).toEqual(state);
    }
  });

  it('uses the documented TypeSafe Choice/Score request and preserves uncertainty', async () => {
    vi.stubEnv('TYPESAFE_API_KEY', 'synthetic-test-key');
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ answers: {
      quantity_0: { type: 'choice', choice: 'true', confidence: 0.61, probabilities: { true: 0.8, false: 0.2 } },
      severity_0: { type: 'score', score: 1.7, confidence: 0.66, probabilities: { '0': 0, '1': 0.3, '2': 0.7 } },
    } }), { status: 200 })); vi.stubGlobal('fetch', fetchMock);
    const answers = await askQuestions(state, [question, { ...question, id: 'severity_0', kind: 'charge_severity', answer_type: 'severity' }], 'typesafe');
    expect(answers).toEqual({ quantity_0: { value: true, confidence: 0.61 }, severity_0: { value: 2, confidence: 0.66 } });
    const [url, options] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.typesafe.ai/v1/systemone');
    const body = JSON.parse(options.body); expect(body.state).toEqual(state);
    expect(body.questions.quantity_0.type).toBe('choice'); expect(body.questions.severity_0.criteria).toHaveLength(3);
  });

  it('uses exactly one extraction request for bill and EOB then derives missing total in code', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'synthetic-test-key');
    const fetchMock = vi.fn().mockResolvedValue(completion({ bill: { ...state.bill, total_usd: null }, eob: { allowed_amount_usd: 80, patient_responsibility_usd: 10 }, has_unparsed_lines: false })); vi.stubGlobal('fetch', fetchMock);
    const extraction = await extractBill('synthetic bill', 'synthetic EOB', true);
    expect(fetchMock).toHaveBeenCalledTimes(1); expect(extraction.method).toBe('openai'); expect(extraction.total_source).toBe('calculated');
    expect(extraction.state.bill.total_usd).toBe(100);
    expect(JSON.parse(JSON.parse(fetchMock.mock.calls[0]![1].body).messages[1].content)).toEqual({ bill_text: 'synthetic bill', eob_text: 'synthetic EOB' });
  });

  it('rejects malformed confidence or provider failures without retaining upstream detail or silently falling back', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'synthetic-test-key');
    const fetchMock = vi.fn().mockResolvedValue(completion({ value: true, confidence: 9 })); vi.stubGlobal('fetch', fetchMock);
    await expect(askQuestions(state, [question], 'openai')).rejects.toBeInstanceOf(ProviderError);
    fetchMock.mockResolvedValue(new Response('PRIVATE RAW BILL TEXT', { status: 429 }));
    await expect(askQuestions(state, [question], 'openai')).rejects.toThrow('The AI service could not complete this check.');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects invalid extraction dates, amount shapes and extra answer keys', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'synthetic-test-key');
    const fetchMock = vi.fn().mockResolvedValue(completion({ bill: { ...state.bill, line_items: [{ ...state.bill.line_items[0], date_of_service: '2026-02-30' }] }, eob: null, has_unparsed_lines: false })); vi.stubGlobal('fetch', fetchMock);
    await expect(extractBill('synthetic bill', '', true)).rejects.toBeInstanceOf(ProviderError);
    fetchMock.mockResolvedValue(completion({ value: false, confidence: 0.9, money: 1000 }));
    await expect(askQuestions(state, [question], 'openai')).rejects.toBeInstanceOf(ProviderError);
  });
});
