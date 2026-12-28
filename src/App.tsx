import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowDown, ArrowRight, Check, CheckCheck, ChevronDown, Clipboard, FileCheck2, FileText, Info, LockKeyhole, Pencil, Plus, Printer, RotateCcw, X } from 'lucide-react';
import { EXAMPLES } from '../shared/examples';
import { DISCLAIMER, type AnalysisReport, type AppConfig, type Finding, type LineItem } from '../shared/types';
import { DocumentImport } from './DocumentImport';
import { SiteHeader, SiteFooter, HomeIntro, HomeEducation } from './SiteChrome';
import { AgentReview } from './AgentReview';
import { createReviewBridge, registerBrowserTools, type AgentReviewPhase, type BrowserModelContext } from './webmcp';

const FALLBACK_CONFIG: AppConfig = { provider: 'local', ai_available: false, extraction_provider: 'local', max_text_length: 20000, max_line_items: 40 };
const dollars = (amount: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(amount);
const providerName = (provider: string) => provider === 'typesafe' ? 'TypeSafe' : provider === 'openai' ? 'OpenAI' : 'Built-in checks';
const isNumberComparison = (finding: Finding) => finding.kind === 'math_error' || finding.kind === 'exceeds_allowed_amount';
const confidenceLabel = (finding: Finding) => `${finding.label === 'likely' ? 'Likely' : 'Possible — please verify'} · ${isNumberComparison(finding) ? 'Number comparison' : `${Math.floor(finding.confidence * 100)}% check confidence`}`;
const parsedAmount = (amount: number | null) => amount === null ? 'Not found' : dollars(amount);
type Field = 'bill' | 'eob';

function reviewQuestions(report: AnalysisReport) {
  const eob = report.state.eob;
  return [
    'Medical Bill Checker review questions',
    `Estimated potential overcharge: ${report.estimate_ready ? dollars(report.estimated_overcharge_usd) : 'Not yet estimated'}. An amount to investigate, not guaranteed savings or an amount you owe.`,
    report.estimate_ready && report.estimated_overcharge_usd === 0 && report.findings.length > 0 ? 'Some flagged issues are not included in this estimate. $0 does not mean the bill is correct.' : report.findings.some((finding) => finding.dollar_impact_usd === null) ? 'Some flagged issues could not be priced and are not included in this estimate.' : '',
    `${report.total_source === 'calculated' ? 'Total calculated from extracted lines' : 'Bill total (extracted)'}: ${dollars(report.state.bill.total_usd)}`,
    eob ? `EOB allowed amount: ${parsedAmount(eob.allowed_amount_usd)}\nEOB patient responsibility: ${parsedAmount(eob.patient_responsibility_usd)}\nThe EOB may not reflect payments already made. Confirm the final balance with your billing office.` : 'No EOB provided. No insurance allowance comparison was made.',
    'These checks use the extracted details. Confidence is a check assessment, not proof of an incorrect bill.',
    'Finding amounts can overlap. Do not add the potential impacts together. Quantity, code-description and arithmetic findings are excluded from the estimate.',
    ...report.findings.map((finding, i) => {
      const lines = finding.line_indices.flatMap((index) => {
        const line = report.state.bill.line_items[index];
        return line ? [`Line ${index + 1}: ${line.date_of_service ?? 'Date missing'} | ${line.code ?? 'Code missing'} | ${line.description} | ${line.units} unit(s) | ${dollars(line.amount_usd)}`] : [];
      });
      return [`${i + 1}. ${finding.title} — ${confidenceLabel(finding)}`, ...lines, `Potential impact: ${finding.dollar_impact_usd === null ? 'Not estimated' : dollars(finding.dollar_impact_usd)}`, `Included in the estimate after overlap adjustment: ${dollars(finding.included_in_estimate_usd)}`, `Ask: ${finding.question}`].join('\n');
    }),
    'Ask the billing office to explain the charges, confirm your remaining balance, and provide a corrected bill if needed.',
    DISCLAIMER,
  ].filter(Boolean).join('\n\n');
}

function LineReference({ line, index }: { line: LineItem; index: number }) {
  return <div className="line-reference"><span className="line-number">Line {index + 1}</span><span className="line-description">{line.description}<small>{line.code ? `Code ${line.code}` : 'No code'}{line.date_of_service ? ` · ${line.date_of_service}` : ' · Date missing'} · {line.units} {line.units === 1 ? 'unit' : 'units'}</small></span><strong>{dollars(line.amount_usd)}</strong></div>;
}

function CopyButton({ text, label = 'Copy question', compact = false }: { text: string; label?: string; compact?: boolean }) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => { if (!copied) return; const timeout = setTimeout(() => setCopied(false), 2500); return () => clearTimeout(timeout); }, [copied]);
  async function copy() {
    try { await navigator.clipboard.writeText(text); setCopied(true); setError(false); }
    catch { setError(true); }
  }
  return <span className="copy-control"><button type="button" className={compact ? 'copy-button' : 'secondary-button'} onClick={() => void copy()} aria-label={copied ? 'Copied' : label}>{copied ? <Check size={15} /> : <Clipboard size={15} />}{copied ? 'Copied' : label}</button><span className="sr-only" role="status">{copied ? 'Questions copied to clipboard.' : ''}</span>{error && <small role="status">{compact ? 'Select this question’s text to copy it.' : 'Open the preview below and select the text to copy it.'}</small>}</span>;
}

