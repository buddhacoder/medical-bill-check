import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXAMPLES } from '../shared/examples';
import { analyzeBill } from '../server/analysis';
import { createReviewBridge, minimizeReview, registerBrowserTools, type AgentReviewPhase } from '../src/webmcp';

afterEach(() => { vi.useRealTimers(); });
const syntheticReport = () => analyzeBill({ bill_text: EXAMPLES[0]!.bill_text, eob_text: EXAMPLES[0]!.eob_text, use_ai: false });
type Receipt = { status: string; request_id: string };
const readyState = () => ({ revision: 1, ready: true, busy: false });

describe('browser review privacy boundary', () => {
  it('shares only fixed summary fields, preserves uncertainty, and bounds findings', async () => {
    const report = await syntheticReport();
    report.state.bill.line_items[0]!.description = 'PRIVATE SERVICE NAME';
    report.warnings.push('PRIVATE WARNING TEXT');
    report.findings[0]!.question = 'PRIVATE QUESTION TEXT';
    report.findings = Array.from({ length: 12 }, () => report.findings[0]!);
    const summary = minimizeReview(report);
    expect(summary.findings).toHaveLength(5);
    expect(summary.omitted_findings).toBe(7);
    expect(summary.warning_count).toBe(report.warnings.length);
    expect(JSON.stringify(summary)).not.toMatch(/PRIVATE|99213|2026-08-14|state|answers/);
    report.estimate_ready = false;
    expect(minimizeReview(report).estimated_overcharge_usd).toBeNull();
  });

  it('returns a receipt before approval and consumes the authorized result only once', async () => {
    const report = await syntheticReport();
    const analyze = vi.fn(async () => report);
    const phases: AgentReviewPhase[] = [];
    const bridge = createReviewBridge({ getState: readyState, analyze, onPhase: (phase) => phases.push(phase) });
    const request = bridge.tools[1]!;
    const read = bridge.tools[2]!;
    const receipt = await request.execute({}) as Receipt;
    expect(receipt.status).toBe('awaiting_approval');
    expect(receipt.request_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(phases).toEqual(['approval']);
    expect(analyze).not.toHaveBeenCalled();
    expect(await request.execute({})).toMatchObject({ status: 'busy' });
    expect(await read.execute({ request_id: receipt.request_id })).toMatchObject({ status: 'awaiting_approval' });
    await bridge.approve();
    expect(phases).toEqual(['approval', 'checking', 'ready']);
    expect(await request.execute({})).toMatchObject({ status: 'busy' });
    const [first, second] = await Promise.all([read.execute({ request_id: receipt.request_id }), read.execute({ request_id: receipt.request_id })]);
    expect(first).toMatchObject({ status: 'complete', estimated_overcharge_usd: 185 });
    expect(second).toMatchObject({ status: 'unavailable' });
    expect(analyze).toHaveBeenCalledTimes(1);
    expect(phases.at(-1)).toBeNull();
    const next = await request.execute({}) as Receipt;
    expect(next.request_id).not.toBe(receipt.request_id);
    bridge.cancel();
    expect(await read.execute({ request_id: next.request_id })).toMatchObject({ status: 'unavailable' });
  });

  it('rejects data, consent, malformed and unknown IDs without disturbing a valid request', async () => {
    const analyze = vi.fn(syntheticReport);
    const bridge = createReviewBridge({ getState: readyState, analyze, onPhase: () => {} });
    for (const args of [{ consent: true }, { use_ai: true }, { bill_text: 'private' }, [], null]) {
      expect(await bridge.tools[1]!.execute(args)).toMatchObject({ status: 'invalid_arguments' });
    }
    const receipt = await bridge.tools[1]!.execute({}) as Receipt;
    for (const args of [{}, { request_id: 'PRIVATE INPUT' }, { request_id: receipt.request_id, consent: true }, { request_id: 1 }, [], null]) {
      const value = await bridge.tools[2]!.execute(args);
      expect(value).toMatchObject({ status: 'invalid_arguments' });
      expect(JSON.stringify(value)).not.toContain('PRIVATE INPUT');
    }
    const unknown = crypto.randomUUID();
    const unavailable = await bridge.tools[2]!.execute({ request_id: unknown });
    expect(unavailable).toMatchObject({ status: 'unavailable' });
    expect(JSON.stringify(unavailable)).not.toContain(unknown);
    expect(await bridge.tools[2]!.execute({ request_id: receipt.request_id })).toMatchObject({ status: 'awaiting_approval' });
    expect(analyze).not.toHaveBeenCalled();
    bridge.cancel();
  });

  it('blocks unfinished imports and rejects approval after the input revision changes', async () => {
    const state = { revision: 1, ready: true, busy: true };
    const analyze = vi.fn(syntheticReport);
    const bridge = createReviewBridge({ getState: () => state, analyze, onPhase: () => {} });
    expect(await bridge.tools[1]!.execute({})).toMatchObject({ status: 'busy' });
    state.busy = false; state.ready = false;
    expect(await bridge.tools[1]!.execute({})).toMatchObject({ status: 'not_ready' });
    state.ready = true;
    const receipt = await bridge.tools[1]!.execute({}) as Receipt;
    state.revision++;
    await bridge.approve();
    expect(await bridge.tools[2]!.execute({ request_id: receipt.request_id })).toMatchObject({ status: 'unavailable' });
    expect(analyze).not.toHaveBeenCalled();
  });

  it('aborts approved work and suppresses late results even if analysis ignores abort', async () => {
    const report = await syntheticReport();
    let resolveAnalysis: (value: typeof report) => void = () => {};
    let signal: AbortSignal | undefined;
    const bridge = createReviewBridge({ getState: readyState, onPhase: () => {}, analyze: (received) => {
      signal = received; return new Promise((resolve) => { resolveAnalysis = resolve; });
    } });
    const receipt = await bridge.tools[1]!.execute({}) as Receipt;
    const approved = bridge.approve();
    expect(await bridge.tools[2]!.execute({ request_id: receipt.request_id })).toMatchObject({ status: 'checking' });
    bridge.cancel();
    expect(signal?.aborted).toBe(true);
    resolveAnalysis(report);
    await approved;
    expect(await bridge.tools[2]!.execute({ request_id: receipt.request_id })).toMatchObject({ status: 'unavailable' });
  });

  it('does not tie page approval to the completed short caller execution', async () => {
    const report = await syntheticReport();
    const bridge = createReviewBridge({ getState: readyState, analyze: async () => report, onPhase: () => {} });
    const caller = new AbortController();
    const receipt = await bridge.tools[1]!.execute({}, { signal: caller.signal }) as Receipt;
    caller.abort();
    expect(await bridge.tools[2]!.execute({ request_id: receipt.request_id })).toMatchObject({ status: 'awaiting_approval' });
    await bridge.approve();
    expect(await bridge.tools[2]!.execute({ request_id: receipt.request_id }, { signal: caller.signal })).toMatchObject({ status: 'cancelled' });
    expect(await bridge.tools[2]!.execute({ request_id: receipt.request_id })).toMatchObject({ status: 'complete' });
    expect(await bridge.tools[1]!.execute({}, { signal: caller.signal })).toMatchObject({ status: 'cancelled' });
  });

  it('invalidates an unread completed result after an input revision changes', async () => {
    const report = await syntheticReport();
    const state = readyState();
    const bridge = createReviewBridge({ getState: () => state, analyze: async () => report, onPhase: () => {} });
    const receipt = await bridge.tools[1]!.execute({}) as Receipt;
    await bridge.approve();
    state.revision++;
    const result = await bridge.tools[2]!.execute({ request_id: receipt.request_id });
    expect(result).toMatchObject({ status: 'unavailable' });
    expect(JSON.stringify(result)).not.toContain('185');
  });

  it('expires both unattended approval and unread summary after five minutes', async () => {
    const report = await syntheticReport();
    vi.useFakeTimers();
    const bridge = createReviewBridge({ getState: readyState, analyze: async () => report, onPhase: () => {} });
    const abandoned = await bridge.tools[1]!.execute({}) as Receipt;
    await vi.advanceTimersByTimeAsync(300_000);
    expect(await bridge.tools[2]!.execute({ request_id: abandoned.request_id })).toMatchObject({ status: 'unavailable' });
    const ready = await bridge.tools[1]!.execute({}) as Receipt;
    await bridge.approve();
    // Protect against suspended/throttled background timers, too.
    vi.setSystemTime(Date.now() + 300_000);
    expect(await bridge.tools[2]!.execute({ request_id: ready.request_id })).toMatchObject({ status: 'unavailable' });
  });

  it('does not disclose exception text or retain a result after analysis failure', async () => {
    const bridge = createReviewBridge({ getState: readyState, analyze: async () => { throw new Error('PRIVATE PAYLOAD'); }, onPhase: () => {} });
    const receipt = await bridge.tools[1]!.execute({}) as Receipt;
    await bridge.approve();
    const result = await bridge.tools[2]!.execute({ request_id: receipt.request_id });
    expect(result).toMatchObject({ status: 'unavailable' });
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
  });

  it('rolls back partial registration and supports lifecycle cleanup', async () => {
    const bridge = createReviewBridge({ getState: readyState, analyze: async () => null, onPhase: () => {} });
    const signals: AbortSignal[] = [];
    const registration = registerBrowserTools({ registerTool: async (tool, options) => { signals.push(options.signal); if (tool.name === 'request_bill_review') throw new Error('Unsupported'); } }, bridge.tools);
    expect(await registration.ready).toBe(false);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    const nextSignals: AbortSignal[] = [];
    const supported = registerBrowserTools({ registerTool: async (_tool, options) => { nextSignals.push(options.signal); } }, bridge.tools);
    expect(await supported.ready).toBe(true);
    supported.dispose();
    expect(nextSignals.every((signal) => signal.aborted)).toBe(true);
  });
});
