import { z } from 'zod';
import type { Extraction, LineItem } from '../shared/types.js';
import { BUNDLED_CODES } from './reference.js';
import { openAIObject, ProviderError } from './providers.js';

export const MAX_TEXT_LENGTH = 20_000;
export const MAX_LINE_ITEMS = 40;
const MAX_MONEY = 40_000_000;
const moneySchema = z.number().finite().min(-MAX_MONEY).max(MAX_MONEY);
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}).nullable();
export const lineSchema = z.strictObject({
  code: z.string().min(1).max(40).nullable(), description: z.string().min(1).max(500),
  units: z.number().finite().positive().max(100_000), amount_usd: moneySchema, date_of_service: dateSchema,
});
const extractionSchema = z.strictObject({
  bill: z.strictObject({ line_items: z.array(lineSchema).min(1).max(MAX_LINE_ITEMS), total_usd: moneySchema.nullable() }),
  eob: z.strictObject({ allowed_amount_usd: moneySchema.nonnegative().nullable(), patient_responsibility_usd: moneySchema.nonnegative().nullable() }).nullable(),
  has_unparsed_lines: z.boolean(),
});

export class InputError extends Error {
  readonly status = 422;
  constructor(message: string) { super(message); this.name = 'BillInputError'; }
}

export const cents = (amount: number): number => Math.round((amount + Math.sign(amount) * Number.EPSILON) * 100);
export const dollars = (amount: number): number => amount / 100;
export const sumCents = (items: LineItem[]): number => items.reduce((sum, item) => sum + cents(item.amount_usd), 0);

function parseMoney(raw: string): number | null {
  let value = raw.trim().replace(/USD/gi, '').replace(/[$,\s]/g, '');
  const negative = /^\(.*\)$/.test(value) || /CR$/i.test(value);
  value = value.replace(/[()]/g, '').replace(/CR$/i, '');
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(value)) return null;
  const number = Number(value) * (negative ? -1 : 1);
  return Number.isFinite(number) && Math.abs(number) <= MAX_MONEY ? dollars(cents(number)) : null;
}

export function normalizeDate(raw: string): string | null {
  const match = raw.trim().match(/^(?:(\d{4})[-/](\d{1,2})[-/](\d{1,2})|(\d{1,2})[/-](\d{1,2})[/-](\d{4}))$/);
  if (!match) return null;
  const normalized = `${match[1] ?? match[6]}-${(match[2] ?? match[4])!.padStart(2, '0')}-${(match[3] ?? match[5])!.padStart(2, '0')}`;
  return dateSchema.safeParse(normalized).success ? normalized : null;
}

function splitCells(line: string): string[] | null {
  const delimiter = line.includes('|') ? '|' : line.includes('\t') ? '\t' : line.includes(',') ? ',' : null;
  if (!delimiter) return null;
  const cells: string[] = []; let current = ''; let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i]!;
    if (char === '"') {
      if (quoted && line[i + 1] === '"') { current += '"'; i++; } else quoted = !quoted;
    } else if (char === delimiter && !quoted) { cells.push(current.trim()); current = ''; }
    else current += char;
  }
  cells.push(current.trim());
  return cells.length >= 3 ? cells : null;
}

type Header = { date?: number; code?: number; modifier?: number; description?: number; units?: number; amount?: number };
function readHeader(cells: string[]): Header | null {
  const header: Header = {};
  cells.forEach((cell, index) => {
    if (/^(?:date|date of service|service date|dos)$/i.test(cell)) header.date = index;
    else if (/^(?:code|cpt|hcpcs|cpt code|procedure code)$/i.test(cell)) header.code = index;
    else if (/^(?:modifier|modifiers|mod)$/i.test(cell)) header.modifier = index;
    else if (/^(?:description|service|procedure|service description)$/i.test(cell)) header.description = index;
    else if (/^(?:units|qty|quantity)$/i.test(cell)) header.units = index;
    else if (/^(?:amount|amount usd|charge|charges|line total|amount_usd)$/i.test(cell)) header.amount = index;
  });
  return header.description !== undefined && header.amount !== undefined ? header : null;
}

