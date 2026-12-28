import { DISCLAIMER, type AnalysisReport, type Finding } from '../shared/types';

// The October 2026 WebMCP draft is document-scoped and experimental.
// Keep the adapter small; no polyfill, telemetry or cross-origin exposure.
export interface BrowserTool {
  name: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
  annotations: { readOnlyHint: boolean; untrustedContentHint: boolean; consequentialHint: boolean };
  execute: (args: unknown, options?: { signal?: AbortSignal }) => Promise<unknown>;
}
export interface BrowserModelContext {
  registerTool: (tool: BrowserTool, options: { signal: AbortSignal }) => Promise<void> | void;
}
export type AgentReviewPhase = 'approval' | 'checking' | 'ready' | null;
type ReviewState = { revision: number; ready: boolean; busy: boolean };
type ReviewFailure = { status: 'invalid_arguments' | 'not_ready' | 'busy' | 'cancelled' | 'unavailable'; message: string };
const EMPTY_INPUT = { type: 'object', properties: {}, additionalProperties: false } as const;
const REVIEW_TIMEOUT_MS = 300_000;
const MAX_SHARED_FINDINGS = 5;
const REQUEST_ID_PATTERN = '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
const REQUEST_ID = new RegExp(REQUEST_ID_PATTERN);
const UNAVAILABLE: ReviewFailure = { status: 'unavailable', message: 'This summary is unavailable. It may have been cancelled, changed, expired or already retrieved. Request a new review and ask the user to approve it on the page.' };

const QUESTIONS: Record<Finding['kind'], string> = {
  duplicate_line_item: 'Can you confirm whether these lines charge for the same service twice?',
  unbundling_detected: 'Is this charge already included in another service on the bill?',
  quantity_looks_wrong: 'Can you confirm the quantity billed for these lines?',
  description_code_mismatch: 'Can you verify the billing code against the documented service?',
  exceeds_allowed_amount: 'What adjustment applies above the EOB allowance, and what is my final balance?',
  math_error: 'Can you reconcile the itemized charges with the stated total?',
};

export function minimizeReview(report: AnalysisReport) {
  return {
    status: 'complete' as const,
    estimate_ready: report.estimate_ready,
    estimated_overcharge_usd: report.estimate_ready ? report.estimated_overcharge_usd : null,
    finding_count: report.findings.length,
    findings: report.findings.slice(0, MAX_SHARED_FINDINGS).map((finding) => ({
      kind: finding.kind,
      line_numbers: finding.line_indices.map((index) => index + 1),
      confidence: finding.confidence,
      label: finding.label,
      dollar_impact_usd: finding.dollar_impact_usd,
      question: QUESTIONS[finding.kind],
    })),
    omitted_findings: Math.max(0, report.findings.length - MAX_SHARED_FINDINGS),
    warning_count: report.warnings.length,
    limitations: 'Review the full report on the page. Findings can overlap; do not add their amounts. The estimate is an amount to investigate, not guaranteed savings or an amount owed. A zero estimate does not confirm a correct bill. Above-allowance charges may be contractual adjustments. Confidence is not proof of error.',
    disclaimer: DISCLAIMER,
  };
}

function emptyArguments(args: unknown): boolean {
  return typeof args === 'object' && args !== null && !Array.isArray(args) && Object.keys(args).length === 0;
}

type PendingReview = {
  id: string;
  revision: number;
  expiresAt: number;
  phase: Exclude<AgentReviewPhase, null>;
  controller: AbortController;
  summary?: ReturnType<typeof minimizeReview>;
  cleanup: () => void;
};

