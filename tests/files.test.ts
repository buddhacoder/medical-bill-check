import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boundedDimensions, readDocument, visualPdfRows } from '../src/files';
import { bounded, OcrReader } from '../src/ocr';

const pdfMock = vi.hoisted(() => ({ getDocument: vi.fn() }));
vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {},
  OPS: { paintImageXObject: 85, paintInlineImageXObject: 86, paintImageMaskXObject: 83 },
  getDocument: pdfMock.getDocument,
}));

type Packet = { jobId: string; action: string; payload: Record<string, unknown> };
class MockWorker {
  static instances: MockWorker[] = [];
  static stallAction = '';
  static failAction = '';
  static recognizedText = '2026-08-14 99213 Office visit 1 $180.00\nTotal: $180.00';
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  packets: Packet[] = [];
  terminated = false;
  constructor(readonly url: string) { MockWorker.instances.push(this); }
  postMessage(packet: Packet) {
    this.packets.push(packet);
    if (packet.action === MockWorker.stallAction) return;
    queueMicrotask(() => {
      if (this.terminated) return;
      this.onmessage?.({ data: { jobId: packet.jobId, status: packet.action === MockWorker.failAction ? 'reject' : 'resolve',
        data: packet.action === 'recognize' ? { text: MockWorker.recognizedText } : {} } });
    });
  }
  terminate() { this.terminated = true; }
}

function fakeCanvas() {
  return {
    width: 900, height: 1200,
    getContext: () => ({ fillRect: vi.fn(), drawImage: vi.fn() }),
    toBlob: (callback: (blob: Blob) => void) => callback(new Blob(['synthetic image'])),
  } as unknown as HTMLCanvasElement;
}

function fakePdfPage(text: string, withImage = false) {
  return {
    getTextContent: async () => ({ items: [{ str: text, transform: [1, 0, 0, 1, 30, 600] }] }),
    getOperatorList: async () => ({ fnArray: withImage ? [85] : [] }),
    getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
    render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
    cleanup: vi.fn(),
  };
}

beforeEach(() => {
  MockWorker.instances = [];
  MockWorker.stallAction = '';
  MockWorker.failAction = '';
  MockWorker.recognizedText = '2026-08-14 99213 Office visit 1 $180.00\nTotal: $180.00';
  vi.stubGlobal('Worker', MockWorker);
  vi.stubGlobal('location', { origin: 'https://bill.example' });
  vi.stubGlobal('document', { createElement: () => fakeCanvas() });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('bounded document imports', () => {
  it('reads plain text without starting OCR', async () => {
    await expect(readDocument(new File(['Office visit $180\nTotal $180'], 'bill.txt'), 20000)).resolves.toEqual({
      text: 'Office visit $180\nTotal $180', usedOcr: false, pageCount: 1,
    });
    expect(MockWorker.instances).toHaveLength(0);
  });

  it('rejects oversized documents/photos, HEIC, empty and excessively long text before OCR', async () => {
    const oversized = (name: string, bytes: number) => ({ name, size: bytes, type: '' }) as File;
    await expect(readDocument(oversized('bill.pdf', 5 * 1024 * 1024 + 1), 20000)).rejects.toThrow('5 MB');
    await expect(readDocument(oversized('bill.jpg', 15 * 1024 * 1024 + 1), 20000)).rejects.toThrow('15 MB');
    await expect(readDocument(new File(['photo'], 'bill.heic'), 20000)).rejects.toThrow('HEIC');
    await expect(readDocument(new File(['   '], 'bill.txt'), 20000)).rejects.toThrow('no readable text');
    await expect(readDocument(new File(['bill total $180'], 'bill.txt'), 5)).rejects.toThrow('too long');
    expect(MockWorker.instances).toHaveLength(0);
  });

  it('reconstructs a column-first text PDF in charge-row order', async () => {
    const item = (str: string, x: number, y: number) => ({ str, transform: [1, 0, 0, 1, x, y] });
    expect(visualPdfRows([item('$80', 300, 500), item('$180', 300, 550), item('Office visit', 10, 550), item('Lab test', 10, 500)]))
      .toBe('Office visit $180\nLab test $80');
  });

  it('does not drop scanned charges from a PDF page with a selectable header', async () => {
    const page = fakePdfPage('This is a selectable medical bill header with no charge rows', true);
    const destroy = vi.fn(async () => {});
    pdfMock.getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 1, getPage: async () => page }), destroy });
    const result = await readDocument(new File(['synthetic PDF'], 'mixed.pdf'), 20000);
    expect(result).toEqual({ text: MockWorker.recognizedText, usedOcr: true, pageCount: 1 });
    expect(destroy).toHaveBeenCalledOnce();
    expect(MockWorker.instances[0].terminated).toBe(true);
  });

  it('preserves text pages and scanned pages in sequence without combining duplicate OCR/text content', async () => {
    const pages = [fakePdfPage('Text-only page: office visit $40.00'), fakePdfPage('Selectable scan header here', true)];
    pdfMock.getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 2, getPage: async (n: number) => pages[n - 1] }), destroy: vi.fn(async () => {}) });
    const result = await readDocument(new File(['synthetic PDF'], 'mixed.pdf'), 20000);
    expect(result.text).toBe(`Text-only page: office visit $40.00\n\n${MockWorker.recognizedText}`);
    expect(result.pageCount).toBe(2);
  });

  it('rejects a six-scan PDF instead of returning the first five as a complete bill', async () => {
    const destroy = vi.fn(async () => {});
    pdfMock.getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 6, getPage: async () => fakePdfPage('', true) }), destroy });
    await expect(readDocument(new File(['synthetic PDF'], 'long.pdf'), 20000)).rejects.toThrow('more than 5');
    expect(destroy).toHaveBeenCalledOnce();
    expect(MockWorker.instances[0].terminated).toBe(true);
  });

  it('rejects a blank scanned page without asserting that no errors were found', async () => {
    MockWorker.recognizedText = '   ';
    pdfMock.getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 1, getPage: async () => fakePdfPage('', true) }), destroy: vi.fn(async () => {}) });
    await expect(readDocument(new File(['synthetic PDF'], 'blank.pdf'), 20000)).rejects.toThrow('PDF page 1');
    expect(MockWorker.instances[0].terminated).toBe(true);
  });

  it('caps camera canvases by both pixel count and longest side', () => {
    for (const [width, height] of [[12000, 9000], [5000, 30000], [2000, 2000]]) {
      const size = boundedDimensions(width, height);
      expect(size.width * size.height).toBeLessThanOrEqual(4_000_000);
      expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(2400);
      expect(size.width / size.height).toBeCloseTo(width / height, 2);
    }
    expect(() => boundedDimensions(0, 500)).toThrow('dimensions');
  });
});

