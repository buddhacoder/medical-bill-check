import type { AnalysisReport, AnalyzeRequest, Answer, Answers, BillState, Extraction, Finding, Question } from '../shared/types.js';
import { cents, dollars, extractBill, InputError, sumCents } from './parser.js';
import { askQuestions, getProvider } from './providers.js';
import { buildQuestions, exactDuplicate, supportedBundle } from './questions.js';
import { baseCode, CODE_HINTS, hasModifier, REFERENCE_WARNING } from './reference.js';

const formatMoney = (amount: number): string => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(amount);
const labelFor = (confidence: number): 'likely' | 'possible' => confidence >= 0.75 ? 'likely' : 'possible';

function findingConfidence(extraction: Extraction, question: Question, answer: Answer): number {
  let confidence = answer.confidence;
  if (extraction.incomplete) confidence = Math.min(confidence, 0.7);
  if (question.kind === 'duplicate_line_item' || question.kind === 'unbundling_detected') {
    const lines = question.line_indices.map(index => extraction.state.bill.line_items[index]!);
    if (lines.some(line => !line.date_of_service || hasModifier(line.code))) confidence = Math.min(confidence, 0.6);
    if (question.kind === 'duplicate_line_item' && lines[0]?.date_of_service !== lines[1]?.date_of_service) confidence = Math.min(confidence, 0.55);
    if (question.kind === 'unbundling_detected' && !supportedBundle(extraction.state, question.line_indices[0]!, question.line_indices[1]!)) confidence = Math.min(confidence, 0.6);
  }
  return confidence;
}

function severityFor(indices: number[], answers: Answers): 0 | 1 | 2 {
  const values = indices.map(index => answers[`severity_${index}`]?.value).filter((v): v is number => typeof v === 'number');
  return (values.length ? Math.min(2, Math.max(0, ...values)) : 1) as 0 | 1 | 2;
}

function semanticFinding(extraction: Extraction, question: Question, answer: Answer, answers: Answers): Finding | null {
  if (question.kind === 'charge_severity' || answer.value !== true) return null;
  const state = extraction.state; const [firstIndex, secondIndex] = question.line_indices;
  const first = state.bill.line_items[firstIndex!]!;
  const second = secondIndex === undefined ? undefined : state.bill.line_items[secondIndex];
  const confidence = findingConfidence(extraction, question, answer);
  const finding: Finding = { id: question.id, kind: question.kind, title: '', explanation: '', line_indices: question.line_indices,
    confidence, label: labelFor(confidence), severity: severityFor(question.line_indices, answers), dollar_impact_usd: null, included_in_estimate_usd: 0, question: '' };
  if (question.kind === 'duplicate_line_item' && second) {
    const confirmed = exactDuplicate(first, second);
    finding.title = 'A service may be billed twice';
    finding.explanation = `Lines ${firstIndex! + 1} and ${secondIndex! + 1} look similar. ${confirmed ? 'The date, description, units and amounts match.' : 'The available details do not establish an exact duplicate.'} Separate visits, providers or repeat services may explain the charges.`;
    finding.dollar_impact_usd = confirmed ? Math.max(0, second.amount_usd) : null;
    finding.question = `Lines ${firstIndex! + 1} and ${secondIndex! + 1} both list ${second.code ?? second.description}${second.date_of_service ? ` on ${second.date_of_service}` : ' without a clear service date'}. Can you confirm these were separate services rather than a duplicate?`;
  } else if (question.kind === 'unbundling_detected' && second) {
    finding.title = 'A component may already be included';
    finding.explanation = `The illustrative reference lists ${second.code ?? 'this service'} within ${first.code ?? 'the other service'}. Separate specimens, repeat testing, dates, modifiers or a credit reversing the panel may justify the component charge; your insurer’s actual rules must be checked.`;
    finding.dollar_impact_usd = supportedBundle(state, firstIndex!, secondIndex!) ? Math.max(0, second.amount_usd) : null;
    finding.question = `Line ${secondIndex! + 1} charges ${formatMoney(second.amount_usd)} for ${second.code ?? second.description}; is that already included in line ${firstIndex! + 1} (${first.code ?? first.description}), or was a separate test or modifier documented?`;
  } else if (question.kind === 'quantity_looks_wrong') {
    finding.title = 'The quantity needs a closer look';
    finding.explanation = `Line ${firstIndex! + 1} lists ${first.units} units for “${first.description}”. Billing units can represent time, dosage, supplies or repeat services. No dollar correction can be inferred from units alone.`;
    finding.question = `What does each of the ${first.units} units on line ${firstIndex! + 1} represent, and can you confirm the quantity against the service record?`;
  } else if (question.kind === 'description_code_mismatch') {
    const hint = CODE_HINTS[baseCode(first.code) ?? ''];
    finding.title = 'The code and description may not match';
    finding.explanation = `Line ${firstIndex! + 1} pairs ${first.code ?? 'an unclear code'} with “${first.description}”.${hint ? ` Our limited reference associates this code with ${hint.name}.` : ''} This may be a description or coding issue; it does not establish upcoding or wrongdoing.`;
    finding.question = `Can you verify the code ${first.code ?? 'shown'} and description on line ${firstIndex! + 1} against the service record, and explain or correct any mismatch?`;
  }
  return finding;
}