function FindingItem({ finding, report }: { finding: Finding; report: AnalysisReport }) {
  return <li className="finding">
    <div className="finding-heading"><div><div className="finding-tags"><span className={`confidence-badge ${finding.label}`}><span />{confidenceLabel(finding)}</span><span className="severity">{['Lower significance', 'Moderate significance', 'Higher significance'][finding.severity]}</span></div><h3>{finding.title}</h3></div><div className="finding-amount"><strong>{finding.dollar_impact_usd === null ? 'Not estimated' : dollars(finding.dollar_impact_usd)}</strong><span>potential impact</span></div></div>
    <p className="finding-explanation">{finding.explanation}</p>
    {finding.line_indices.length > 0 && <div className="finding-lines">{finding.line_indices.map((index) => report.state.bill.line_items[index] && <LineReference key={index} index={index} line={report.state.bill.line_items[index]!} />)}</div>}
    <div className="question"><div><span className="question-label">Ask your billing office</span><p>“{finding.question}”</p></div><CopyButton text={finding.question} compact /></div>
    <p className="estimate-inclusion">{finding.included_in_estimate_usd > 0 ? `${dollars(finding.included_in_estimate_usd)} included in the estimate after any overlap adjustment.` : 'Not added separately to the estimate. It may overlap another finding or need more evidence.'}</p>
  </li>;
}

