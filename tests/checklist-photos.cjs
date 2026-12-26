const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit, devices } = require('playwright');

const base = (process.env.TEST_BASE_URL || 'http://127.0.0.1:8765').replace(/\/$/, '');
const safari = process.env.TEST_BROWSER === 'webkit';
const outputDir = process.env.TEST_OUTPUT_DIR;
const total = 19;
const title = 'ドライブレコーダー取付';
const wiring = '電源配線と固定を確認';
const playback = '録画を再生して確認';
const remarksLabel = '報告書の備考';
const reportNote = 'お客様に操作方法を説明しました。';
const itemUrl = 'https://example.test/manual/(tv)?p=1&lang=ja#details';
const remarksUrl = 'https://example.test/register?ref=' + 'a'.repeat(170) + '&lang=ja#start';
const reportRemarks = reportNote + '\n登録先（' + remarksUrl + '）';
const key = 'worktools_checklists_v1';

const btn = (page, name) => page.getByRole('button', { name, exact: true });
const text = (page, name) => page.getByRole('textbox', { name, exact: true });
const row = (page, name) => page.locator('.record-item').filter({ has: page.getByRole('checkbox', { name, exact: true }) });
const local = page => page.evaluate(key => JSON.parse(localStorage.getItem(key)), key);

async function download(page, control) {
  const result = page.waitForEvent('download');
  await control.click();
  const file = await result;
  assert.equal(await file.failure(), null);
  return file;
}

async function backup(page) {
  const file = await download(page, page.locator('#export'));
  return JSON.parse(fs.readFileSync(await file.path(), 'utf8'));
}

async function restore(page, data, accepts = true) {
  const input = () => page.locator('#import').setInputFiles({
    name: 'restore.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data))
  });
  if (!accepts) {
    await input();
    await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('復元できませんでした'));
    return;
  }
  const waiting = page.waitForEvent('dialog');
  const uploading = input();
  await (await waiting).accept();
  await uploading;
  await page.waitForFunction(() => !document.querySelector('#export').disabled);
}

async function thumbnails(panel, expected) {
  await panel.locator('.photo-thumb').nth(expected - 1).waitFor();
  assert.equal(await panel.locator('.photo-thumb').count(), expected);
  assert.equal(await panel.locator('.photo-thumb img').count(), expected);
}

async function pastePhoto(field, photo) {
  const handled = await field.evaluate((input, { name, type, bytes }) => {
    const clipboard = new DataTransfer();
    const contents = Uint8Array.from(atob(bytes), character => character.charCodeAt(0));
    clipboard.items.add(new File([contents], name, { type }));
    input.focus();
    return !input.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clipboard }));
  }, { name: photo.name, type: photo.mimeType, bytes: photo.buffer.toString('base64') });
  assert(handled, 'An image pasted into the note is handled as a photo');
}

async function makePhotos(page) {
  const encoded = await page.evaluate(total => Array.from({ length: total }, (_, index) => {
    const colors = ['#296aaf', '#cb534f', '#44866b', '#9b60a4', '#bd7734'];
    const canvas = document.createElement('canvas');
    canvas.width = index % 2 ? 360 : 520;
    canvas.height = index % 2 ? 430 : 320;
    const ctx = canvas.getContext('2d');
    const fill = colors[index % colors.length];
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#fff';
    ctx.fillRect(16, 16, canvas.width - 32, 45);
    ctx.font = 'bold 25px sans-serif';
    ctx.fillStyle = fill;
    ctx.fillText('Inspected photo ' + (index + 1), 28, 46);
    ctx.fillStyle = '#fff8';
    ctx.fillRect(32, 85, canvas.width - 64, canvas.height - 118);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 120px sans-serif';
    ctx.fillText(String(index + 1), 52, 218);
    return canvas.toDataURL('image/png').split(',')[1];
  }), total);
  return encoded.map((data, index) => ({
    name: 'photo-' + (index + 1) + '.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64')
  }));
}

async function openRecord(page, name = title, action = '開く') {
  await page.locator('article').filter({ has: page.getByRole('heading', { name, exact: true }) })
    .getByRole('button', { name: action, exact: true }).click();
}