/** Pure composition: all thresholds, money, estimate allocation and prose routing are deterministic. */
export function composeReport(extraction: Extraction, questions: Question[], answers: Answers, provider: AnalysisReport['provider']): AnalysisReport {
  const state = extraction.state; const warnings = [...extraction.warnings, REFERENCE_WARNING];
  const findings = questions.flatMap(question => {
    const answer = answers[question.id];
    if (!answer) { warnings.push('Some semantic checks returned no result. Their absence is not evidence that the bill is correct.'); return []; }
    const result = semanticFinding(extraction, question, answer, answers);
    return result ? [result] : [];
  });
  if (provider === 'local') warnings.push('Built-in checks look for matching charges, arithmetic differences and a few known code patterns. They cannot fully review coding, medical necessity, quantities or insurer rules. Confidence scores are estimates from these checks, not measured chances that a charge is wrong.');
  else warnings.push('AI confidence is a model judgment, not a guarantee or a calibrated probability of a billing error.');
  if (questions.some(q => q.kind !== 'charge_severity' && (answers[q.id]?.confidence ?? 0) < 0.5)) warnings.push('Some checks had insufficient evidence. No finding does not mean no error; verify dates, units, codes and the EOB yourself.');

  const lineSum = sumCents(state.bill.line_items); const total = cents(state.bill.total_usd);
  if (extraction.total_source === 'stated' && !extraction.incomplete && lineSum !== total) {
    const difference = total - lineSum;
    findings.push({ id: 'math_error', kind: 'math_error', title: 'The line amounts and stated total differ',
      explanation: `Parsed line amounts add to ${formatMoney(dollars(lineSum))}; the stated total is ${formatMoney(state.bill.total_usd)}. This is an arithmetic discrepancy in the supplied text; missing pages, adjustments or parsing errors can explain it. It is excluded from the overcharge estimate.`,
      line_indices: state.bill.line_items.map((_, index) => index), confidence: 1, label: 'likely', severity: 1,
      dollar_impact_usd: dollars(Math.abs(difference)), included_in_estimate_usd: 0,
      question: `The listed line amounts add to ${formatMoney(dollars(lineSum))}, but total charges are ${formatMoney(state.bill.total_usd)}. Can you provide the missing item, adjustment or corrected total?` });
  }
  const allowed = state.eob?.allowed_amount_usd;
  const aboveAllowed = allowed === null || allowed === undefined ? 0 : Math.max(0, total - cents(allowed));
  if (allowed !== null && allowed !== undefined) {
    warnings.push('The EOB allowance is treated as one claim-wide amount. Charges above it may be normal contractual adjustments, not money you owe. Confirm the EOB covers this entire bill; the estimate is not your patient responsibility or a promised refund.');
    state.bill.line_items.forEach((item, index) => {
      const excess = cents(item.amount_usd) - cents(allowed);
      if (excess <= 0) return;
      findings.push({ id: `allowed_line_${index}`, kind: 'exceeds_allowed_amount', title: 'One line exceeds the claim-wide allowance',
        explanation: `Line ${index + 1} charges ${formatMoney(item.amount_usd)}, above the entire claim allowance of ${formatMoney(allowed)}. No line-specific allowance was supplied. This arithmetic comparison does not establish a patient overcharge and adds no separate dollars to the estimate.`,
        line_indices: [index], confidence: extraction.incomplete ? 0.7 : 1, label: extraction.incomplete ? 'possible' : 'likely', severity: 1,
        dollar_impact_usd: dollars(excess), included_in_estimate_usd: 0,
        question: `Line ${index + 1} alone exceeds the EOB’s full-claim allowance of ${formatMoney(allowed)}. Does this EOB cover the same services, and which contractual adjustment applies?` });
    });
    if (aboveAllowed > 0) findings.push({ id: 'allowed_total', kind: 'exceeds_allowed_amount', title: 'Total charges exceed the EOB allowance',
      explanation: `Charges of ${formatMoney(state.bill.total_usd)} exceed the claim-wide allowed amount of ${formatMoney(allowed)} by ${formatMoney(dollars(aboveAllowed))}. This often represents an insurer-negotiated adjustment. The confidence badge refers to this arithmetic comparison, not to whether you were overcharged.`,
      line_indices: [], confidence: extraction.incomplete ? 0.7 : 1, label: extraction.incomplete ? 'possible' : 'likely', severity: 1,
      dollar_impact_usd: dollars(aboveAllowed), included_in_estimate_usd: 0,
      question: `The bill is ${formatMoney(dollars(aboveAllowed))} above the EOB allowance. Has the contractual adjustment been applied, and what is my final patient responsibility${state.eob?.patient_responsibility_usd !== null && state.eob?.patient_responsibility_usd !== undefined ? ` compared with the EOB’s ${formatMoney(state.eob.patient_responsibility_usd)}` : ''}?` });
  }

  let duplicate = 0; let unbundled = 0; let uniqueSuspicious = 0;
  const countedLines = new Set<number>(); const candidateContributions = new Map<string, number>();
  // A matching reversal may already resolve the apparent error. Allocate each credit once.
  const creditBalances = state.bill.line_items.map(item => Math.max(0, -cents(item.amount_usd)));
  const adjustedAmounts = new Map<number, number>();
  function uncreditedAmount(index: number): number {
    const existing = adjustedAmounts.get(index);
    if (existing !== undefined) return existing;
    const item = state.bill.line_items[index]!;
    let remaining = Math.max(0, cents(item.amount_usd));
    for (let creditIndex = 0; creditIndex < creditBalances.length && remaining > 0; creditIndex++) {
      const credit = state.bill.line_items[creditIndex]!;
      if (creditBalances[creditIndex]! <= 0 || !baseCode(item.code) || baseCode(credit.code) !== baseCode(item.code) || !item.date_of_service || credit.date_of_service !== item.date_of_service) continue;
      const offset = Math.min(remaining, creditBalances[creditIndex]!);
      remaining -= offset; creditBalances[creditIndex]! -= offset;
      if (offset > 0) warnings.push('A credit with the same code and service date may already offset a flagged charge. Matching credit dollars were subtracted from the estimate; ask the billing office to confirm which charge the credit resolves.');
    }
    adjustedAmounts.set(index, remaining);
    return remaining;
  }
  for (const finding of findings) {
    if (finding.confidence < 0.75 || extraction.incomplete) continue;
    const [firstIndex, secondIndex] = finding.line_indices;
    if (firstIndex === undefined || secondIndex === undefined) continue;
    const second = state.bill.line_items[secondIndex]!;
    let eligible = 0;
    if (finding.kind === 'duplicate_line_item' && exactDuplicate(state.bill.line_items[firstIndex]!, second)) {
      eligible = uncreditedAmount(secondIndex); duplicate += eligible;
    } else if (finding.kind === 'unbundling_detected' && supportedBundle(state, firstIndex, secondIndex)) {
      eligible = uncreditedAmount(secondIndex); unbundled += eligible;
    }
    if (adjustedAmounts.has(secondIndex) && eligible < Math.max(0, cents(second.amount_usd))) {
      finding.dollar_impact_usd = dollars(eligible);
      finding.explanation += ' A matching credit may already resolve all or part of this charge; its dollars have been subtracted from this finding’s impact.';
    }
    if (eligible > 0 && !countedLines.has(secondIndex)) { countedLines.add(secondIndex); uniqueSuspicious += eligible; candidateContributions.set(finding.id, eligible); }
  }
  const eligibleAboveAllowed = extraction.incomplete ? 0 : aboveAllowed;
  const netCap = Math.max(0, Math.min(total, lineSum));
  const estimate = Math.min(netCap, Math.max(uniqueSuspicious, eligibleAboveAllowed));
  const overlapRemoved = Math.max(0, duplicate + unbundled + eligibleAboveAllowed - estimate);
  let remaining = estimate;
  for (const finding of findings) {
    const allocation = Math.min(remaining, candidateContributions.get(finding.id) ?? 0);
    finding.included_in_estimate_usd = dollars(allocation); remaining -= allocation;
  }
  const totalFinding = findings.find(finding => finding.id === 'allowed_total');
  if (totalFinding) totalFinding.included_in_estimate_usd = dollars(remaining);
  if (extraction.incomplete) warnings.push('The estimate is held at $0 because extraction is incomplete; this means “not yet estimable,” not “no overcharge.” Correct the parsed input and check again.');
  findings.sort((a, b) => (b.dollar_impact_usd ?? -1) - (a.dollar_impact_usd ?? -1) || b.confidence - a.confidence);
  return { state, findings, estimated_overcharge_usd: dollars(estimate), estimate_ready: !extraction.incomplete,
    estimate: { duplicate_usd: dollars(duplicate), unbundled_usd: dollars(unbundled), above_allowed_usd: dollars(eligibleAboveAllowed), overlap_removed_usd: dollars(overlapRemoved),
      explanation: 'Start with extra exact-match duplicate rows and supported same-date component charges, subtracting matching same-code/date credits. Count each row once, then use the larger of those dollars or the claim-wide billed-above-allowed difference. This removes overlapping dollars and is capped at the positive net bill and parsed-line total, including credits. Quantity, description/code and total-math concerns add no dollars. This is a review estimate, not your out-of-pocket savings.' },
    warnings: [...new Set(warnings)], provider, extraction_method: extraction.method, total_source: extraction.total_source,
    checks_run: ['duplicate_line_item', 'unbundling_detected', 'quantity_looks_wrong', 'description_code_mismatch', 'charge_severity', 'exceeds_allowed_amount', 'math_error'], answers };
}

export async function analyzeBill(request: AnalyzeRequest): Promise<AnalysisReport> {
  if (request.use_ai && !request.consent) throw new InputError('Confirm AI processing consent, or turn off AI assistance.');
  const provider = request.use_ai ? getProvider() : 'local';
  const extraction = await extractBill(request.bill_text, request.eob_text, request.use_ai === true);
  const questions = buildQuestions(extraction.state);
  const answers = await askQuestions(extraction.state, questions, provider);
  return composeReport(extraction, questions, answers, provider);
}
