import type { Answer, BillState, LineItem, Question } from '../shared/types.js';
import { baseCode, CODE_HINTS, hasModifier } from './reference.js';

export const normalizeDescription = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '');

export function exactDuplicate(a: LineItem, b: LineItem): boolean {
  return Boolean(a.date_of_service && a.date_of_service === b.date_of_service && a.code === b.code && !hasModifier(a.code) &&
    normalizeDescription(a.description) === normalizeDescription(b.description) && a.units === b.units && a.amount_usd === b.amount_usd && a.amount_usd > 0);
}

export function supportedBundle(state: BillState, parentIndex: number, childIndex: number): boolean {
  const parent = state.bill.line_items[parentIndex]!; const child = state.bill.line_items[childIndex]!;
  const parentCode = baseCode(parent.code); const childCode = baseCode(child.code);
  // A panel credit can mean the component was billed as a replacement. Until the
  // actual adjustment linkage is known, no component dollars are estimated.
  const parentHasCredit = parentCode && parent.date_of_service && state.bill.line_items.some(line => line.amount_usd < 0 && baseCode(line.code) === parentCode && line.date_of_service === parent.date_of_service);
  return Boolean(!parentHasCredit && parentCode && childCode && state.reference.bundled_codes[parentCode]?.includes(childCode) &&
    parent.date_of_service && parent.date_of_service === child.date_of_service && !hasModifier(parent.code) && !hasModifier(child.code) && parent.amount_usd > 0 && child.amount_usd > 0);
}

/** Candidate generation bounds pair questions to O(n), avoiding all-pairs API cost. */
export function buildQuestions(state: BillState): Question[] {
  const questions: Question[] = [];
  const duplicateAnchors = new Map<string, number>();
  const exactAnchors = new Map<string, number>();
  const descriptionAnchors = new Map<string, number>();
  const items = state.bill.line_items;
  items.forEach((item, index) => {
    if (item.amount_usd <= 0) return;
    const identity = baseCode(item.code) ?? normalizeDescription(item.description);
    const key = `${identity}|${item.date_of_service ?? 'unknown'}`;
    const exactKey = `${key}|${item.code}|${normalizeDescription(item.description)}|${item.units}|${item.amount_usd}`;
    const descriptionKey = `${normalizeDescription(item.description)}|${item.date_of_service ?? 'unknown'}`;
    const anchor = exactAnchors.get(exactKey) ?? descriptionAnchors.get(descriptionKey) ?? duplicateAnchors.get(key);
    if (!exactAnchors.has(exactKey)) exactAnchors.set(exactKey, index);
    if (!descriptionAnchors.has(descriptionKey)) descriptionAnchors.set(descriptionKey, index);
    if (anchor === undefined) duplicateAnchors.set(key, index);
    else questions.push({ id: `duplicate_${anchor}_${index}`, kind: 'duplicate_line_item', line_indices: [anchor, index], answer_type: 'boolean',
      instructions: `Do bill.line_items[${anchor}] and bill.line_items[${index}] describe the same service on the same date, suggesting a possible duplicate? Check description, codes, modifiers, units, amounts and date. Same code alone is insufficient. Different dates, legitimate separate visits, repeats, specimens or modifiers can explain separate billing. Missing dates or context lowers confidence. Consider only these two rows.` });
  });
  items.forEach((child, childIndex) => {
    const childCode = baseCode(child.code);
    if (!childCode || child.amount_usd <= 0) return;
    const supportedParent = items.findIndex((_, index) => index !== childIndex && supportedBundle(state, index, childIndex));
    const parentIndex = supportedParent >= 0 ? supportedParent : items.findIndex((parent, index) => {
      const parentCode = baseCode(parent.code);
      return index !== childIndex && parent.amount_usd > 0 && parentCode && state.reference.bundled_codes[parentCode]?.includes(childCode) &&
        (!parent.date_of_service || !child.date_of_service || parent.date_of_service === child.date_of_service);
    });
    if (parentIndex >= 0) questions.push({ id: `bundle_${parentIndex}_${childIndex}`, kind: 'unbundling_detected', line_indices: [parentIndex, childIndex], answer_type: 'boolean',
      instructions: `Is bill.line_items[${childIndex}] potentially included in bill.line_items[${parentIndex}] according ONLY to reference.bundled_codes? The reference is illustrative, not an authoritative payer edit. Separate dates, specimens, repeat tests and modifiers may justify separate charges. Missing dates or modifiers lower confidence. Consider only these two rows.` });
  });
  items.forEach((item, index) => {
    questions.push({ id: `quantity_${index}`, kind: 'quantity_looks_wrong', line_indices: [index], answer_type: 'boolean',
      instructions: `Is the units value in bill.line_items[${index}] implausible for the described service? Use clinical billing common sense only to identify a question for review. Units may mean time, drug dose, supplies, repeat tests or legitimate multiple services. Do not infer an error from a large number alone. Consider only this row; do not calculate dollars.` });
    questions.push({ id: `mismatch_${index}`, kind: 'description_code_mismatch', line_indices: [index], answer_type: 'boolean',
      instructions: `Does the description in bill.line_items[${index}] clearly conflict with what its code normally represents? Missing, unfamiliar or ambiguous codes should produce false with low confidence; they are not evidence of upcoding. This is a possible description/code mismatch, never a claim of fraud. Consider only this row.` });
    questions.push({ id: `severity_${index}`, kind: 'charge_severity', line_indices: [index], answer_type: 'severity',
      instructions: `Rate the significance of a potential billing error on bill.line_items[${index}] using the full structured state, independently of all other answers. Return 0 for no supported concern, 1 for a limited concern worth checking, or 2 for a substantial concern worth prompt review. This is qualitative, never a dollar amount or clinical severity.` });
  });
  return questions;
}

/** Honest no-key heuristic mode; low confidence means this is not a completed semantic review. */
export function localAnswer(state: BillState, question: Question): Answer {
  const first = state.bill.line_items[question.line_indices[0]!]!;
  const second = state.bill.line_items[question.line_indices[1] ?? -1];
  if (question.kind === 'duplicate_line_item' && second) {
    if (exactDuplicate(first, second)) return { value: true, confidence: first.code ? 0.88 : 0.78 };
    const descriptionSame = normalizeDescription(first.description) === normalizeDescription(second.description);
    const codeSame = baseCode(first.code) && baseCode(first.code) === baseCode(second.code);
    return { value: Boolean(descriptionSame || codeSame), confidence: 0.55 };
  }
  if (question.kind === 'unbundling_detected') return { value: true, confidence: supportedBundle(state, question.line_indices[0]!, question.line_indices[1]!) ? 0.8 : 0.55 };
  const code = baseCode(first.code); const hint = code ? CODE_HINTS[code] : undefined;
  if (question.kind === 'quantity_looks_wrong') {
    const officeVisit = /^9921[2345]$/.test(code ?? '') || /office visit|established patient visit/i.test(first.description);
    if (first.amount_usd > 0 && officeVisit && first.units > 1) return { value: true, confidence: first.units > 3 ? 0.84 : 0.65 };
    return { value: false, confidence: 0.35 };
  }
  if (question.kind === 'description_code_mismatch') {
    const mismatch = hint && hint.conflicts.test(first.description) && !hint.matches.test(first.description);
    return { value: Boolean(mismatch), confidence: mismatch ? 0.82 : hint ? 0.65 : 0.25 };
  }
  return { value: first.amount_usd <= 0 ? 0 : first.units > 3 && /^9921[2345]$/.test(code ?? '') ? 2 : 1, confidence: 0.6 };
}