async function verifyPdfLayout(page) {
  const { pages, preview } = await page.evaluate(async ({ key, capturePreview }) => {
    const { createPdf } = await import('./pdf.js');
    const { readAttachedPhotos } = await import('./store.js');
    const items = JSON.parse(localStorage.getItem(key))[0].items;
    const photos = items.flatMap(item => item.photos ?? []);
    const groups = [
      { title: '事前確認', items: Array.from({ length: 19 }, (_, index) => ({ text: '確認 ' + (index + 1), done: true })) },
      { title: '写真記録', items: [
        { text: '写真が1枚の項目', note: '備考の配置を確認', done: true, photos: photos.slice(0, 1) },
        { text: '写真が3枚の項目', done: true, photos: photos.slice(1, 4) },
        { text: '写真が多い項目', note: Array.from({ length: 6 }, (_, index) => '長い備考 ' + (index + 1)).join('\n'),
          done: true, photos: photos.slice(4) }
      ] }
    ];
    const files = await readAttachedPhotos(items);
    const pages = [];
    const prototype = CanvasRenderingContext2D.prototype;
    const { fillRect, fillText } = prototype;
    prototype.fillRect = function (x, y, w, h) {
      if (x === 0 && y === 0 && w === 1240 && h === 1754) {
        pages.push({ text: [], frames: [] });
      } else {
        pages.at(-1).frames.push({ x, y, w, h });
      }
      fillRect.call(this, x, y, w, h);
    };
    prototype.fillText = function (value, x, y) {
      pages.at(-1).text.push({ value, y });
      fillText.call(this, value, x, y);
    };
    try {
      const pdf = await createPdf({
        title: '写真記録の配置確認', description: '', metadata: [], groups
      }, files);
      const data = new TextDecoder().decode(await pdf.arrayBuffer());
      const sizes = new Map([...data.matchAll(/(\d+) 0 obj\n<< \/Type \/XObject \/Subtype \/Image \/Width (\d+) \/Height (\d+)/g)]
        .map(([, id, width, height]) => [id, Number(width) / Number(height)]));
      const streams = [...data.matchAll(/q [^\n]+ \/Img Do Q\n([\s\S]*?)endstream/g)];
      const sx = 595.276 / 1240, sy = 841.89 / 1754;
      for (const [index, [, stream]] of streams.entries()) {
        pages[index].photos = [...stream.matchAll(/q ([\d.]+) 0\.0000 0\.0000 ([\d.]+) ([\d.]+) ([\d.]+) cm \/Photo(\d+) Do Q/g)]
          .map(([, w, h, x, y, id]) => ({
            x: Number(x) / sx, y: 1754 - (Number(y) + Number(h)) / sy, w: Number(w) / sx, h: Number(h) / sy, aspect: sizes.get(id)
          }));
      }
      const preview = capturePreview ? await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(pdf);
      }) : null;
      return { pages, preview };
    } finally {
      Object.assign(prototype, { fillRect, fillText });
    }
  }, { key, capturePreview: Boolean(outputDir) });

  const [textPage, photoPage, ...continued] = pages;
  assert.equal(textPage.frames.length, 0);
  assert(!textPage.text.some(line => line.value === '写真記録'), 'A heading moves with the first photo item at a page break');
  const single = photoPage.text.find(line => line.value === '写真が1枚の項目');
  const shortNote = photoPage.text.find(line => line.value === '備考：備考の配置を確認');
  const odd = photoPage.text.find(line => line.value === '写真が3枚の項目');
  const many = photoPage.text.find(line => line.value === '写真が多い項目');
  assert.equal(photoPage.text[0].value, '写真記録');
  assert(shortNote.y > single.y);
  assert.equal(photoPage.frames.filter(frame => frame.y > shortNote.y && frame.y < odd.y).length, 1);
  assert.equal(photoPage.frames.filter(frame => frame.y > odd.y && frame.y < many.y).length, 3);
  assert(photoPage.frames.some(frame => frame.y > many.y), 'A long gallery starts on the current page when its first row fits');
  assert(continued.length > 0);
  for (const continuation of continued) {
    assert.equal(continuation.text[0].value, '写真が多い項目（写真の続き）');
    assert(continuation.frames.length > 0);
  }
  const finalPage = continued.at(-1);
  const longNote = finalPage.text.find(line => line.value === '備考：長い備考 1');
  assert(longNote.y > finalPage.frames.at(-1).y, 'Long notes follow the gallery');
  const frames = pages.flatMap(page => page.frames);
  assert.equal(frames.length, total);
  assert.equal(new Set(frames.map(frame => frame.w + 'x' + frame.h)).size, 1, 'Single and multi-photo frames share a size');
  for (const page of pages) {
    assert.equal(page.frames.length, page.photos.length);
    page.photos.forEach((photo, index) => {
      const frame = page.frames[index];
      assert(Math.abs(photo.w / photo.h - photo.aspect) < 0.00001, 'Photos keep their original proportions');
      assert(photo.x >= frame.x - 0.001 && photo.x + photo.w <= frame.x + frame.w + 0.001);
      assert(photo.y >= frame.y - 0.001 && photo.y + photo.h <= frame.y + frame.h + 0.001);
    });
  }
  if (preview) fs.writeFileSync(path.join(outputDir, 'photo-pagination.pdf'), Buffer.from(preview, 'base64'));
}

