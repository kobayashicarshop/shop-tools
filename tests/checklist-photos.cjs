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

(async () => {
  const browser = await (safari ? webkit : chromium).launch({ headless: true });
  const device = safari ? devices['iPhone 13'] : devices['Pixel 7'];
  const openContext = () => browser.newContext({ ...device, locale: 'ja-JP', acceptDownloads: true });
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
    await btn(page, '＋ 見出し').click();
    await text(page, 'セクション見出し').fill('取付後の確認');
    await page.locator('summary', { hasText: '複数行から一括追加' }).click();
    await text(page, '追加する項目').fill(wiring + '\n' + playback);
    await btn(page, '入力した行を追加').click();
    await btn(page, '実施記録を開く').click();
    const first = row(page, wiring);
    const last = row(page, playback);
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
    await last.getByLabel(playback + ' の写真を追加').setInputFiles(photos.slice(16, total));
    await thumbnails(last, 3);
    assert.equal(await page.locator('.record-group h3 + .record-item').count(), 1);
    await page.getByRole('checkbox', { name: wiring, exact: true }).check();
    await text(page, wiring + ' の備考').fill('電源とアースの接続を撮影済み。');
    const originalState = await local(page);
    assert.equal(originalState[0].items[1].photos.length, 16);
    assert(!JSON.stringify(originalState).includes('data:image'));

    await page.reload();
    await thumbnails(first, 16);
    await thumbnails(last, 3);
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
    const completePdf = btn(page, 'PDFを作成しました');
    const [pdf] = await Promise.all([
      download(page, btn(page, '報告書PDFを作成')),
      completePdf.waitFor().then(async () => assert(await completePdf.isDisabled()))
    ]);
    assert.equal(pdf.suggestedFilename(), title + '_報告書.pdf');
    const bytes = fs.readFileSync(await pdf.path(), 'latin1');
    assert(bytes.startsWith('%PDF-1.4'));
    assert(Number(bytes.match(/\/Type \/Pages \/Count (\d+)/)?.[1]) >= 3, 'All photo rows span multiple report pages');
    if (outputDir && !safari) await pdf.saveAs(path.join(outputDir, 'photo-report.pdf'));
    await page.evaluate(() => {
      window.print = () => {
        document.body.dataset.reportPrinted = 'yes';
        window.dispatchEvent(new Event('beforeprint'));
      };
    });
    await btn(page, '印刷').click();
    await page.waitForFunction(() => document.body.dataset.reportPrinted === 'yes');
    assert.equal(await page.locator('#print img').count(), total, 'Print includes every photo while incomplete-only is on');
    assert((await page.locator('#print').textContent()).includes('電源とアースの接続を撮影済み。'));
    if (outputDir && !safari) await page.pdf({ path: path.join(outputDir, 'photo-print.pdf'), preferCSSPageSize: true });

    await btn(page, 'テンプレートに保存').click();
    const template = (await local(page)).find(list => list.template);
    assert(template.items.every(item => !item.photos?.length), 'Photos stay with the original job');
    await btn(page, '‹ 一覧へ').click();
    await btn(page, '実施記録').click();
    await openRecord(page, title, '複製');
    assert.equal((await local(page)).find(list => list.title.endsWith('（コピー）')).items[1].photos.length, 16);
    await btn(page, '‹ 一覧へ').click();
    const dedicated = await backup(page);
    assert.equal(dedicated.type, 'worktools_checklists');
    assert.equal(dedicated.version, 2);
    assert.equal(dedicated.photos.length, total, 'A duplicated record references the same saved files');
    assert(dedicated.photos.every(photo => photo.jpeg.startsWith('/9j/')));

    const other = await openPage(await openContext());
    await restore(other, dedicated);
    await openRecord(other);
    await thumbnails(row(other, wiring), 16);
    await thumbnails(row(other, playback), 3);
    await other.goto(base + '/settings/');
    const unified = await backup(other);
    assert.equal(unified.version, 4);
    assert.deepEqual(unified.checklists.photos.map(photo => photo.jpeg), dedicated.photos.map(photo => photo.jpeg));
    const before = await local(other);
    const legacy = { ...unified };
    delete legacy.checklists;
    await restore(other, legacy);
    assert.deepEqual(await local(other), before, 'A prior unified backup preserves attached photos');

    const damaged = { ...unified, checklists: { ...unified.checklists, photos: unified.checklists.photos.slice(1) } };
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
    console.log('PASS: 19 attached photos, multi-pick and repeat, reload, preview/delete/undo, grouped report/print, template, and both backups');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
