import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import fontkit from '../before-after-tsukurukun/vendor/fontkit-1.1.1.min.js';
import { fitPerspective, fitPhotoAlignment } from '../before-after-tsukurukun/perspective.js';
import { photoByteLimit } from '../before-after-tsukurukun/report-pdf.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const publicFiles = [
  'index.html', 'manifest.webmanifest', 'sw.js', 'shared/shell.css', 'shared/shell.js', 'shared/tool-ui.css',
  'icons/app-icon.svg', 'receipt/index.html', 'receipt/style.css', 'receipt/app.js',
  'estimate/index.html', 'estimate/style.css', 'estimate/app.js',
  'merchant-calculator/index.html', 'merchant-calculator/style.css',
  'merchant-calculator/app.js', 'merchant-calculator/manifest.webmanifest',
  'before-after-tsukurukun/index.html', 'before-after-tsukurukun/style.css', 'before-after-tsukurukun/report-pdf.js', 'before-after-tsukurukun/perspective.js',
  'before-after-tsukurukun/vendor/pdf-lib-1.17.1.min.js', 'before-after-tsukurukun/vendor/fontkit-1.1.1.min.js',
  'before-after-tsukurukun/vendor/mplus-1p-regular.woff', 'before-after-tsukurukun/vendor/licenses.txt', 'settings/index.html',
  'checklist/index.html', 'checklist/app.js', 'checklist/reorder.js', 'checklist/store.js', 'checklist/photos.js', 'checklist/links.js', 'checklist/pdf.js', 'checklist/style.css',
  'inventory/index.html', 'inventory/app.js', 'inventory/style.css',
  'inventory/store.js', 'inventory/scanner.js',
  'inventory/vendor/zxing-browser-0.2.1.min.js', 'inventory/vendor/zxing-library-0.23.0.min.js',
  'inventory/vendor/ZXING-BROWSER-LICENSE.txt', 'inventory/vendor/ZXING-LIBRARY-LICENSE.txt',
  'inventory/vendor/TS-CUSTOM-ERROR-LICENSE.txt',
];
const checksum = bytes => createHash('sha256').update(bytes).digest('hex');
const filesUnder = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? filesUnder(path.join(dir, entry.name)).map(p => entry.name + '/' + p) : [entry.name]);

test('The PDF font keeps glyph offsets aligned when fontkit embeds a subset', () => {
  const font = fontkit.create(readFileSync(path.join(root, 'before-after-tsukurukun/vendor/mplus-1p-regular.woff')));
  assert(font.loca.offsets.every(offset => offset % 2 === 0), 'Short subset offsets must represent every glyph boundary');
});

test('PDF photo budget keeps small images and counts repeated photos only once', () => {
  const photo = size => 'data:image/jpeg;base64,' + Buffer.alloc(size, size % 255).toString('base64');
  const small = photo(101), large = photo(701), larger = photo(1101);
  const pages = [{kind:'pair', before:small, after:large}, {kind:'pair', before:large, after:larger}];
  assert.equal(photoByteLimit(pages, 1903), Infinity);
  assert.equal(photoByteLimit(pages, 1101), 500);
});

test('Four corresponding landmarks recover perspective and reject invalid points', () => {
  const before = [[.2, .1], [.8, .1], [.8, .8], [.2, .8]];
  const project = ([x, y]) => [(x + .08) / (1 + .25 * y), (y + .05) / (1 + .25 * y)];
  const after = before.map(project);
  const { coefficients: [a, b, c, d, e, f, g, h] } = fitPerspective(before, after);
  // Check an interior point that was not used to fit the correction.
  const [x, y] = [.36, .55];
  const [u, v] = project([x, y]);
  assert(Math.abs((a*x + b*y + c) / (1 + g*x + h*y) - u) < 1e-8);
  assert(Math.abs((d*x + e*y + f) / (1 + g*x + h*y) - v) < 1e-8);
  assert.throws(() => fitPerspective(before, [after[1], after[0], after[2], after[3]]), /同じ4か所/);
  assert.throws(() => fitPerspective(before, [[.1, .1], [.2, .2], [.3, .3], [.4, .4]]), /同じ4か所/);
});

test('Photo alignment can use fewer landmarks while preserving photo proportions', () => {
  const portrait = {naturalWidth:750, naturalHeight:1000};
  const landscape = {naturalWidth:1250, naturalHeight:1000};
  const points = [[.2,.2], [.8,.35], [.35,.75]];
  const transforms = [
    ([x,y]) => [.6*x + .2, y + .07],
    ([x,y]) => [(.8*.75*x - .2*y) / 1.25 + .28, .2*.75*x + .8*y + .05],
    ([x,y]) => [.7*x + .1*y + .1, .15*x + .7*y + .03]
  ];
  for (const [index, to] of transforms.entries()) {
    const before = points.slice(0, index + 1);
    const {coefficients:[a,b,c,d,e,f]} = fitPhotoAlignment(before, before.map(to), portrait, landscape);
    const [x,y] = [.41,.52];
    const [u,v] = to([x,y]);
    assert(Math.abs(a*x + b*y + c - u) < 1e-8);
    assert(Math.abs(d*x + e*y + f - v) < 1e-8);
  }
});