async function verifyCompatiblePhotos(page) {
  const result = await page.evaluate(async () => {
    const { createPdf } = await import('./pdf.js');
    const { encodePhoto } = await import('./photos.js');
    const canvas = document.createElement('canvas');
    canvas.width = 900;
    canvas.height = 1200;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#e0c657';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    // Simulate an encoder that adds an EXIF orientation tag to every JPEG it produces.
    const exif = new Uint8Array([
      255, 225, 0, 34, 69, 120, 105, 102, 0, 0, 73, 73, 42, 0, 8, 0, 0, 0, 1, 0,
      18, 1, 3, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0
    ]);
    const toBlob = HTMLCanvasElement.prototype.toBlob;
    const drawImage = CanvasRenderingContext2D.prototype.drawImage;
    let forceFallback = false;
    let pageDraws = 0;
    HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
      if (type !== 'image/jpeg' || this.width === 2480) return toBlob.call(this, callback, type, quality);
      if (forceFallback) return callback(null);
      return toBlob.call(this, blob => {
        callback(new Blob([blob.slice(0, 2), exif, blob.slice(2)], { type }));
      }, type, quality);
    };
    CanvasRenderingContext2D.prototype.drawImage = function (...args) {
      if (this.canvas.width === 2480) pageDraws++;
      return drawImage.apply(this, args);
    };
    try {
      const saved = await encodePhoto(png);
      const files = new Map([['fixture', saved]]);
      const url = 'https://example.test/photo';
      const data = { title: '写真確認', description: '', metadata: [], groups: [], remarks: { text: url, photos: ['fixture'] } };
      const normalized = await createPdf(data, files);
      forceFallback = true;
      const fallback = await createPdf(data, files);
      const decode = async blob => new TextDecoder().decode(await blob.arrayBuffer());
      const directPdf = await decode(normalized);
      const fallbackPdf = await decode(fallback);
      return {
        embedded: directPdf.includes('/Width 900 /Height 1200'),
        pageDraws,
        fallbackPage: fallbackPdf.startsWith('%PDF-1.4') && fallbackPdf.includes('/Width 2480 /Height 3508'),
        links: directPdf.includes('/URI (' + url + ')') && fallbackPdf.includes('/URI (' + url + ')')
      };
    } finally {
      HTMLCanvasElement.prototype.toBlob = toBlob;
      CanvasRenderingContext2D.prototype.drawImage = drawImage;
      canvas.width = 0;
      canvas.height = 0;
    }
  });
  assert.deepEqual(result, { embedded: true, pageDraws: 1, fallbackPage: true, links: true },
    'EXIF metadata survives the JPEG conversion path and unusable JPEG encoders fall back to drawing the photo');
}