function safeCode(raw: string | undefined): string | null {
  if (!raw || /^(?:-|—|n\/?a|none|null)$/i.test(raw.trim())) return null;
  const candidate = raw.trim().replace(/^(?:CPT|HCPCS)[:\s]+/i, '').toUpperCase();
  return /^(?:\d{5}|[A-Z]\d{4})(?:[- :]?[A-Z0-9]{2}){0,3}$/.test(candidate) ? candidate.replace(/\s+/g, '-') : null;
}

function parseTable(cells: string[], header: Header | null): { item: LineItem | null; uncertain: boolean } {
  let h = header;
  if (!h) {
    const dateIndex = cells.findIndex(cell => normalizeDate(cell) !== null);
    const codeIndex = cells.findIndex(cell => safeCode(cell) !== null);
    const amountIndex = cells.length - 1;
    const unitsIndex = amountIndex - 1;
    const hasUnits = unitsIndex >= 1 && /^\d+(?:\.\d+)?$/.test(cells[unitsIndex]!);
    const descriptionIndex = cells.findIndex((cell, index) => index !== dateIndex && index !== codeIndex && index !== amountIndex && (!hasUnits || index !== unitsIndex) && /[a-z]/i.test(cell));
    if (descriptionIndex < 0) return { item: null, uncertain: true };
    h = { description: descriptionIndex, amount: amountIndex, ...(dateIndex >= 0 ? { date: dateIndex } : {}), ...(codeIndex >= 0 ? { code: codeIndex } : {}), ...(hasUnits ? { units: unitsIndex } : {}) };
  }
  const amount = parseMoney(cells[h.amount!] ?? '');
  const rawUnits = h.units === undefined ? '' : cells[h.units] ?? '';
  const units = rawUnits === '' || rawUnits === '-' ? 1 : Number(rawUnits);
  const date = h.date === undefined ? null : normalizeDate(cells[h.date] ?? '');
  const description = cells[h.description!] ?? '';
  const modifier = h.modifier === undefined ? '' : (cells[h.modifier] ?? '').trim();
  const rawCode = (h.code === undefined ? '' : cells[h.code] ?? '') + (modifier && !/^(-|—|n\/?a)$/i.test(modifier) ? `-${modifier.replace(/[ ,]+/g, '-')}` : '');
  const code = safeCode(rawCode);
  const item = lineSchema.safeParse({ code, description, units, amount_usd: amount, date_of_service: date });
  const uncertain = h.units === undefined || !rawUnits || (h.date !== undefined && !date) || Boolean(rawCode && !code && !/^(-|—|n\/?a)$/i.test(rawCode));
  return { item: item.success ? item.data : null, uncertain };
}

function parsePlain(line: string): { item: LineItem | null; uncertain: boolean } {
  const money = line.match(/(?:\(?-?\$?\s*\d[\d,]*\.\d{2}\)?(?:\s*CR)?|-?\$\s*\d[\d,]*|(?:^|\s)-?\d+)\s*$/i);
  if (!money || money.index === undefined) return { item: null, uncertain: true };
  const amount = parseMoney(money[0]);
  let rest = line.slice(0, money.index).trim();
  const dateToken = rest.match(/\b(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[/-]\d{1,2}[/-]\d{4})\b/);
  const date = dateToken ? normalizeDate(dateToken[0]) : null;
  if (dateToken) rest = rest.replace(dateToken[0], ' ').trim();
  const codeToken = rest.match(/\b(?:\d{5}|[A-Z]\d{4})(?:[-:][A-Z0-9]{2}){0,3}(?:\s+(?:25|26|59|76|77|91|TC|RT|LT|QW|XE|XP|XS|XU))?\b/i);
  const code = codeToken ? safeCode(codeToken[0]) : null;
  if (codeToken) rest = rest.replace(codeToken[0], ' ').trim();
  const explicitUnits = rest.match(/\b(?:units?|qty|quantity)\s*:?\s*(\d+(?:\.\d+)?)\b/i) ?? rest.match(/\bx\s*(\d+(?:\.\d+)?)\b/i);
  const trailingUnits = rest.match(/\s+(\d+(?:\.\d+)?)$/);
  const unitsToken = explicitUnits ?? trailingUnits;
  const units = unitsToken ? Number(unitsToken[1]) : 1;
  if (unitsToken) rest = rest.replace(unitsToken[0], '').trim();
  const description = rest.replace(/^[\s:|-]+|[\s:|-]+$/g, '');
  if (!/[A-Za-z]/.test(description)) return { item: null, uncertain: true };
  const item = lineSchema.safeParse({ code, description, units, amount_usd: amount, date_of_service: date });
  return { item: item.success ? item.data : null, uncertain: !unitsToken || Boolean(dateToken && !date) };
}