test('Pages artifact preserves application bytes, includes all paths, and excludes private/repository files', () => {
  const sandbox = mkdtempSync(path.join(tmpdir(), 'shop-tools-pages-test-'));
  assert.equal(path.dirname(sandbox), path.resolve(tmpdir()));
  try {
    for (const relative of [...publicFiles, 'scripts/build-cloudflare.mjs']) {
      cpSync(path.join(root, relative), path.join(sandbox, relative), { recursive: true });
    }
    // Deliberately place secrets beside public files. A broad directory copy would expose them.
    for (const relative of ['.env', 'receipt/credentials.json', 'settings/private.json', 'README.md']) {
      writeFileSync(path.join(sandbox, relative), 'test-only-nonsecret-canary');
    }
    const originals = new Map(publicFiles.map(p => [p, checksum(readFileSync(path.join(sandbox, p)))]));
    const build = () => execFileSync(process.execPath, [path.join(sandbox, 'scripts/build-cloudflare.mjs')]);
    build();
    const output = path.join(sandbox, 'dist');
    assert.deepEqual(filesUnder(output).sort(), [...publicFiles, '_headers', '404.html'].sort());
    for (const relative of publicFiles) {
      assert.equal(checksum(readFileSync(path.join(sandbox, relative))), originals.get(relative), relative + ' source changed');
      if (relative !== 'sw.js') assert.equal(checksum(readFileSync(path.join(output, relative))), originals.get(relative), relative + ' output changed');
    }
    const sw = readFileSync(path.join(output, 'sw.js'), 'utf8');
    assert.match(sw, /const CACHE='toolbox-shell-cf-[a-f0-9]{16}'/);
    const sourceWorker = readFileSync(path.join(sandbox, 'sw.js'), 'utf8');
    const sourceCache = sourceWorker.match(/const CACHE='(toolbox-shell-v\d+)'/)[1];
    assert.equal(sw.replace(/toolbox-shell-cf-[a-f0-9]{16}/, sourceCache), sourceWorker);
    const headers = readFileSync(path.join(output, '_headers'), 'utf8');
    assert.match(headers, /X-Robots-Tag: noindex/);
    assert.match(headers, /\/sw\.js\s+Cache-Control: no-cache/);
    assert(existsSync(path.join(output, '404.html')));

    // Resolve actual HTML assets/links and manifest paths under both deployment bases.
    for (const prefix of ['/', '/shop-tools/']) {
      for (const relative of publicFiles.filter(p => p.endsWith('.html'))) {
        const html = readFileSync(path.join(output, relative), 'utf8').replace(/(<script\b[^>]*>)[\s\S]*?<\/script>/gi, '$1</script>');
        const pageUrl = new URL(prefix + relative.replace(/index\.html$/, ''), 'https://test.invalid');
        for (const match of html.matchAll(/\b(?:href|src)\s*=\s*["']([^"']+)["']/g)) {
          const value = match[1];
          if (/^(?:#|data:|blob:)/.test(value)) continue;
          const url = new URL(value, pageUrl);
          assert.equal(url.origin, pageUrl.origin, 'Unexpected external asset/link: ' + value);
          assert(url.pathname.startsWith(prefix), 'Path escaped deployment base: ' + value);
          const local = decodeURIComponent(url.pathname.slice(prefix.length));
          assert(existsSync(path.join(output, local, local.endsWith('/') || !local ? 'index.html' : '')), relative + ' missing ' + value);
        }
      }
      for (const relative of publicFiles.filter(p => p.endsWith('.webmanifest'))) {
        const manifest = JSON.parse(readFileSync(path.join(output, relative), 'utf8'));
        const base = new URL(prefix + relative, 'https://test.invalid');
        for (const value of [manifest.start_url, manifest.scope, ...(manifest.icons || []).map(i => i.src)]) {
          const url = new URL(value, base);
          assert(url.pathname.startsWith(prefix));
          const local = decodeURIComponent(url.pathname.slice(prefix.length));
          assert(existsSync(path.join(output, local, local.endsWith('/') || !local ? 'index.html' : '')));
        }
      }
    }
    build();
    assert.equal(readFileSync(path.join(output, 'sw.js'), 'utf8'), sw, 'Unchanged builds must retain cache revision');
    writeFileSync(path.join(sandbox, 'shared/shell.css'), readFileSync(path.join(sandbox, 'shared/shell.css'), 'utf8') + '\n/* test update */\n');
    build();
    assert.notEqual(readFileSync(path.join(output, 'sw.js'), 'utf8'), sw, 'Asset changes must update worker revision');
  } finally {
    // mkdtemp creates this exact, direct child of the system temporary directory.
    assert.equal(path.dirname(sandbox), path.resolve(tmpdir()));
    assert(path.basename(sandbox).startsWith('shop-tools-pages-test-'));
    rmSync(sandbox, { recursive: true, force: true });
  }
});