async function verifyAttachmentLimit(page) {
  const sizes = await page.evaluate(async () => {
    const { ATTACHMENT_LIMIT, createPdf } = await import('./pdf.js');
    const canvas = document.createElement('canvas');
    canvas.width = 840;
    canvas.height = 1120;
    const ctx = canvas.getContext('2d', { alpha: false });
    const pixels = ctx.createImageData(canvas.width, canvas.height);
    let seed = 7;
    for (let i = 0; i < pixels.data.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        pixels.data[i + c] = seed >>> 24;
      }
      pixels.data[i + 3] = 255;
    }
    ctx.putImageData(pixels, 0, 0);
    const photo = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .92));
    canvas.width = 0;
    canvas.height = 0;
    const count = Math.ceil(4_250_000 / photo.size);
    const ids = Array.from({ length: count }, (_, index) => 'photo-' + index);
    const files = new Map(ids.map(id => [id, photo]));
    const url = 'https://example.test/attachment?model=sample#instructions';
    const data = { title: '添付用の画質確認', description: '', metadata: [], groups: [], remarks: { text: url, photos: ids } };
    const original = await createPdf(data, files);
    let optimized = false;
    const attachment = await createPdf(data, files, undefined, {
      maxBytes: ATTACHMENT_LIMIT, onCompress() { optimized = true; }
    });
    const contents = new TextDecoder().decode(await attachment.arrayBuffer());
    return {
      original: original.size, attachment: attachment.size, optimized,
      photos: [...contents.matchAll(/\/Photo\d+ Do Q/g)].length, expectedPhotos: count,
      link: contents.includes('/URI (' + url + ')'),
      preservedDimensions: [...contents.matchAll(/\/Width 840 \/Height 1120\b/g)].length
    };
  });
  assert(sizes.original > 4_000_000 && sizes.optimized);
  assert(sizes.attachment <= 4_000_000, 'The actual downloaded size must fit the four-million-byte cap');
  assert.equal(sizes.photos, sizes.expectedPhotos, 'Compression retains all photos');
  assert(sizes.link);
  assert.equal(sizes.preservedDimensions, sizes.expectedPhotos, 'A small reduction uses JPEG quality without resizing photos');
}

