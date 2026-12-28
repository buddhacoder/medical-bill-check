import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const root = new URL('../public/ocr/', import.meta.url);
const library = dirname(require.resolve('tesseract.js/package.json'));
const core = dirname(require.resolve('tesseract.js-core/package.json'));
const language = dirname(require.resolve('@tesseract.js-data/eng/package.json'));
await Promise.all(['core', 'lang', 'licenses'].map((folder) => mkdir(new URL(`${folder}/`, root), { recursive: true })));
await copyFile(join(library, 'dist/worker.min.js'), new URL('worker.min.js', root));
// All LSTM variants are needed: the worker chooses the best one the device supports.
for (const variant of ['lstm', 'simd-lstm', 'relaxedsimd-lstm']) {
  for (const extension of ['wasm', 'wasm.js']) {
    const file = `tesseract-core-${variant}.${extension}`;
    await copyFile(join(core, file), new URL(`core/${file}`, root));
  }
}
await copyFile(join(language, '4.0.0_best_int/eng.traineddata.gz'), new URL('lang/eng.traineddata.gz', root));
await copyFile(join(library, 'LICENSE.md'), new URL('licenses/tesseract-js.txt', root));
await copyFile(join(core, 'LICENSE'), new URL('licenses/tesseract-core.txt', root));
// The English upstream data uses the same full Apache-2.0 license text.
await copyFile(join(core, 'LICENSE'), new URL('licenses/english-trained-data.txt', root));
await writeFile(new URL('licenses/NOTICE.txt', root), [
  'Tesseract.js 7.0.0 and its core: Apache-2.0; see accompanying licenses.',
  'English trained data: @tesseract.js-data/eng 1.0.0, 4.0.0_best_int.',
  'Data source: https://github.com/naptha/tessdata (Apache-2.0).',
  'The npm distribution declares MIT; underlying trained data retains its upstream license.',
  'Language data license: https://github.com/naptha/tessdata/blob/gh-pages/LICENSE',
  'All OCR assets are served by this application; no runtime CDN is used.',
  '',
].join('\n'));
console.log('Prepared self-hosted OCR worker, three device-compatible cores, English data and licenses.');
