export interface LineItem {
  code: string | null;
  description: string;
  units: number;
  amount_usd: number;
  date_of_service: string | null;
}
export interface BillState {
  bill: { line_items: LineItem[]; total_usd: number };
  eob: { allowed_amount_usd: number | null; patient_responsibility_usd: number | null } | null;
  reference: { bundled_codes: Record<string, string[]> };
}
export type CheckKind = 'duplicate_line_item' | 'unbundling_detected' | 'quantity_looks_wrong' | 'description_code_mismatch' | 'charge_severity';
export interface Question {
  id: string;
  kind: CheckKind;
  line_indices: number[];
  instructions: string;
  answer_type: 'boolean' | 'severity';
}
export interface Answer<T extends boolean | number = boolean | number> { value: T; confidence: number }
export type Answers = Record<string, Answer>;
export type Provider = 'local' | 'openai' | 'typesafe';
export interface Extraction {
  state: BillState;
  warnings: string[];
  total_source: 'stated' | 'calculated';
  incomplete: boolean;
  method: 'local' | 'openai';
}
export interface Finding {
  id: string;
  kind: Exclude<CheckKind, 'charge_severity'> | 'exceeds_allowed_amount' | 'math_error';
  title: string;
  explanation: string;
  line_indices: number[];
  confidence: number;
  label: 'likely' | 'possible';
  severity: 0 | 1 | 2;
  dollar_impact_usd: number | null;
  included_in_estimate_usd: number;
  question: string;
}
export interface AnalysisReport {
  state: BillState;
  findings: Finding[];
  estimated_overcharge_usd: number;
  estimate_ready: boolean;
  estimate: { duplicate_usd: number; unbundled_usd: number; above_allowed_usd: number; overlap_removed_usd: number; explanation: string };
  warnings: string[];
  provider: Provider;
  extraction_method: 'local' | 'openai';
  total_source: 'stated' | 'calculated';
  checks_run: string[];
  answers: Answers;
}
export interface AppConfig {
  provider: Provider;
  ai_available: boolean;
  extraction_provider: 'local' | 'openai';
  max_text_length: number;
  max_line_items: number;
}
export interface AnalyzeRequest { bill_text: string; eob_text?: string; use_ai?: boolean; consent?: boolean }
export interface ExampleBill { id: string; name: string; subtitle: string; bill_text: string; eob_text: string }
export const DISCLAIMER = 'Medical Bill Checker flags possible billing errors for you to review and dispute. It is not medical, legal, or billing advice, and cannot guarantee accuracy.';
