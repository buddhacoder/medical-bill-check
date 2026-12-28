import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Camera, Check, ChevronDown, FileText, Upload, X } from 'lucide-react';
import { readDocument } from './files';

type Field = 'bill' | 'eob';
type Candidate = { text: string; name: string; usedOcr: boolean; pageCount: number; preview: string | null };
interface Props {
  field: Field;
  value: string;
  maxLength: number;
  resetToken: number;
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
  onAccept: (text: string, filename: string) => void;
}

/** A document is never submitted here. Reading and review stay in browser memory. */
export function DocumentImport({ field, value, maxLength, resetToken, disabled, onBusyChange, onAccept }: Props) {
  const [candidate, setCandidate] = useState<Candidate | null>(null);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [mode, setMode] = useState<'append' | 'replace'>('append');
  const uploadInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const photoButton = useRef<HTMLButtonElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const controller = useRef<AbortController | null>(null);
  const previewUrl = useRef<string | null>(null);
  const busyCallback = useRef(onBusyChange);
  busyCallback.current = onBusyChange;
  const name = field === 'bill' ? 'bill' : 'EOB';

  function release() {
    controller.current?.abort(); controller.current = null;
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = null;
  }
  useEffect(() => {
    release(); setCandidate(null); setProgress(''); setError(''); setNotice(''); setConfirmed(false);
    busyCallback.current(false);
    return release;
  }, [resetToken]);
  useEffect(() => {
    if (candidate) {
      reviewHeading.current?.focus({ preventScroll: true });
      reviewHeading.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
  }, [Boolean(candidate)]);

  function cancel() {
    release(); setCandidate(null); setProgress(''); setError(''); setConfirmed(false);
    setNotice(`Import cancelled.${value.trim() ? ` Your existing ${name} text is unchanged.` : ''}`);
    onBusyChange(false); requestAnimationFrame(() => photoButton.current?.focus({ preventScroll: true }));
  }

  async function selectFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]; event.target.value = ''; if (!file) return;
    release(); const current = new AbortController(); controller.current = current;
    setCandidate(null); setConfirmed(false); setError(''); setNotice(''); setMode('append');
    setProgress('Opening your document…'); onBusyChange(true);
    try {
      const result = await readDocument(file, maxLength, { signal: current.signal, onProgress: (message) => { if (!current.signal.aborted) setProgress(message); } });
      if (current.signal.aborted) return;
      const preview = /^(image\/(jpeg|png|webp))$/.test(file.type) ? URL.createObjectURL(file) : null;
      previewUrl.current = preview;
      setCandidate({ ...result, name: file.name, preview }); setProgress('');
    } catch (issue) {
      if (current.signal.aborted) return;
      setError(`${issue instanceof Error ? issue.message : 'This file could not be read. Try another file or paste its text.'}${value.trim() ? ` Your previous ${name} text is still in the form.` : ''}`);
      setProgress(''); onBusyChange(false);
    }
  }

  const combined = candidate ? (value.trim() && mode === 'append' ? `${value.trimEnd()}\n\n${candidate.text.trim()}` : candidate.text.trim()) : '';
  const tooLong = combined.length > maxLength;
  function accept() {
    if (!candidate || !confirmed || !combined || tooLong) return;
    const filename = candidate.name;
    onAccept(combined, filename);
    release(); setCandidate(null); setProgress(''); setConfirmed(false); onBusyChange(false);
    setNotice(`${name === 'bill' ? 'Bill' : 'EOB'} text added. You can add another page or check your bill.`);
    requestAnimationFrame(() => photoButton.current?.focus({ preventScroll: true }));
  }

  return <div className="document-import">
    <div className="document-actions">
      <button ref={photoButton} className="capture-button" type="button" disabled={disabled} onClick={() => cameraInput.current?.click()}><Camera size={21} />{field === 'bill' ? 'Take a photo' : 'Photograph EOB'}</button>
      <button className="upload-button" type="button" disabled={disabled} onClick={() => uploadInput.current?.click()}><Upload size={18} />{field === 'bill' ? 'Upload a file' : 'Upload EOB'}</button>
      <input ref={cameraInput} className="sr-only" type="file" accept="image/*" capture="environment" tabIndex={-1} aria-label={field === 'bill' ? 'Photograph medical bill' : 'Photograph insurance EOB'} onChange={(event) => void selectFile(event)} />
      <input ref={uploadInput} className="sr-only" type="file" accept=".txt,.csv,.pdf,.jpg,.jpeg,.png,.webp,text/plain,text/csv,application/pdf,image/jpeg,image/png,image/webp" tabIndex={-1} aria-label={field === 'bill' ? 'Upload medical bill' : 'Upload insurance EOB'} onChange={(event) => void selectFile(event)} />
    </div>
    <p className="import-help">{value.trim() ? 'More pages? Add them one at a time without losing your text.' : 'Use your camera, choose a photo or PDF, or paste text below.'} Photos stay on your device.</p>
    <details className="photo-tips"><summary>Tips for a readable photo<ChevronDown size={16} /></summary><p>Lay the page flat in good light. Hold your phone directly above it and include all the charges and the total. Avoid shadows and glare. Photograph one page at a time.</p><p>Printed English text works best. JPG, PNG and WebP photos: up to 15 MB. PDFs, TXT and CSV: up to 5 MB. PDFs: up to 20 pages, including 5 scanned pages. For an HEIC photo, export a JPG or use a screenshot.</p></details>
    <div role="status" aria-live="polite" aria-atomic="true" className="import-status">{progress && <p>{progress}</p>}{notice && <p><Check size={16} />{notice}</p>}</div>
    {progress && <div className="reading-actions"><p>Reading on this device. The first photo may take a little longer while the reader loads. Keep this page open.</p><button className="secondary-button" type="button" onClick={cancel}><X size={16} />Cancel import</button></div>}
    {error && <p className="import-error" role="alert">{error}</p>}
    {candidate && <section className="import-review" aria-labelledby={`${field}-review-heading`}>
      <div className="import-review-heading"><h3 id={`${field}-review-heading`} ref={reviewHeading} tabIndex={-1}>Review {name} text</h3><span><FileText size={15} />{candidate.pageCount} {candidate.pageCount === 1 ? 'page' : 'pages'}</span></div>
      <p>Compare this text with your document. Correct missing or misread dates, quantities and amounts before adding it. {candidate.usedOcr && 'Photo recognition can mix up digits or miss a line.'}</p>
      <p className="import-filename">{candidate.name}</p>
      {candidate.preview && <details className="original-photo"><summary>View original photo<ChevronDown size={16} /></summary><img src={candidate.preview} alt={`Original ${name} photo`} /><a href={candidate.preview} target="_blank" rel="noopener noreferrer">Open photo to zoom<span className="sr-only"> (opens in a new tab)</span></a></details>}
      <label htmlFor={`${field}-import-text`}>Text read from your {name}</label>
      <textarea id={`${field}-import-text`} rows={9} value={candidate.text} spellCheck={false} maxLength={maxLength + 1} onChange={(event) => { setCandidate({ ...candidate, text: event.target.value }); setConfirmed(false); }} aria-describedby={`${field}-review-note`} />
      <p id={`${field}-review-note`} className="import-help">Remove names, addresses and member IDs if you can. Nothing has been sent for checking yet.</p>
      {value.trim() && <fieldset className="import-mode"><legend>How should this text be added?</legend><label><input type="radio" name={`${field}-import-mode`} checked={mode === 'append'} onChange={() => { setMode('append'); setConfirmed(false); }} />Add a page</label><label><input type="radio" name={`${field}-import-mode`} checked={mode === 'replace'} onChange={() => { setMode('replace'); setConfirmed(false); }} />Replace existing text</label><p>{mode === 'append' ? 'Keep your existing text and add these lines at the end. Do not add the same page twice.' : `Your existing ${name} text will be replaced when you confirm below.`}</p></fieldset>}
      <label className="review-confirm"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} /><span>I checked the dates, quantities and amounts against my document</span></label>
      {tooLong && <p className="import-error" role="alert">The combined text is too long. Keep just the itemized charges and total, up to {maxLength.toLocaleString()} characters.</p>}
      <div className="review-actions"><button type="button" className="primary-button" disabled={!confirmed || !combined || tooLong} onClick={accept}><Check size={18} />{value.trim() && mode === 'append' ? 'Add to existing text' : 'Use this text'}</button><button type="button" className="secondary-button" onClick={cancel}>Cancel import</button></div>
    </section>}
  </div>;
}
