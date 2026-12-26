const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium, webkit } = require('playwright');

const base = (process.env.TEST_BASE_URL || 'http://127.0.0.1:8765').replace(/\/$/, '');
const safari = process.env.TEST_BROWSER === 'webkit';
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
const key = 'worktools_checklists_v1';

async function downloadJson(page, button) {
  const pending = page.waitForEvent('download');
  await button.click();
  const download = await pending;
  assert.equal(await download.failure(), null);
  return {
    name: download.suggestedFilename(),
    payload: JSON.parse(fs.readFileSync(await download.path(), 'utf8'))
  };
}

(async () => {
  const browser = await (safari ? webkit : chromium).launch({
    headless: true, ...(!safari && executablePath ? { executablePath } : {})
  });
  try {
    const context = await browser.newContext({
      locale: 'ja-JP', timezoneId: 'Asia/Tokyo',
      viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
      acceptDownloads: true
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(base + '/checklist/');
    const records = await page.evaluate(async key => {
      const { putPhotoFiles } = await import('./photos.js');
      const blobs = await Promise.all(['#c33', '#2a5', '#35c'].map(color => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 12;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 12, 12);
        return new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg'));
      }));
      const photoIds = await putPhotoFiles(blobs);
      const list = (id, title, template, items, remarks) => ({
        id, title, description: '説明', target: template ? '' : '架空車両',
        date: template ? '' : '2026-12-03', updated: '2026-12-03T01:00:00.000Z',
        template, items, ...(remarks ? { remarks } : {})
      });
      const item = (id, text, done, photos) => ({
        id, text, done, section: false, note: '記録用の備考', ...(photos ? { photos } : {})
      });
      const records = [
        list('record-a', '作業/確認', false, [
          { id: 'section-a', text: '区分', note: '', done: false, section: true },
          item('a', '確認済み', true, [photoIds[0]]), item('b', '未完了', false)
        ], { id: 'remarks-a', text: '備考', photos: [photoIds[1]] }),
        list('record-b', '別の作業', false, [item('c', '別の確認', false, [photoIds[2]])]),
        list('template', '施工テンプレート', true, [item('d', '確認項目', false)])
      ];
      localStorage.setItem(key, JSON.stringify(records));
      return records;
    }, key);
    await page.reload();
    const card = title => page.locator('.list-card').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
    const button = title => card(title).getByRole('button', { name: 'JSON出力', exact: true });
    assert(await button('作業/確認').isVisible());
    assert(await button('作業/確認').isEnabled(), 'An unfinished record can be exported');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Mobile layout must fit');

    const first = await downloadJson(page, button('作業/確認'));
    assert(first.name.startsWith('作業_確認_チェックリスト_') && first.name.endsWith('.json'));
    assert.deepEqual(first.payload.lists, [records[0]]);
    assert.equal(first.payload.type, 'worktools_checklists');
    assert.equal(first.payload.version, 2);
    assert.deepEqual(first.payload.photos.map(photo => photo.id), [records[0].items[1].photos[0], records[0].remarks.photos[0]]);
    assert(first.payload.photos.every(photo => Buffer.from(photo.jpeg, 'base64').subarray(0, 3).equals(Buffer.from([255, 216, 255]))));

    const second = await downloadJson(page, button('別の作業'));
    assert.deepEqual(second.payload.lists, [records[1]]);
    assert.deepEqual(second.payload.photos.map(photo => photo.id), records[1].items[0].photos);

    await page.getByRole('button', { name: 'テンプレート', exact: true }).click();
    const template = await downloadJson(page, button('施工テンプレート'));
    assert(template.name.startsWith('施工テンプレート_テンプレート_') && template.name.endsWith('.json'));
    assert.deepEqual(template.payload, { type: 'worktools_checklists', version: 1, lists: [records[2]] });

    const full = await downloadJson(page, page.locator('#export'));
    assert.deepEqual(full.payload.lists, records);
    assert.equal(full.payload.photos.length, 3);
    assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)), key), records, 'Exports do not modify saved data');
    const validated = await page.evaluate(async payload => {
      const { validateChecklistBackup } = await import('./store.js');
      const result = validateChecklistBackup(payload);
      return { lists: result.lists, count: result.photos.size };
    }, first.payload);
    assert.deepEqual(validated, { lists: [records[0]], count: 2 });
    assert.deepEqual(errors, []);
    console.log('PASS: individual JSON export for records/templates, isolated item and remarks photos, unfinished records, whole backup, mobile layout, and unchanged storage');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