function lastMoney(line: string): number | null {
  const match = line.match(/\(?-?\$?\s*\d[\d,]*(?:\.\d{1,2})?\)?(?:\s*CR)?\s*$/i);
  return match ? parseMoney(match[0]) : null;
}

function eobField(text: string, label: RegExp): number | null {
  const matcher = new RegExp(label.source, `${label.flags.replace('g', '')}g`);
  const values: number[] = [];
  for (const match of text.matchAll(matcher)) {
    const following = text.slice(match.index! + match[0].length);
    const amount = following.match(/^[\t :|=]*(-?\$?[\t ]*\d[\d,]*(?:\.\d{1,2})?)(?=\s|$|[;|])/);
    const value = amount ? parseMoney(amount[1]!) : null;
    if (value !== null && value >= 0) values.push(value);
  }
  return values.length === 1 ? values[0]! : null;
}

function parseLocal(billText: string, eobText: string): Extraction {
  const items: LineItem[] = []; const warnings: string[] = [];
  let header: Header | null = null; let total: number | null = null; let incomplete = false; let uncertain = false;
  const totals: number[] = [];
  for (const raw of billText.split(/\r?\n/)) {
    const line = raw.replace(/\u00a0/g, ' ').trim();
    if (!line) continue;
    if (/^(?:grand\s+)?total(?:\s+(?:charges?|billed|amount))?\s*[:|,\t]?\s*\$?\s*-?\d/i.test(line) || /^amount\s+billed\s*[:|,\t]?\s*\$?\s*-?\d/i.test(line)) {
      const amount = lastMoney(line); if (amount !== null) totals.push(amount); else incomplete = true; continue;
    }
    // Balances and payments are summaries, not line-item charges or bill totals.
    if (/^(?:subtotal|total\s+(?:due|balance|payments?|insurance|patient)|balance|amount due|patient balance|insurance paid|payment received|account|patient|invoice|statement|page|synthetic|thank you|provider|address|phone)\b/i.test(line)) continue;
    const cells = splitCells(line);
    const foundHeader = cells ? readHeader(cells) : null;
    if (foundHeader) { header = foundHeader; continue; }
    if (/^(?:date\s+code|date of service\s+)/i.test(line)) continue;
    const parsed = cells ? parseTable(cells, header) : parsePlain(line);
    if (parsed.item) { items.push(parsed.item); uncertain ||= parsed.uncertain; }
    else if (/\$|\d[.,]\d{2}\b|\b\d{5}\b|\b\d{1,2}\/\d{1,2}\//.test(line)) incomplete = true;
    if (items.length > MAX_LINE_ITEMS) throw new InputError(`Please review at most ${MAX_LINE_ITEMS} line items at a time.`);
  }
  if (items.length === 0) throw new InputError('No readable line items were found. Paste a service description and amount on each line, or use one of the examples.');
  if (totals.length === 1 || (totals.length > 1 && totals.every(v => v === totals[0]))) total = totals[0]!;
  else if (totals.length > 1) { incomplete = true; warnings.push('Multiple different totals were found. The displayed total is calculated from parsed rows; verify the correct bill total.'); }
  if (total === null) warnings.push('No single stated total was found. The displayed total is the sum of parsed line amounts, so a total-math check is unavailable.');
  if (uncertain) { incomplete = true; warnings.push('Some dates, codes or units were unclear. Missing units were provisionally read as 1. Please verify the parsed rows; affected findings need review.'); }
  if (incomplete) warnings.push('Extraction may be incomplete. Some rows or fields could not be read confidently; verify the parsed items before relying on this report.');
  if (items.some(item => !item.date_of_service)) warnings.push('One or more service dates are missing. Repeat or bundled services without dates cannot be treated as confirmed duplicate charges.');
  const eob = eobText.trim() ? { allowed_amount_usd: eobField(eobText, /\ballowed\s+(?:amount|charges?)\b/i), patient_responsibility_usd: eobField(eobText, /\b(?:patient\s+responsibility|you\s+owe|patient\s+balance)\b/i) } : null;
  if (eob && eob.allowed_amount_usd === null) warnings.push('A single EOB allowed amount could not be read. Add a line such as “Allowed amount: $240.00” for the same claim.');
  return { state: { bill: { line_items: items, total_usd: total ?? dollars(sumCents(items)) }, eob, reference: { bundled_codes: structuredClone(BUNDLED_CODES) } }, warnings, total_source: total === null ? 'calculated' : 'stated', incomplete, method: 'local' };
}

const nullableNumber = { type: ['number', 'null'] };
const extractionJSONSchema = {
  type: 'object', additionalProperties: false, required: ['bill', 'eob', 'has_unparsed_lines'],
  properties: {
    bill: { type: 'object', additionalProperties: false, required: ['line_items', 'total_usd'], properties: {
      line_items: { type: 'array', minItems: 1, maxItems: MAX_LINE_ITEMS, items: { type: 'object', additionalProperties: false,
        required: ['code', 'description', 'units', 'amount_usd', 'date_of_service'], properties: {
          code: { type: ['string', 'null'] }, description: { type: 'string' }, units: { type: 'number' }, amount_usd: { type: 'number' }, date_of_service: { type: ['string', 'null'] },
        } } }, total_usd: nullableNumber,
    } },
    eob: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['allowed_amount_usd', 'patient_responsibility_usd'], properties: { allowed_amount_usd: nullableNumber, patient_responsibility_usd: nullableNumber } }] },
    has_unparsed_lines: { type: 'boolean' },
  },
};

