import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { bounded, OcrReader, throwIfAborted, type ReadOptions } from './ocr';

const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_PAGES = 20;
const MAX_SCANNED_PAGES = 5;
const MAX_CANVAS_SIDE = 2400;
const MAX_CANVAS_PIXELS = 4_000_000;

export interface DocumentReadResult { text: string; usedOcr: boolean; pageCount: number }
export type { ReadOptions } from './ocr';

export function boundedDimensions(width: number, height: number): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('This image has no readable dimensions. Try a different photo.');
  }
  const scale = Math.min(1, MAX_CANVAS_SIDE / Math.max(width, height), Math.sqrt(MAX_CANVAS_PIXELS / (width * height)));
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
}

function createCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  Object.assign(canvas, boundedDimensions(width, height));
  return canvas;
}

async function photoCanvas(file: File, signal: AbortSignal): Promise<HTMLCanvasElement> {
  let bitmap: ImageBitmap | null = null;
  let element: HTMLImageElement | null = null;
  let url: string | null = null;
  let complete = false;
  try {
    let source: CanvasImageSource;
    let width: number;
    let height: number;
    if (typeof createImageBitmap === 'function') {
      const decoding = createImageBitmap(file, { imageOrientation: 'from-image' });
      // Image decoding cannot be aborted; close a bitmap that arrives after cancel.
      void decoding.then((value) => { if (complete) value.close(); }, () => {});
      bitmap = await bounded(decoding, signal);
      source = bitmap;
      width = bitmap.width;
      height = bitmap.height;
    } else {
      element = new Image();
      url = URL.createObjectURL(file);
      element.src = url;
      await bounded(element.decode(), signal);
      source = element;
      width = element.naturalWidth;
      height = element.naturalHeight;
    }
    throwIfAborted(signal);
    const canvas = createCanvas(width, height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Image reading is not available in this browser. Paste the bill text instead.');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas;
  } catch (error) {
    throwIfAborted(signal);
    if (error instanceof Error && (error.message.includes('too long') || error.message.includes('this browser'))) throw error;
    throw new Error('We couldn’t open this image. Choose a clear JPG, PNG or WebP photo, or paste the text.');
  } finally {
    complete = true;
    bitmap?.close();
    if (element) element.src = '';
    if (url) URL.revokeObjectURL(url);
  }
}

interface PdfTextItem { str: string; transform: number[] }

/** PDF streams are often column-first; reconstruct rows in visible reading order. */
export function visualPdfRows(items: readonly unknown[]): string {
  const rows: { y: number; parts: { x: number; value: string }[] }[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object' || !('str' in item) || !('transform' in item)) continue;
    const text = item as PdfTextItem;
    if (typeof text.str !== 'string' || !text.str.trim() || !Array.isArray(text.transform)) continue;
    const y = text.transform[5] ?? 0;
    const x = text.transform[4] ?? 0;
    let row = rows.find((candidate) => Math.abs(candidate.y - y) <= 3);
    if (!row) { row = { y, parts: [] }; rows.push(row); }
    row.parts.push({ x, value: text.str });
  }
  return rows.sort((a, b) => b.y - a.y).map((row) => row.parts.sort((a, b) => a.x - b.x).map((part) => part.value).join(' ')).join('\n');
}

function checkLength(text: string, maxTextLength: number): void {
  if (text.length > maxTextLength) throw new Error(`This document is too long. Use just the itemized charges and total (up to ${maxTextLength.toLocaleString()} characters).`);
}

/** Reads only on this device. Nothing is submitted or persisted by this function. */
export async function readDocument(file: File, maxTextLength: number, options: ReadOptions = {}): Promise<DocumentReadResult> {
  const extension = file.name.split('.').pop()?.toLowerCase();
  const isPhoto = ['jpg', 'jpeg', 'png', 'webp'].includes(extension ?? '') || ['image/jpeg', 'image/png', 'image/webp'].includes(file.type);
  if (['heic', 'heif'].includes(extension ?? '') || /image\/hei[cf]/i.test(file.type)) {
    throw new Error('This photo is in HEIC format. Save or share it as a JPG, take a screenshot, or paste the text from your Photos app.');
  }
  if (!isPhoto && !['txt', 'csv', 'pdf'].includes(extension ?? '')) {
    throw new Error('Choose a JPG, PNG or WebP photo, a PDF, or a TXT/CSV file.');
  }
  if (file.size > (isPhoto ? MAX_IMAGE_BYTES : MAX_DOCUMENT_BYTES)) {
    throw new Error(`This ${isPhoto ? 'photo' : 'file'} is larger than ${isPhoto ? '15' : '5'} MB. Choose a smaller file or paste the itemized charges.`);
  }
  throwIfAborted(options.signal);
  const operation = new AbortController();
  const abort = () => operation.abort(options.signal?.reason ?? new DOMException('Reading canceled.', 'AbortError'));
  options.signal?.addEventListener('abort', abort, { once: true });
  const totalTimer = setTimeout(() => operation.abort(new Error('Reading took too long. Try one clear page at a time, or paste the text.')), 180_000);
  const signal = operation.signal;
  const resources: { reader: OcrReader | null } = { reader: null };
  const recognize = async (canvas: HTMLCanvasElement, label: string) => {
    try {
      if (!resources.reader) {
        throwIfAborted(signal);
        resources.reader = new OcrReader({ signal, onProgress: options.onProgress });
      }
      return await resources.reader.read(canvas, label);
    } finally {
      canvas.width = canvas.height = 0;
    }
  };
  try {
    let text = '';
    let pageCount = 1;
    let usedOcr = false;
    if (isPhoto) {
      options.onProgress?.('Preparing your photo on this device…');
      text = await recognize(await photoCanvas(file, signal), 'Reading your photo');
      usedOcr = true;
    } else if (extension === 'pdf') {
      options.onProgress?.('Opening your PDF on this device…');
      const pdfjs = await bounded(import('pdfjs-dist'), signal);
      pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker;
      const data = new Uint8Array(await bounded(file.arrayBuffer(), signal));
      const task = pdfjs.getDocument({ data });
      const cancelPdf = () => { void task.destroy().catch(() => {}); };
      signal.addEventListener('abort', cancelPdf, { once: true });
      try {
        const pdf = await bounded(task.promise, signal);
        pageCount = pdf.numPages;
        if (pageCount > MAX_PAGES) throw new Error('This PDF has more than 20 pages. Choose only the itemized bill pages or paste their text.');
        const pages: string[] = [];
        let scannedPages = 0;
        for (let pageNumber = 1; pageNumber <= pageCount; pageNumber++) {
          throwIfAborted(signal);
          options.onProgress?.(`Reading PDF page ${pageNumber} of ${pageCount}…`);
          const page = await bounded(pdf.getPage(pageNumber), signal);
          try {
            const content = await bounded(page.getTextContent(), signal);
            const operatorList = await bounded(page.getOperatorList(), signal);
            const rows = visualPdfRows(content.items);
            // Text-bearing pages can contain an embedded scan of the charges.
            // OCR the entire page whenever an image is present, rather than importing
            // only its selectable header or footer. Logos count conservatively.
            const imageOperators = new Set([pdfjs.OPS.paintImageXObject, pdfjs.OPS.paintInlineImageXObject, pdfjs.OPS.paintImageMaskXObject]);
            const needsOcr = rows.trim().length < 20 || operatorList.fnArray.some((op: number) => imageOperators.has(op));
            if (needsOcr) {
              if (++scannedPages > MAX_SCANNED_PAGES) throw new Error('This PDF has more than 5 pages that need image reading. Split it into smaller PDFs, or add photos one page at a time.');
              usedOcr = true;
              const viewport = page.getViewport({ scale: 2.5 });
              const dimensions = boundedDimensions(viewport.width, viewport.height);
              const scaledViewport = page.getViewport({ scale: 2.5 * Math.min(dimensions.width / viewport.width, dimensions.height / viewport.height) });
              const canvas = createCanvas(scaledViewport.width, scaledViewport.height);
              const render = page.render({ canvas, viewport: scaledViewport });
              const cancelRender = () => render.cancel();
              signal.addEventListener('abort', cancelRender, { once: true });
              let pageText: string;
              try {
                await bounded(render.promise, signal);
                pageText = await recognize(canvas, `Reading scanned page ${pageNumber} of ${pageCount}`);
              } finally {
                render.cancel();
                signal.removeEventListener('abort', cancelRender);
                canvas.width = canvas.height = 0;
              }
              if (!pageText.trim()) throw new Error(`We couldn’t find readable text on PDF page ${pageNumber}. Choose a clearer scan or paste that page’s text; no pages have been added.`);
              pages.push(pageText);
            } else {
              pages.push(rows);
            }
            checkLength(pages.join('\n\n'), maxTextLength);
          } finally {
            page.cleanup();
          }
        }
        text = pages.join('\n\n');
      } catch (error) {
        throwIfAborted(signal);
        if (error instanceof Error && ['PasswordException', 'InvalidPDFException', 'MissingPDFException'].includes(error.name)) {
          throw new Error('We couldn’t open this PDF. It may be password protected or damaged. Save an unlocked copy or paste its text.');
        }
        throw error;
      } finally {
        signal.removeEventListener('abort', cancelPdf);
        await task.destroy();
      }
    } else {
      text = await bounded(file.text(), signal);
    }
    throwIfAborted(signal);
    if (!text.trim()) throw new Error(usedOcr ? 'No readable text was found. Try an upright photo in good light with the whole page in focus, or paste the text.' : 'This file has no readable text. Choose another file or paste your bill.');
    checkLength(text, maxTextLength);
    return { text, usedOcr, pageCount };
  } finally {
    resources.reader?.dispose();
    clearTimeout(totalTimer);
    options.signal?.removeEventListener('abort', abort);
  }
}