function Results({ report, onClear, onEdit, focusOnMount = true }: { report: AnalysisReport; onClear: () => void; onEdit: () => void; focusOnMount?: boolean }) {
  const resultsRef = useRef<HTMLElement>(null);
  const extractedBillRef = useRef<HTMLDetailsElement>(null);
  const extractedSummaryRef = useRef<HTMLElement>(null);
  useEffect(() => { if (!focusOnMount) return; resultsRef.current?.focus({ preventScroll: true }); resultsRef.current?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' }); }, [focusOnMount]);
  const questions = reviewQuestions(report);
  const hasUnpricedFindings = report.findings.some((finding) => finding.dollar_impact_usd === null);
  const zeroWithFindings = report.estimated_overcharge_usd === 0 && report.findings.length > 0;
  const eob = report.state.eob;
  const totalLabel = report.total_source === 'calculated' ? 'Total calculated from parsed lines' : 'Bill total';
  function reviewExtractedLines() {
    if (extractedBillRef.current) extractedBillRef.current.open = true;
    extractedSummaryRef.current?.focus({ preventScroll: true });
    extractedSummaryRef.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }
  return <section className="results" ref={resultsRef} tabIndex={-1} aria-labelledby="report-title">
    <div className="section-heading">
      <div><h2 id="report-title">Your medical bill review</h2><p>{report.state.bill.line_items.length} line items reviewed · {report.provider === 'local' ? 'Built-in checks' : `${providerName(report.provider)} assisted checks`}</p></div>
      <div className="report-actions"><button className="text-button" type="button" onClick={onEdit}><Pencil size={15} />Edit bill details</button><button className="text-button print-report" type="button" onClick={() => window.print()}><Printer size={15} />Print report</button><button className="text-button" type="button" onClick={onClear}><RotateCcw size={15} />Start over</button></div>
    </div>
    <div className={`estimate-summary${report.estimate_ready ? '' : ' pending-report'}`}>
      <div className="estimate-main">
        <span>Estimated potential overcharge</span>
        <strong className={`estimate-number ${report.estimate_ready ? '' : 'estimate-pending'}`}>{report.estimate_ready ? dollars(report.estimated_overcharge_usd) : 'Not yet estimated'}</strong>
        {!report.estimate_ready && <><p className="incomplete-note">Needs your review: some bill details could not be read reliably. Check the extracted lines below.</p><button className="text-button review-lines-link" type="button" onClick={reviewExtractedLines}>Review extracted lines<ArrowDown size={15} /></button></>}
        <p>An amount to investigate, not guaranteed savings or an amount you owe.</p>
        {report.estimate_ready && (zeroWithFindings || hasUnpricedFindings) && <p className="unpriced-note"><Info size={17} /><span>{zeroWithFindings ? 'Some flagged issues are not included in this estimate. $0 does not mean the bill is correct.' : 'Some flagged issues could not be priced and are not included in this estimate.'}</span></p>}
      </div>
      <div className="estimate-context"><div className="report-count">{report.estimate_ready ? <FileCheck2 size={21} /> : <Info size={21} />}<strong>{report.findings.length} {report.findings.length === 1 ? 'finding' : 'findings'} to review</strong></div><p>{eob ? 'Billed charges can exceed an insurance allowance before adjustments. Check your EOB and the final patient balance before disputing a charge.' : 'This review looks for repeated charges, possible bundles, unusual quantities, code descriptions and arithmetic. No insurance allowance comparison was made.'}</p></div>
    </div>
    <section className="amount-comparison" aria-label="Amounts from your documents">
      <dl><div><dt>{totalLabel}</dt><dd>{dollars(report.state.bill.total_usd)}</dd></div>{eob && <><div><dt>EOB allowed amount</dt><dd>{parsedAmount(eob.allowed_amount_usd)}</dd></div><div><dt>EOB patient responsibility</dt><dd>{parsedAmount(eob.patient_responsibility_usd)}</dd></div></>}</dl>
      <p>{eob ? 'These are the extracted amounts for the whole claim, not per-line allowances. Your EOB may not reflect payments already made. Confirm the final balance with your billing office.' : 'No EOB? You can still check this bill. Insurance allowance comparisons need an Explanation of Benefits for the same claim.'}</p>
    </section>
    {report.estimate_ready && <details className="detail-panel estimate-detail"><summary>How this estimate adds up<ChevronDown size={17} /></summary><div className="details-content"><dl className="estimate-breakdown"><div><dt>Duplicate charges</dt><dd>{dollars(report.estimate.duplicate_usd)}</dd></div><div><dt>Potentially bundled charges</dt><dd>{dollars(report.estimate.unbundled_usd)}</dd></div><div><dt>Above the EOB allowance</dt><dd>{eob?.allowed_amount_usd != null ? dollars(report.estimate.above_allowed_usd) : 'Not compared'}</dd></div><div><dt>Overlapping amounts removed</dt><dd>−{dollars(report.estimate.overlap_removed_usd)}</dd></div></dl><p>{report.estimate.explanation}</p><p>Quantity, description and arithmetic findings are shown for review; they are not added to this estimate.</p></div></details>}
    {report.findings.length > 0 && <>
      <div className="next-step"><div><h3>Questions for your billing office</h3><p>Keep your itemized bill{eob ? ' and EOB' : ''} nearby. Use these questions to ask about the flagged charges and request a corrected bill if an error is confirmed.</p><p className="copy-hint">The copied questions include service details from your bill. Only share them with someone you trust.</p></div><CopyButton text={questions} label="Copy all questions" /></div>
      <details className="detail-panel call-preview"><summary>Preview what gets copied<ChevronDown size={17} /></summary><div className="details-content"><p>This includes service details from your bill. If copying is unavailable, select the text below.</p><pre className="call-sheet" tabIndex={0} aria-label="Billing office call notes">{questions}</pre></div></details>
    </>}
    <div className="findings-heading"><h2>Charges and details to review</h2><span>Largest potential impact first</span></div>
    {report.findings.length > 0 && <p className="confidence-help">“Likely” means the check met its confidence threshold. Confidence describes the check’s assessment, not proof that your bill is wrong. Number comparisons use the extracted amounts.</p>}
    {report.findings.length ? <ol className="findings-list">{report.findings.map((finding) => <FindingItem key={finding.id} finding={finding} report={report} />)}</ol> : <div className={`empty-report${report.estimate_ready ? '' : ' pending-report'}`}>{report.estimate_ready ? <CheckCheck size={29} /> : <Info size={29} />}<h3>{report.estimate_ready ? 'No discrepancies flagged by these checks.' : 'More details needed to finish this review.'}</h3><p>{report.estimate_ready ? `This does not confirm your bill is correct. Review the parsed lines${eob ? ' and your EOB' : ''}, especially if details were missing or hard to read.` : 'No findings are ready to show. Compare the extracted lines with your bill, add any missing details above, and check again.'}</p></div>}
    <details className="detail-panel" ref={extractedBillRef} open={!report.estimate_ready}>
      <summary ref={extractedSummaryRef}>Review the extracted bill<span className="summary-meta">{report.state.bill.line_items.length} lines<ChevronDown size={17} /></span></summary>
      <div className="details-content">
        <p>Compare these entries with your document. Use Edit bill details to correct any misread lines, then check again.</p>
        <p className="table-help" id="table-help">Scroll across the table to see every column.</p>
        <div className="table-scroll" role="region" aria-label="Extracted bill details" aria-describedby="table-help" tabIndex={0}><table><caption className="sr-only">Extracted bill line items</caption><thead><tr><th>Line</th><th>Service</th><th>Date</th><th>Code</th><th className="numeric">Units</th><th className="numeric">Charge</th></tr></thead><tbody>{report.state.bill.line_items.map((line, index) => <tr key={index}><td>{index + 1}</td><td>{line.description}</td><td className="nowrap">{line.date_of_service ?? 'Missing'}</td><td>{line.code ?? 'Missing'}</td><td className="numeric">{line.units}</td><td className="numeric">{dollars(line.amount_usd)}</td></tr>)}</tbody><tfoot><tr><th colSpan={5}>{totalLabel}</th><td className="numeric">{dollars(report.state.bill.total_usd)}</td></tr></tfoot></table></div>
        <div className="extracted-mobile"><ol aria-label="Extracted bill line items">{report.state.bill.line_items.map((line, index) => <li key={index}><LineReference line={line} index={index} /></li>)}</ol><p><span>{totalLabel}</span><strong>{dollars(report.state.bill.total_usd)}</strong></p></div>
      </div>
    </details>
    <details className="detail-panel" open={report.warnings.length > 0}><summary>Limitations & things to verify<span className="summary-meta">{report.warnings.length > 0 && `${report.warnings.length} notes`}<ChevronDown size={17} /></span></summary><div className="details-content limitations"><ul>{report.warnings.map((warning, index) => <li key={index}>{warning}</li>)}<li>Confidence describes a check’s assessment, not a verified probability that your bill is wrong.</li><li>Billing codes, modifiers, insurer rules and clinical context can change what is appropriate. The built-in code reference is small and illustrative.</li><li>Checks run: {report.checks_run.join(', ').replaceAll('_', ' ')}.</li></ul></div></details>
  </section>;
}

export default function App() {
  const [config, setConfig] = useState<AppConfig>(FALLBACK_CONFIG);
  const [configUnavailable, setConfigUnavailable] = useState(false);
  const [billText, setBillText] = useState('');
  const [eobText, setEobText] = useState('');
  const [eobOpen, setEobOpen] = useState(false);
  const [useAI, setUseAI] = useState(false);
  const [filenames, setFilenames] = useState({ bill: '', eob: '' });
  const [reading, setReading] = useState({ bill: false, eob: false });
  const [activeExample, setActiveExample] = useState('');
  const [pendingExample, setPendingExample] = useState('');
  const [report, setReport] = useState<AnalysisReport | null>(null);
  const [error, setError] = useState('');
  const [validationField, setValidationField] = useState<Field | null>(null);
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | null>(null);
  const revision = useRef(0);
  const [importReset, setImportReset] = useState(0);
  const billInput = useRef<HTMLTextAreaElement>(null);
  const eobInput = useRef<HTMLTextAreaElement>(null);
  const keepBillButton = useRef<HTMLButtonElement>(null);
  const [agentPhase, setAgentPhase] = useState<AgentReviewPhase>(null);
  const agentBridge = useRef<ReturnType<typeof createReviewBridge> | null>(null);
  const currentPage = useRef({ billText, eobText, reading, loading, config, runAnalysis });
  currentPage.current = { billText, eobText, reading, loading, config, runAnalysis };

  useEffect(() => {
    const context = (document as Document & { modelContext?: BrowserModelContext }).modelContext;
    if (typeof context?.registerTool !== 'function') return;
    const bridge = createReviewBridge({
      getState: () => {
        const page = currentPage.current;
        return { revision: revision.current, ready: Boolean(page.billText.trim()) && page.billText.length <= page.config.max_text_length && page.eobText.length <= page.config.max_text_length, busy: page.loading || page.reading.bill || page.reading.eob };
      },
      analyze: (signal) => currentPage.current.runAnalysis(signal),
      onPhase: setAgentPhase,
    });
    agentBridge.current = bridge;
    const leavePage = () => bridge.cancel();
    window.addEventListener('pagehide', leavePage);
    const registration = registerBrowserTools(context, bridge.tools);
    void registration.ready.then((ready) => { if (!ready) bridge.cancel(); });
    return () => { window.removeEventListener('pagehide', leavePage); bridge.cancel(); registration.dispose(); if (agentBridge.current === bridge) agentBridge.current = null; };
  }, []);

  useEffect(() => { if (pendingExample) keepBillButton.current?.focus(); }, [pendingExample]);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/config', { signal: controller.signal, cache: 'no-store' }).then(async (response) => { if (!response.ok) throw new Error(); const data = await response.json() as AppConfig; setConfig(data); }).catch(() => { if (!controller.signal.aborted) setConfigUnavailable(true); });
    return () => { controller.abort(); request.current?.abort();  };
  }, []);

  function invalidate() { revision.current++; agentBridge.current?.cancel(); request.current?.abort(); setLoading(false); setReport(null); setError(''); setValidationField(null); setPendingExample(''); }
  function changeText(field: Field, value: string) { invalidate(); (field === 'bill' ? setBillText : setEobText)(value); setFilenames((current) => ({ ...current, [field]: '' })); setActiveExample(''); }
  function clear(restoreFocus = true) { invalidate(); setBillText(''); setEobText(''); setEobOpen(false); setUseAI(false); setFilenames({ bill: '', eob: '' }); setReading({ bill: false, eob: false }); setActiveExample('');  setImportReset((current) => current + 1); if (restoreFocus) requestAnimationFrame(() => billInput.current?.focus()); }
  function loadExample(id: string) { const example = EXAMPLES.find((item) => item.id === id); if (!example) return; clear(false); setBillText(example.bill_text); setEobText(example.eob_text); setEobOpen(Boolean(example.eob_text)); setActiveExample(id); }
  function chooseExample(id: string) {
    if (reading.bill || reading.eob || (!activeExample && (billText.trim() || eobText.trim()))) { setPendingExample(id); return; }
    loadExample(id);
  }
  function editBill() {
    billInput.current?.focus({ preventScroll: true });
    billInput.current?.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }
  function cancelAgentSharing() {
    agentBridge.current?.cancel();
    requestAnimationFrame(() => billInput.current?.focus({ preventScroll: true }));
  }
  function resolveExample(useExample: boolean) {
    const id = pendingExample;
    if (useExample) loadExample(id); else setPendingExample('');
    requestAnimationFrame(() => document.getElementById(`example-${id}`)?.focus());
  }
  function showValidationError(field: Field, message: string) {
    setValidationField(field); setError(message);
    if (field === 'eob') setEobOpen(true);
    requestAnimationFrame(() => (field === 'bill' ? billInput : eobInput).current?.focus());
  }

  function acceptImport(field: Field, text: string, filename: string) {
    invalidate(); (field === 'bill' ? setBillText : setEobText)(text);
    setFilenames((current) => ({ ...current, [field]: filename })); setActiveExample('');
  }
  function importBusy(field: Field, busy: boolean) {
    if (busy) invalidate();
    setReading((current) => ({ ...current, [field]: busy }));
  }

  async function analyze(event: FormEvent) {
    event.preventDefault(); if (reading.bill || reading.eob) return; invalidate(); await runAnalysis();
  }

  async function runAnalysis(agentSignal?: AbortSignal): Promise<AnalysisReport | null> {
    if (reading.bill || reading.eob || agentSignal?.aborted) return null;
    if (!billText.trim()) { showValidationError('bill', 'Add the itemized bill text or choose an example to get started.'); return null; }
    if (billText.length > config.max_text_length || eobText.length > config.max_text_length) { showValidationError(billText.length > config.max_text_length ? 'bill' : 'eob', `Each document must be under ${config.max_text_length.toLocaleString()} characters. Include just the itemized charges and totals.`); return null; }
    setReport(null); setError(''); setValidationField(null);
    const controller = new AbortController(); request.current = controller; const currentRevision = revision.current; setLoading(true);
    const cancelAgentRequest = () => controller.abort();
    agentSignal?.addEventListener('abort', cancelAgentRequest, { once: true });
    const timeout = setTimeout(() => controller.abort('timeout'), 120000);
    try {
      const response = await fetch('/api/analyze', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bill_text: billText, eob_text: eobText || undefined, use_ai: useAI, consent: useAI }), signal: controller.signal, cache: 'no-store' });
      const data: unknown = await response.json();
      if (!response.ok) { const message = typeof data === 'object' && data !== null && 'error' in data && typeof data.error === 'string' ? data.error : 'The check could not be completed. Review your input and try again.'; throw new Error(message); }
      if (currentRevision === revision.current && !controller.signal.aborted) { setReport(data as AnalysisReport); return data as AnalysisReport; }
      return null;
    } catch (issue) {
      if (currentRevision !== revision.current) return null;
      if (controller.signal.aborted && controller.signal.reason !== 'timeout') return null;
      setError(controller.signal.reason === 'timeout' ? 'This check took too long. Your bill text is still here. Try again, or turn off AI assistance to use the built-in checks.' : issue instanceof TypeError ? 'The checker could not connect. Your bill text is still here. Check your connection and try again.' : issue instanceof Error ? issue.message : 'The check could not be completed. Please try again.');
      return null;
    } finally { clearTimeout(timeout); agentSignal?.removeEventListener('abort', cancelAgentRequest); if (request.current === controller) request.current = null; if (currentRevision === revision.current) setLoading(false); }
  }

  return <>
    <a href="#bill-input" className="skip-link">Skip to your bill</a>
    <SiteHeader home />
    <main className={report ? 'has-report' : undefined}>
      <HomeIntro onExample={() => {
        const needsConfirmation = !activeExample && Boolean(billText.trim() || eobText.trim());
        chooseExample('repeat-visit');
        if (!needsConfirmation) requestAnimationFrame(() => {
          billInput.current?.focus({ preventScroll: true });
          document.getElementById('checker')?.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
        });
      }} />
      <div className="workspace"><section className="bill-workspace" id="checker" aria-labelledby="bill-title"><form onSubmit={(event) => void analyze(event)} aria-busy={loading}>
        <div className="form-heading"><div><h2 id="bill-title">Add your itemized bill</h2><p>Include service dates, descriptions, quantities, charges and the total. Billing codes help when available.</p></div>{(billText || eobText || reading.bill || reading.eob) && <button className="text-button" type="button" onClick={() => clear()}><X size={14} />Clear all</button>}</div>
        <p className="itemized-help">An itemized bill lists each service and its charge. If your statement only shows a balance due, ask your billing office for an itemized bill.</p>
        <DocumentImport field="bill" value={billText} maxLength={config.max_text_length} resetToken={importReset} disabled={loading || reading.bill || reading.eob} onBusyChange={(busy) => importBusy('bill', busy)} onAccept={(text, filename) => acceptImport('bill', text, filename)} />
        <div className="field-toolbar"><label htmlFor="bill-input">Itemized medical bill</label><span className="paste-hint">Or paste / edit text</span></div>
        <textarea id="bill-input" ref={billInput} className="bill-textarea" disabled={reading.bill || reading.eob} value={billText} onChange={(event) => changeText('bill', event.target.value)} maxLength={config.max_text_length + 1} placeholder={'Paste your bill here, including service dates,\nbilling codes, descriptions, quantities and charges.\n\nFor example:\n08/14/2026 | 99213 | Office visit | 1 | $180.00\nTotal charges: $180.00'} aria-describedby={validationField === 'bill' ? 'bill-help form-error' : 'bill-help'} aria-invalid={validationField === 'bill' || undefined} spellCheck={false} />
        <div className="field-help" id="bill-help"><span>{filenames.bill ? <><FileText size={13} />{filenames.bill}</> : 'Photo · PDF · TXT · CSV'}</span><span>{billText.length.toLocaleString()} / {config.max_text_length.toLocaleString()}</span></div>
        <p className="input-privacy"><LockKeyhole size={13} /><span>Remove your name, address and member ID if you can. The extracted text is sent to this app’s server for checking and is not saved by the app. <a href="/privacy/" target="_blank" rel="noopener noreferrer">How your information is handled<span className="sr-only"> (opens in a new tab)</span></a>.</span></p>
        <p className="no-eob-note">No EOB? You can still check this bill. Your insurer’s Explanation of Benefits lets you compare the charges with its allowed amount.</p>
        <div className="eob-section"><button className="eob-toggle" type="button" aria-expanded={eobOpen} aria-controls="eob-fields" disabled={reading.eob} onClick={() => setEobOpen(!eobOpen)}><span>{eobOpen ? <ChevronDown size={17} /> : <Plus size={17} />}{eobText.trim() ? 'Insurance EOB added' : 'Add your insurance EOB'}<span className="optional">Optional</span></span><span className="eob-hint">{eobText.trim() ? 'Included in this check' : 'Compare allowed amounts'}</span></button>{eobOpen && <div id="eob-fields" className="eob-fields"><p>Your Explanation of Benefits should match this bill. Include the allowed amount and patient responsibility for this claim.</p><DocumentImport field="eob" value={eobText} maxLength={config.max_text_length} resetToken={importReset} disabled={loading || reading.bill || reading.eob} onBusyChange={(busy) => importBusy('eob', busy)} onAccept={(text, filename) => acceptImport('eob', text, filename)} /><div className="field-toolbar"><label htmlFor="eob-input">Explanation of Benefits</label></div><textarea id="eob-input" disabled={reading.bill || reading.eob} ref={eobInput} aria-invalid={validationField === 'eob' || undefined} aria-describedby={validationField === 'eob' ? 'form-error' : undefined} value={eobText} onChange={(event) => changeText('eob', event.target.value)} placeholder={'Allowed amount: $240.00\nPatient responsibility: $40.00'} maxLength={config.max_text_length + 1} spellCheck={false} rows={4} />{eobText && !reading.eob && <button className="text-button" type="button" onClick={() => { changeText('eob', ''); setEobOpen(false); }}>Remove EOB</button>}{filenames.eob && <span className="filename"><FileText size={13} />{filenames.eob}</span>}</div>}</div>
        {config.ai_available && <div className="ai-choice"><label><input type="checkbox" checked={useAI} onChange={(event) => { invalidate(); setUseAI(event.target.checked); }} /><span>Include optional AI-assisted checks</span></label><p>By enabling this, you consent to send your bill and EOB text to {config.provider === 'typesafe' && config.extraction_provider === 'openai' ? 'OpenAI for extraction and TypeSafe for structured checks' : providerName(config.provider)}. Their own data-handling policies apply. Leave this off to use the built-in checks on this app’s server.</p></div>}
        {configUnavailable && <p className="inline-note">Some checker settings could not be loaded. You can try the built-in checks or refresh the page.</p>}
        {error && <div className="error-message" id="form-error" role="alert"><Info size={18} /><p>{error}</p></div>}
        {agentPhase && <AgentReview phase={agentPhase} useAI={useAI} onApprove={() => void agentBridge.current?.approve()} onCancel={cancelAgentSharing} />}
        <div className="submit-row"><button className="primary-button" type="submit" disabled={loading || reading.bill || reading.eob}>{loading ? 'Checking your bill…' : 'Check my bill'}{loading ? <span className="loading-dots" aria-hidden="true"><i /><i /><i /></span> : <ArrowRight size={19} />}</button><span className="processing-note">{reading.bill || reading.eob ? 'Finish or cancel the import before checking.' : useAI ? 'Includes AI-assisted checks' : 'Your report appears on this page.'}</span></div>
      </form><div className="loading-status" role="status" aria-live="polite" aria-atomic="true">{loading && <><span>Reviewing the line items and checking the numbers.</span>{useAI && <small>AI-assisted review can take up to a minute.</small>}</>}</div></section>
      <aside className="guide" aria-label="Try an example and learn what gets checked"><div className="demo-heading"><span className="tiny-file"><FileText size={22} strokeWidth={1.5} /></span><h2>Try it without your own bill</h2></div><p className="guide-intro">Choose a fictional bill to see the findings and questions this checker produces.</p>{pendingExample && <div className="example-confirm" role="group" aria-label="Replace your entered bill?"><p role="status">Load “{EXAMPLES.find((example) => example.id === pendingExample)?.name}”? This replaces the bill and EOB you entered.</p><div><button type="button" className="secondary-button" ref={keepBillButton} onClick={() => resolveExample(false)}>Keep my bill</button><button type="button" className="text-button" onClick={() => resolveExample(true)}>Use example</button></div></div>}<div className="example-list">{EXAMPLES.map((example) => <button type="button" id={`example-${example.id}`} key={example.id} className={`example-button ${activeExample === example.id ? 'selected' : ''}`} aria-pressed={activeExample === example.id} onClick={() => chooseExample(example.id)}><span><strong>{example.name}</strong><small>{example.subtitle}</small></span>{activeExample === example.id ? <Check size={18} /> : <ArrowRight size={18} />}</button>)}</div><span className="synthetic-note">Examples are fictional and include intentional errors.</span><div className="what-checks"><h3>What this checker looks for</h3><ul><li><Check size={15} />Repeated services and unusual quantities</li><li><Check size={15} />Charges that may already be included in another service</li><li><Check size={15} />Code descriptions and totals that do not match</li><li><Check size={15} />Billed charges above the EOB allowance</li></ul><p>{config.ai_available ? 'Built-in rules check common patterns. Optional AI assistance helps assess ambiguous descriptions. Other errors may be missed.' : 'These checks cover common patterns and a limited set of billing codes. They may miss other errors.'}</p><a className="methodology-link" href="/how-it-works/" target="_blank" rel="noopener noreferrer">How the checks and estimate work<ArrowRight size={15} /><span className="sr-only"> (opens in a new tab)</span></a></div></aside></div>
      {report && <Results key={revision.current} report={report} onClear={() => clear()} onEdit={editBill} focusOnMount={agentPhase !== 'ready'} />}
      <div className="privacy-footer"><LockKeyhole size={15} /><p>Files are read on your device. Extracted text is processed in memory on this app’s server and is not saved by Medical Bill Checker. Optional AI processing is disclosed before use. Hosting and AI providers may have their own retention policies.</p></div>
      {!report && <HomeEducation />}
    </main>
    <SiteFooter home />
  </>;
}
