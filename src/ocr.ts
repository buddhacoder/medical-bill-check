export interface ReadOptions {
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new DOMException('Reading canceled.', 'AbortError');
}

/** Bound every asynchronous read, including failures that never settle upstream. */
export function bounded<T>(promise: Promise<T>, signal: AbortSignal | undefined, timeoutMs = 30_000): Promise<T> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); };
    const abort = () => { cleanup(); reject(signal?.reason ?? new DOMException('Reading canceled.', 'AbortError')); };
    if (signal?.aborted) { void promise.catch(() => {}); abort(); return; }
    signal?.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => {
      cleanup();
      reject(new Error('Reading this page took too long. Try a clearer photo of one page, or paste its text.'));
    }, timeoutMs);
    promise.then((value) => { cleanup(); resolve(value); }, (error) => { cleanup(); reject(error); });
  });
}

type PendingJob = { resolve: (value: unknown) => void; reject: (error: Error) => void };

/**
 * Thin adapter for the pinned Tesseract 7 worker protocol. Its public createWorker
 * hides the native worker until initialization finishes; owning it immediately
 * lets Cancel terminate downloads/initialization as well as active recognition.
 * Keep this protocol in sync with src/createWorker.js when upgrading Tesseract.
 */
export class OcrReader {
  private worker: Worker | null = null;
  private ready: Promise<void> | null = null;
  private pending = new Map<string, PendingJob>();
  private sequence = 0;
  private stopped = false;
  private progressLabel = 'Reading photo';
  private readonly onAbort = () => this.dispose();

  constructor(private readonly options: ReadOptions = {}) {
    options.signal?.addEventListener('abort', this.onAbort, { once: true });
  }

  private async initialize(): Promise<void> {
    throwIfAborted(this.options.signal);
    if (this.stopped) throw new DOMException('Reading canceled.', 'AbortError');
    this.options.onProgress?.('Loading text recognition on your device…');
    this.worker = new Worker('/ocr/worker.min.js');
    this.worker.onmessage = (event: MessageEvent) => {
      const { jobId, status, data } = event.data ?? {};
      const job = this.pending.get(jobId);
      if (!job) return;
      if (status === 'progress') {
        if (data?.status === 'recognizing text' && Number.isFinite(data.progress)) {
          this.options.onProgress?.(`${this.progressLabel}… ${Math.round(Math.min(1, Math.max(0, data.progress)) * 100)}%`);
        }
      } else if (status === 'resolve') {
        this.pending.delete(jobId);
        job.resolve(data);
      } else if (status === 'reject') {
        this.pending.delete(jobId);
        // Upstream payloads may contain document content or paths: do not expose them.
        job.reject(new Error('Text recognition could not read this page. Try a clearer, upright photo or paste the text.'));
      }
    };
    this.worker.onerror = (event) => {
      event.preventDefault();
      for (const job of this.pending.values()) job.reject(new Error('Text recognition could not start. Check your connection and try again, or paste the text.'));
      this.pending.clear();
    };
    await this.job('load', { options: { lstmOnly: true, corePath: new URL('/ocr/core', location.origin).href, logging: false } });
    await this.job('loadLanguage', { langs: 'eng', options: {
      langPath: new URL('/ocr/lang', location.origin).href, gzip: true, lstmOnly: true, cacheMethod: 'none',
    } });
    await this.job('initialize', { langs: 'eng', oem: 1, config: {} });
    await this.job('setParameters', { params: { preserve_interword_spaces: '1', user_defined_dpi: '300', tessedit_pageseg_mode: '6' } });
  }

  private job(action: string, payload: unknown): Promise<unknown> {
    throwIfAborted(this.options.signal);
    if (!this.worker || this.stopped) return Promise.reject(new DOMException('Reading canceled.', 'AbortError'));
    const jobId = `read-${++this.sequence}`;
    const promise = new Promise<unknown>((resolve, reject) => {
      this.pending.set(jobId, { resolve, reject });
      this.worker!.postMessage({ workerId: 'bill-reader', jobId, action, payload });
    });
    return bounded(promise, this.options.signal, 60_000);
  }

  async read(canvas: HTMLCanvasElement, label = 'Reading photo'): Promise<string> {
    this.progressLabel = label;
    this.ready ??= this.initialize();
    try {
      await this.ready;
      throwIfAborted(this.options.signal);
      this.options.onProgress?.(`${label}…`);
      const blob = await bounded(new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => {
        if (value) resolve(value);
        else reject(new Error('This image could not be prepared. Try a different photo.'));
      }, 'image/png')), this.options.signal);
      const image = new Uint8Array(await bounded(blob.arrayBuffer(), this.options.signal));
      const result = await this.job('recognize', { image, options: { rotateAuto: true }, output: { text: true, blocks: false } });
      if (!result || typeof result !== 'object' || !('text' in result) || typeof result.text !== 'string') {
        throw new Error('No readable text was returned. Try a clearer photo or paste the text.');
      }
      return result.text;
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  dispose(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.options.signal?.removeEventListener('abort', this.onAbort);
    this.worker?.terminate();
    this.worker = null;
    for (const job of this.pending.values()) job.reject(new DOMException('Reading canceled.', 'AbortError'));
    this.pending.clear();
  }
}