/** One combined extraction call; calculations and trusted reference injection happen in code. */
export async function extractBill(billText: string, eobText = '', useAI = false): Promise<Extraction> {
  if (!billText.trim() || billText.length > MAX_TEXT_LENGTH || eobText.length > MAX_TEXT_LENGTH) throw new InputError(`Paste a bill and keep each text field under ${MAX_TEXT_LENGTH.toLocaleString()} characters.`);
  if (!useAI || !process.env.OPENAI_API_KEY?.trim()) return parseLocal(billText, eobText);
  const raw = await openAIObject('billcheck_extraction', extractionJSONSchema,
    'Extract only source-stated medical bill line items and optional EOB fields. Keep original row order, descriptions and code modifiers. amount_usd is the extended line amount, never unit price multiplied by units. Preserve negative credits. Normalize explicitly stated complete dates to YYYY-MM-DD, otherwise null. Never infer dates. Missing codes are null. Missing units may provisionally be 1 but set has_unparsed_lines=true. total_usd is only a clearly stated bill total of charges; a balance due or patient liability is not that total. Never calculate a total; missing or ambiguous totals are null. EOB allowance is one claim-wide amount; multiple line allowances without a stated aggregate mean null. Set eob=null if absent. Set has_unparsed_lines=true if any charge, field, OCR fragment, sign or amount is ambiguous or omitted. Extract at most 40 lines; more lines must fail rather than silently truncate.',
    { bill_text: billText, eob_text: eobText || null });
  const parsed = extractionSchema.safeParse(raw);
  if (!parsed.success) throw new ProviderError();
  const value = parsed.data;
  const warnings = ['AI extraction can misread bills. Compare the parsed items with your original bill.'];
  if (value.has_unparsed_lines) warnings.push('Extraction may be incomplete. Verify unclear or omitted rows; total-math findings are suppressed.');
  if (value.bill.total_usd === null) warnings.push('No single stated total was found. The displayed total is calculated from parsed rows; a total-math check is unavailable.');
  if (value.bill.line_items.some(item => !item.date_of_service)) warnings.push('Missing dates limit duplicate and bundling checks.');
  return {
    state: { bill: { line_items: value.bill.line_items.map(item => ({ ...item, amount_usd: dollars(cents(item.amount_usd)) })), total_usd: value.bill.total_usd ?? dollars(sumCents(value.bill.line_items)) }, eob: value.eob, reference: { bundled_codes: structuredClone(BUNDLED_CODES) } },
    warnings, total_source: value.bill.total_usd === null ? 'calculated' : 'stated', incomplete: value.has_unparsed_lines, method: 'openai',
  };
}