/** One page approval grants one result for one opaque request ID, never a reusable read permission. */
export function createReviewBridge(options: {
  getState: () => ReviewState;
  analyze: (signal: AbortSignal) => Promise<AnalysisReport | null>;
  onPhase: (phase: AgentReviewPhase) => void;
}) {
  let pending: PendingReview | null = null;

  function finish(operation: PendingReview) {
    if (pending !== operation) return;
    pending = null;
    operation.cleanup();
    options.onPhase(null);
  }

  function cancel() {
    if (!pending) return;
    const operation = pending;
    operation.controller.abort();
    finish(operation);
  }

  async function requestReview(args: unknown, execution?: { signal?: AbortSignal }) {
    if (!emptyArguments(args)) return { status: 'invalid_arguments', message: 'This tool accepts only an empty object. Enter and review bill details on the page.' } satisfies ReviewFailure;
    if (execution?.signal?.aborted) return { status: 'cancelled', message: 'The request was cancelled.' } satisfies ReviewFailure;
    const state = options.getState();
    if (pending || state.busy) return { status: 'busy', message: 'Finish or cancel the current page operation first.' } satisfies ReviewFailure;
    if (!state.ready) return { status: 'not_ready', message: 'Add and review the bill on the page, and finish or cancel any document import before requesting a check.' } satisfies ReviewFailure;
    // Return immediately: agent hosts often time out while waiting for a human.
    // The short call's signal does not own the later user-approved operation.
    const id = crypto.randomUUID();
    const timer = setTimeout(cancel, REVIEW_TIMEOUT_MS);
    pending = {
      id,
      revision: state.revision,
      expiresAt: Date.now() + REVIEW_TIMEOUT_MS,
      phase: 'approval',
      controller: new AbortController(),
      cleanup: () => clearTimeout(timer),
    };
    options.onPhase('approval');
    return { status: 'awaiting_approval', request_id: id, next_step: 'Return control to the user so they can approve or decline on this page. Do not approve for them. After their choice, call get_review_summary with this request_id.' };
  }

  async function getSummary(args: unknown, execution?: { signal?: AbortSignal }) {
    if (typeof args !== 'object' || args === null || Array.isArray(args) || Object.keys(args).length !== 1 || !('request_id' in args) || typeof args.request_id !== 'string' || !REQUEST_ID.test(args.request_id)) {
      return { status: 'invalid_arguments', message: 'Pass only the request_id returned by request_bill_review.' } satisfies ReviewFailure;
    }
    if (execution?.signal?.aborted) return { status: 'cancelled', message: 'The retrieval was cancelled.' } satisfies ReviewFailure;
    const operation = pending;
    if (!operation || operation.id !== args.request_id) return UNAVAILABLE;
    if (operation.revision !== options.getState().revision || Date.now() >= operation.expiresAt) { cancel(); return UNAVAILABLE; }
    if (operation.phase === 'approval') return { status: 'awaiting_approval', next_step: 'The user must approve or decline on this page. Return control to them; do not approve on their behalf.' };
    if (operation.phase === 'checking') return { status: 'checking', next_step: 'The approved check is still running. Try retrieving the summary later.' };
    if (!operation.summary) { cancel(); return UNAVAILABLE; }
    const summary = operation.summary;
    // Consume synchronously before returning so concurrent calls cannot reuse the grant.
    finish(operation);
    return summary;
  }

  async function approve() {
    const operation = pending;
    if (!operation || operation.phase !== 'approval') return;
    const state = options.getState();
    if (state.revision !== operation.revision || !state.ready || state.busy || Date.now() >= operation.expiresAt) { cancel(); return; }
    operation.phase = 'checking';
    options.onPhase('checking');
    try {
      const report = await options.analyze(operation.controller.signal);
      if (pending !== operation) return;
      if (!report || operation.controller.signal.aborted || options.getState().revision !== operation.revision || Date.now() >= operation.expiresAt) { cancel(); return; }
      operation.summary = minimizeReview(report);
      operation.phase = 'ready';
      options.onPhase('ready');
    } catch {
      if (pending === operation) cancel();
    }
  }

  const tools: BrowserTool[] = [
    {
      name: 'get_checker_capabilities',
      description: 'Read public capabilities and privacy boundaries of Medical Bill Checker. Returns no information about the current bill, user, files or report.',
      inputSchema: EMPTY_INPUT,
      annotations: { readOnlyHint: true, untrustedContentHint: false, consequentialHint: false },
      execute: async (args) => emptyArguments(args) ? {
        name: 'Medical Bill Checker',
        purpose: 'Review possible medical bill errors and prepare questions for the billing office.',
        checks: ['duplicates', 'bundling', 'quantities', 'code descriptions', 'arithmetic', 'EOB allowance comparison'],
        input: 'The user enters bill and optional EOB text on this page. Imports require review.',
        privacy: 'request_bill_review returns an opaque request_id immediately. Return control to the user for on-page approval, then use get_review_summary for a one-time minimized result. No tools enable optional AI, confirm OCR review, or expose raw bill text. Editing, cancellation and five-minute expiry revoke the result.',
        limitations: 'Browser WebMCP is experimental. The regular form works without it. Tools do not contact billing offices, pay bills or submit disputes.',
        disclaimer: DISCLAIMER,
      } : { status: 'invalid_arguments', message: 'This tool accepts only an empty object.' },
    },
    {
      name: 'request_bill_review',
      description: 'Request a check of the reviewed bill on this page. Immediately returns awaiting_approval and an opaque request_id. Return control to the user for on-page approval; never approve for them. Then call get_review_summary once ready. No bill text or consent arguments; no bill is sent before approval.',
      inputSchema: EMPTY_INPUT,
      annotations: { readOnlyHint: false, untrustedContentHint: true, consequentialHint: true },
      execute: requestReview,
    },
    {
      name: 'get_review_summary',
      description: 'Retrieve one minimized bill review with the request_id from request_bill_review. Returns awaiting_approval, checking, or one approved summary. Successful retrieval consumes permission. Cancelled, changed, expired and consumed requests are unavailable. Never approve the page prompt for the user.',
      inputSchema: { type: 'object', properties: { request_id: { type: 'string', pattern: REQUEST_ID_PATTERN, minLength: 36, maxLength: 36, description: 'Opaque request_id returned by request_bill_review. Do not put bill data here.' } }, required: ['request_id'], additionalProperties: false },
      annotations: { readOnlyHint: false, untrustedContentHint: true, consequentialHint: true },
      execute: getSummary,
    },
  ];
  return { tools, approve, cancel };
}

export function registerBrowserTools(context: BrowserModelContext, tools: BrowserTool[]) {
  const controller = new AbortController();
  // A failed/partial registration must not leave a subset of tools active.
  const ready = Promise.all(tools.map(async (tool) => {
    await context.registerTool(tool, { signal: controller.signal });
  })).then(() => !controller.signal.aborted).catch(() => { controller.abort(); return false; });
  return { ready, dispose: () => controller.abort() };
}