describe('OCR lifetime and privacy', () => {
  it('observes a late read rejection even when the signal was already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    let fail!: (error: Error) => void;
    const pending = new Promise<never>((_resolve, reject) => { fail = reject; });
    await expect(bounded(pending, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    fail(new Error('read failed after cancellation'));
    // Vitest reports unhandled rejections; let the delayed rejection settle.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it('terminates the native worker immediately when canceled during initialization', async () => {
    MockWorker.stallAction = 'loadLanguage';
    const controller = new AbortController();
    const reader = new OcrReader({ signal: controller.signal });
    const reading = reader.read(fakeCanvas());
    const outcome = expect(reading).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(MockWorker.instances[0].packets.some((p) => p.action === 'loadLanguage')).toBe(true));
    controller.abort();
    expect(MockWorker.instances[0].terminated).toBe(true);
    await outcome;
  });

  it('terminates after a stalled initialization timeout', async () => {
    vi.useFakeTimers();
    MockWorker.stallAction = 'load';
    const reader = new OcrReader();
    const outcome = expect(reader.read(fakeCanvas())).rejects.toThrow('too long');
    await vi.advanceTimersByTimeAsync(60_001);
    await outcome;
    expect(MockWorker.instances[0].terminated).toBe(true);
  });

  it('cleans up failed initialization without exposing upstream error payloads', async () => {
    MockWorker.failAction = 'loadLanguage';
    const reader = new OcrReader();
    await expect(reader.read(fakeCanvas())).rejects.toThrow('could not read this page');
    expect(MockWorker.instances[0].terminated).toBe(true);
  });

  it('uses self-hosted assets with trained-data storage explicitly disabled', async () => {
    const reader = new OcrReader();
    await reader.read(fakeCanvas());
    const worker = MockWorker.instances[0];
    expect(worker.url).toBe('/ocr/worker.min.js');
    expect(worker.packets.find((p) => p.action === 'loadLanguage')?.payload.options).toMatchObject({
      langPath: 'https://bill.example/ocr/lang', cacheMethod: 'none',
    });
    expect(worker.packets.find((p) => p.action === 'load')?.payload.options).toMatchObject({ corePath: 'https://bill.example/ocr/core' });
    reader.dispose();
    expect(worker.terminated).toBe(true);
  });
});