(async () => {
  const browser = await (safari ? webkit : chromium).launch({ headless: true });
  const device = safari ? devices['iPhone 13'] : devices['Pixel 7'];
  const openContext = () => browser.newContext({ ...device, locale: 'ja-JP', timezoneId: 'Asia/Tokyo', acceptDownloads: true });
  const errors = [];
  const requests = [];
  async function openPage(context) {
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      const url = new URL(request.url());
      if (/^https?:$/.test(url.protocol) && (url.origin !== new URL(base).origin || request.method() !== 'GET')) requests.push(request.url());
    });
    await page.goto(base + '/checklist/');
    return page;
  }
  try {
    const page = await openPage(await openContext());
    await btn(page, '＋ 新規作成').click();
    await text(page, 'タイトル').fill(title);
    await text(page, '対象名').fill('架空車両・確認用');
    await page.getByLabel('実施日').fill('2026-12-03');
    await btn(page, '＋ 区分を追加').click();
    await text(page, '区分名').fill('取付後の確認');
    await page.locator('summary', { hasText: '複数行から一括追加' }).click();
    await text(page, '追加する項目').fill(wiring + '\n' + playback);
    await btn(page, '入力した行を追加').click();
    await btn(page, '＋ 備考欄を追加').click();
    await text(page, remarksLabel).fill(reportRemarks);
    await btn(page, '実施記録を開く').click();
    const first = row(page, wiring);
    const last = row(page, playback);
    const remarks = page.locator('.remarks-panel');
    assert.equal(await text(page, remarksLabel).inputValue(), reportRemarks);
    assert.match(await page.getByRole('progressbar').getAttribute('aria-valuetext'), /^0 \/ 2 /);
    const photos = await makePhotos(page);
    const picker = first.getByLabel(wiring + ' の写真を追加');
    assert.equal(await first.locator('input[type=file]').count(), 1);
    assert.equal(await picker.getAttribute('accept'), 'image/*');
    assert.equal(await picker.getAttribute('multiple'), '');
    assert.equal(await picker.getAttribute('capture'), null);
    await page.evaluate(() => {
      const toBlob = HTMLCanvasElement.prototype.toBlob;
      let conversions = 0;
      HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
        if (++conversions !== 2) { toBlob.call(this, callback, ...args); return; }
        HTMLCanvasElement.prototype.toBlob = toBlob;
        toBlob.call(this, blob => { window.finishTestPhoto = () => callback(blob); }, ...args);
      };
    });
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), picker.click()]);
    assert(chooser.isMultiple());
    await chooser.setFiles(photos.slice(0, 11));
    await page.waitForFunction(() => typeof window.finishTestPhoto === 'function');
    const reading = first.locator('.photo-status[data-phase="reading"]');
    assert.equal(await reading.textContent(), '写真を読み込み中 2 / 11');
    assert(await reading.evaluate(status => parseFloat(status.style.getPropertyValue('--photo-progress')) > 0));
    await page.evaluate(() => window.finishTestPhoto());
    await thumbnails(first, 11);
    await picker.setInputFiles([...photos.slice(11, 16), { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('invalid') }]);
    await thumbnails(first, 16);
    assert((await page.locator('#toast').textContent()).includes('1枚を読み込めませんでした'));
    await last.getByLabel(playback + ' の写真を追加').setInputFiles(photos.slice(16, 18));
    await thumbnails(last, 2);
    await pastePhoto(text(page, playback + ' の備考'), photos[18]);
    await thumbnails(last, 3);
    await remarks.locator('input[type=file]').setInputFiles(photos.slice(0, 1));
    await thumbnails(remarks, 1);
    await pastePhoto(text(page, remarksLabel), photos[1]);
    await thumbnails(remarks, 2);
    await btn(page, '備考欄を削除').click();
    assert.equal(await text(page, remarksLabel).count(), 0);
    await btn(page, '元に戻す').click();
    await thumbnails(remarks, 2);
    assert.equal(await text(page, remarksLabel).inputValue(), reportRemarks);
    assert.equal(await page.getByRole('region', { name: '取付後の確認' }).locator('.record-item').count(), 2);
    await page.getByRole('checkbox', { name: wiring, exact: true }).check();
    await text(page, wiring + ' の備考').fill('電源とアースの接続を撮影済み。\n資料：' + itemUrl + '。');
    const originalState = await local(page);
    assert.equal(originalState[0].items[1].photos.length, 16);
    assert.equal(originalState[0].remarks.photos.length, 2);
    assert(!JSON.stringify(originalState).includes('data:image'));

    await page.reload();
    await thumbnails(first, 16);
    await thumbnails(last, 3);
    await thumbnails(remarks, 2);
    assert.equal(await text(page, remarksLabel).inputValue(), reportRemarks);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert(await page.getByRole('checkbox', { name: wiring, exact: true }).isChecked());
    await first.getByRole('button', { name: '写真1を拡大', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('#photo-full').naturalWidth > 0);
    assert(await page.locator('#photo-dialog').isVisible());
    await page.waitForFunction(() => Math.abs(document.querySelector('#photo-dialog').getBoundingClientRect().bottom - innerHeight) < 2);
    await page.mouse.click(6, 6);
    await page.locator('#photo-dialog').waitFor({ state: 'hidden' });
    await first.getByRole('button', { name: '写真1を拡大', exact: true }).click();
    await btn(page, '写真を削除').click();
    await first.locator('.photo-thumb').nth(15).waitFor({ state: 'detached' });
    await btn(page, '元に戻す').click();
    await thumbnails(first, 16);
    await first.getByRole('button', { name: '「' + wiring + '」を削除' }).click();
    assert.equal(await first.count(), 0);
    await btn(page, '元に戻す').click();
    await thumbnails(first, 16);
    assert.deepEqual((await local(page))[0].items, originalState[0].items,
      'Undo restores the item in place with its check, notes and original photo references');
    if (outputDir) await page.screenshot({ path: path.join(outputDir, safari ? 'record-ios.png' : 'record-android.png') });

    const progress = page.getByRole('progressbar');
    const sticky = () => page.locator('.record-progress').evaluate(box => {
      return window.scrollY > 100 && Math.abs(box.getBoundingClientRect().top - parseFloat(getComputedStyle(box).top)) < 2;
    });
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    assert(await sticky(), 'Progress stays at the top when scrolled to the report actions');
    const lastCheck = last.getByRole('checkbox', { name: playback, exact: true });
    await lastCheck.check();
    assert.equal(await progress.getAttribute('aria-valuenow'), '100');
    assert(await sticky(), 'Checking an item while scrolled updates the pinned progress bar');
    await lastCheck.uncheck();

    await page.getByRole('checkbox', { name: '未完了のみ表示' }).check();
    assert.equal(await first.isVisible(), false);
    assert(await btn(page, '報告書PDFを作成').isDisabled());
    await lastCheck.check();
    assert.equal(await last.isVisible(), false);
    await page.evaluate(() => {
      const drawings = [];
      const graphics = CanvasRenderingContext2D.prototype;
      const { fillText, fillRect } = graphics;
      graphics.fillText = function (value, ...args) {
        if (this.canvas.width === 2480) drawings.push({ text: value, color: this.fillStyle });
        fillText.call(this, value, ...args);
      };
      graphics.fillRect = function (...args) {
        if (this.canvas.width === 2480 && args[3] === 320) drawings.push({ photo: true });
        fillRect.apply(this, args);
      };
      window.reportDrawings = () => {
        Object.assign(graphics, { fillText, fillRect });
        return drawings;
      };
      const toBlob = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
        HTMLCanvasElement.prototype.toBlob = toBlob;
        toBlob.call(this, blob => { window.resumeReport = () => callback(blob); }, ...args);
      };
    });
    const verifyProgress = async () => {
      await page.waitForFunction(() => typeof window.resumeReport === 'function');
      const creating = page.locator('.report-actions button[aria-busy="true"][data-task-progress]');
      assert(await creating.isDisabled());
      const percent = await creating.evaluate(button => {
        if (!getComputedStyle(button, '::before').backgroundImage.includes('conic-gradient')) return -1;
        return parseFloat(button.style.getPropertyValue('--task-progress'));
      });
      assert(percent > 0 && percent < 100, 'The ring reflects progress while PDF creation is pending');
      await page.evaluate(() => window.resumeReport());
    };
    const completePdf = btn(page, 'PDFを作成しました');
    await page.clock.setFixedTime(new Date('2026-12-05T10:20:00Z'));
    const [pdf] = await Promise.all([
      download(page, btn(page, '報告書PDFを作成')),
      completePdf.waitFor().then(async () => assert(await completePdf.isDisabled())),
      verifyProgress()
    ]);
    assert.equal(pdf.suggestedFilename(), title + '作業報告書_20261205_1920.pdf');
    const file = fs.readFileSync(await pdf.path());
    const bytes = file.toString('latin1');
    assert(bytes.startsWith('%PDF-1.4'));
    assert.match(bytes, /\/Width 2480 \/Height 3508/, 'Report text is rendered at double the previous pixel density');
    assert(Number(bytes.match(/\/Type \/Pages \/Count (\d+)/)?.[1]) >= 3, 'All photo rows span multiple report pages');
    const annotations = [...bytes.matchAll(/\/Subtype \/Link \/Rect \[([^\]]+)\] \/Border \[0 0 0\] \/A << \/S \/URI \/URI \(((?:\\.|[^\\)])*)\) >>/g)];
    const destinations = annotations.map(([, , uri]) => uri.replace(/\\([\\()])/g, '$1'));
    assert.deepEqual([...new Set(destinations)], [itemUrl, remarksUrl]);
    assert(destinations.filter(uri => uri === remarksUrl).length > 1, 'Each wrapped line links to the full URL');
    for (const [, rect] of annotations) {
      const [left, bottom, right, top] = rect.split(' ').map(Number);
      assert(left < right && bottom < top && left >= 0 && bottom >= 0 && right <= 595.276 && top <= 841.89);
    }
    const drawn = await page.evaluate(() => window.reportDrawings());
    assert.equal(drawn.filter(entry => entry.color === '#24579b').map(entry => entry.text).join(''), itemUrl + remarksUrl);
    const remarksHeading = drawn.findIndex(entry => entry.text === '備考');
    const remarksText = drawn.findIndex(entry => entry.text === reportNote);
    assert(remarksHeading >= 0 && remarksHeading < remarksText);
    assert.equal(drawn[remarksHeading].color, '#285f9e');
    assert.equal(drawn.slice(remarksText + 1).filter(entry => entry.photo).length, 2, 'Both remarks photos appear under the note in the PDF');
    if (outputDir && !safari) await pdf.saveAs(path.join(outputDir, 'photo-report.pdf'));
    await page.clock.setFixedTime(new Date('2026-12-05T10:21:00Z'));
    const attachment = await download(page, btn(page, '添付用PDF（4MB以下）'));
    assert.equal(attachment.suggestedFilename(), title + '作業報告書_20261205_1921.pdf');
    const attachmentBytes = fs.readFileSync(await attachment.path());
    assert(attachmentBytes.length <= 4_000_000);
    assert(attachmentBytes.includes(Buffer.from(remarksUrl)));
    await verifyPdfLayout(page);
    await verifyCompatiblePhotos(page);
    await verifyAttachmentLimit(page);
    await btn(page, '‹ 一覧へ').click();
    const search = page.getByRole('searchbox');
    await search.fill(reportNote);
    assert.equal(await page.locator('.list-card').count(), 1, 'Search includes the report remarks');
    await search.fill('');
    await openRecord(page, title, '複製');
    const copied = (await local(page)).find(list => list.title.endsWith('（コピー）'));
    assert.equal(copied.items[1].photos.length, 16);
    assert.equal(copied.remarks.text, reportRemarks);
    assert.deepEqual(copied.remarks.photos, originalState[0].remarks.photos);
    await btn(page, '‹ 一覧へ').click();
    const dedicated = await backup(page);
    assert.equal(dedicated.type, 'worktools_checklists');
    assert.equal(dedicated.version, 2);
    assert.equal(dedicated.photos.length, total + 2, 'A duplicated record references the same saved files');
    assert(dedicated.photos.every(photo => photo.jpeg.startsWith('/9j/')));
    assert(dedicated.photos.every(photo => file.includes(Buffer.from(photo.jpeg, 'base64'))),
      'The PDF embeds each stored JPEG at its saved resolution and quality');

    const other = await openPage(await openContext());
    await restore(other, dedicated);
    await openRecord(other);
    await thumbnails(row(other, wiring), 16);
    await thumbnails(row(other, playback), 3);
    await thumbnails(other.locator('.remarks-panel'), 2);
    assert.equal(await text(other, remarksLabel).inputValue(), reportRemarks);
    await other.goto(base + '/settings/');
    const unified = await backup(other);
    assert.equal(unified.version, 4);
    assert.deepEqual(unified.checklists.photos.map(photo => photo.jpeg), dedicated.photos.map(photo => photo.jpeg));
    const before = await local(other);
    const legacy = { ...unified };
    delete legacy.checklists;
    await restore(other, legacy);
    assert.deepEqual(await local(other), before, 'A prior unified backup preserves attached photos');

    const missingPhoto = before.find(list => list.title === title).remarks.photos[0];
    const damaged = { ...unified, checklists: { ...unified.checklists, photos: unified.checklists.photos.filter(photo => photo.id !== missingPhoto) } };
    await restore(other, damaged, false);
    assert.deepEqual(await local(other), before, 'Missing photo data cannot replace the stored checklist');
    await other.evaluate(() => {
      const transaction = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (...args) {
        const tx = transaction.apply(this, args);
        if (this.name === 'worktools_inventory_v1' && args[1] === 'readwrite') queueMicrotask(() => tx.abort());
        return tx;
      };
    });
    await restore(other, { ...unified, checklists: { version: 1, lists: [] } });
    assert((await other.locator('#status').textContent()).startsWith('復元できませんでした'));
    assert.deepEqual((await backup(other)).checklists, unified.checklists, 'An aborted unified restore keeps the original files');
    await page.goto(base + '/settings/');
    await restore(page, unified);
    const restored = await backup(page);
    assert.deepEqual(restored.checklists.photos.map(photo => photo.jpeg), dedicated.photos.map(photo => photo.jpeg));
    assert.deepEqual(errors, []);
    assert.deepEqual(requests, []);
    console.log('PASS: item and remarks photos from files and paste, reload and undo, report layout and progress, and backups');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
