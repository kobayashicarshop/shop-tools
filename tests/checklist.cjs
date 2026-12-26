const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit, devices } = require('playwright');

const base = (process.env.TEST_BASE_URL || 'http://127.0.0.1:8765').replace(/\/$/, '');
const safari = process.env.TEST_BROWSER === 'webkit';
const desktop = process.env.TEST_DESKTOP === '1';
const mobile = safari ? devices['iPhone 13'] : devices['Pixel 7'];
const device = desktop ? { viewport: { width: 1440, height: 900 } } : {
  ...mobile, viewport: safari ? mobile.viewport : { width: 320, height: 700 }
};
const key = 'worktools_checklists_v1';
const outputDir = process.env.TEST_OUTPUT_DIR;

async function download(page, control) {
  const pending = page.waitForEvent('download');
  await control.click();
  const file = await pending;
  assert.equal(await file.failure(), null);
  return file;
}

async function confirmAction(page, action, answer = true) {
  const pending = page.waitForEvent('dialog');
  const running = action();
  const dialog = await pending;
  if (answer) await dialog.accept();
  else await dialog.dismiss();
  await running;
  return dialog.message();
}

async function restore(page, data, confirmed = true) {
  return confirmAction(page, () => page.locator('#import').setInputFiles({
    name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data))
  }), confirmed);
}

function saved(page) {
  return page.evaluate(key => JSON.parse(localStorage.getItem(key)), key);
}

async function checkLayout(page) {
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    'The screen fits without horizontal scrolling');
  assert(await page.locator('.tool-nav a').evaluateAll(links => links.every(link => link.getBoundingClientRect().width >= 44)),
    'Bottom navigation has touch targets of at least 44px');
}

async function verifyDragSorting(page, context) {
  const ids = ['section-a', 'item-a', 'item-b', 'section-b', 'item-c', 'section-c'];
  const items = ids.map(id => ({ id, text: id, note: id + 'の備考', done: id === 'item-b', section: id.startsWith('section') }));
  const list = { id: 'drag-record', title: '並べ替え確認', description: '', target: '', date: '', updated: new Date().toISOString(),
    template: false, items };
  await page.setViewportSize({ width: 480, height: 2400 });
  await page.evaluate(({ key, list }) => localStorage.setItem(key, JSON.stringify([list])), { key, list });
  await page.goto(base + '/checklist/#edit/drag-record');
  await page.reload();

  const entry = id => page.locator(`.editor-entry[data-reorder-id="${id}"]`);
  const group = id => page.locator(`.editor-group[data-reorder-id="${id}"]`);
  const handle = id => entry(id).locator('.editor-drag-handle');
  const marker = page.locator('.editor-drop-line:not([hidden])');
  const preview = page.locator('.editor-drag-preview');
  const point = async (element, fraction = .5) => {
    const box = await element.boundingBox();
    return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height * fraction) };
  };
  const beginMouse = async id => {
    const start = await point(handle(id));
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    return start;
  };
  const order = async () => (await saved(page))[0].items.map(item => item.id);
  await handle('item-b').waitFor();

  const itemLabel = entry('item-b').getByText('項目名', { exact: true });
  const selection = () => itemLabel.evaluate(label => ({
    style: getComputedStyle(label).userSelect || getComputedStyle(label).webkitUserSelect,
    allowed: label.dispatchEvent(new Event('selectstart', { bubbles: true, cancelable: true }))
  }));
  assert.equal((await selection()).allowed, true);

  const itemTarget = await point(entry('item-c'), .2);
  const originalBox = await entry('item-b').boundingBox();
  const grip = await point(handle('item-b'));
  const checkLiftedItem = async () => {
    await marker.waitFor({ timeout: 5000 });
    assert.notEqual(await preview.getAttribute('inert'), null, 'The lifted card cannot accept input');
    assert.equal(await preview.locator('input').inputValue(), 'item-b');
    assert.equal(await preview.locator('textarea').inputValue(), 'item-bの備考');
    const liftedBox = await preview.boundingBox();
    assert(Math.abs(liftedBox.width - originalBox.width) < 1, 'The card keeps its width');
    assert(Math.abs(liftedBox.y + grip.y - originalBox.y - itemTarget.y) < 1, 'The card follows the grip vertically');
  };
  if (!safari && !desktop) {
    const touch = await context.newCDPSession(page);
    await page.evaluate(() => document.addEventListener('touchstart', event => {
      window.handleTouchPrevented = event.defaultPrevented;
    }, { once: true, passive: true }));
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [grip] });
    assert.equal(await page.evaluate(() => window.handleTouchPrevented), true, 'The handle suppresses native touch selection');
    assert.deepEqual(await selection(), { style: 'none', allowed: false }, 'Selection is blocked before the touch moves');
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [itemTarget] });
    await checkLiftedItem();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await touch.detach();
  } else {
    await beginMouse('item-b');
    assert.deepEqual(await selection(), { style: 'none', allowed: false });
    await page.mouse.move(itemTarget.x, itemTarget.y, { steps: 6 });
    await checkLiftedItem();
    await page.mouse.up();
  }
  assert.deepEqual(await order(), ['section-a', 'item-a', 'section-b', 'item-b', 'item-c', 'section-c']);
  assert.notEqual((await selection()).style, 'none');
  assert.equal((await selection()).allowed, true);

  await beginMouse('section-b');
  const sectionTarget = await point(group('section-c'), .65);
  await page.mouse.move(sectionTarget.x, sectionTarget.y, { steps: 6 });
  await marker.waitFor({ timeout: 5000 });
  assert.equal(await preview.locator('.editor-section input').inputValue(), 'section-b');
  await page.mouse.up();
  const reordered = ['section-a', 'item-a', 'section-c', 'section-b', 'item-b', 'item-c'];
  assert.deepEqual(await order(), reordered, 'A dragged section keeps its items together');

  await page.setViewportSize({ width: 390, height: 700 });
  await handle('item-a').scrollIntoViewIfNeeded();
  const scrollBefore = await page.evaluate(() => window.scrollY);
  const start = await beginMouse('item-a');
  await page.mouse.move(start.x, 686, { steps: 6 });
  await page.waitForFunction(y => window.scrollY > y, scrollBefore, { timeout: 5000 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.equal(await preview.count(), 0);
  assert.deepEqual(await order(), reordered, 'Cancelling while autoscrolling preserves the saved order');

  await page.reload();
  assert.deepEqual(await entry('item-b').locator('input').inputValue(), 'item-b');
  assert.deepEqual((await saved(page))[0].items, reordered.map(id => items.find(item => item.id === id)));
}

(async () => {
  const browser = await (safari ? webkit : chromium).launch({ headless: true });
  const context = await browser.newContext({ ...device, acceptDownloads: true, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
  const page = await context.newPage();
  const errors = [];
  const requests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (/^https?:/.test(request.url()) && (new URL(request.url()).origin !== new URL(base).origin || request.method() !== 'GET')) {
      requests.push(request.url());
    }
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const text = name => page.getByRole('textbox', { name, exact: true });
  const check = name => page.getByRole('checkbox', { name, exact: true });
  const card = title => page.locator('.list-cards article').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
  const undo = button('元に戻す');
  const toast = page.locator('#toast');
  const label = '取付後の確認';
  const targetLines = ['ドラレコ（架空車両）', '作業場所：神戸市'];
  const target = targetLines.join('\n');
  const entry = page.locator('.editor-item');
  const editorGroup = page.locator('.editor-group');
  const pdfButton = button('報告書PDFを作成');
  const attachmentButton = button('添付用PDF（4MB以下）');
  const reportHint = page.locator('#report-requirement');
  const group = name => page.getByRole('region', { name, exact: true });
  const addRecordItem = button('＋ 項目を追加');
  const addItemDialog = page.getByRole('dialog', { name: '項目を追加' });
  try {
    await page.goto(base + '/');
    await page.getByRole('link', { name: 'チェックリスト', exact: true }).click();
    await checkLayout(page);
    assert.equal(await page.locator('[data-tool-link="checklist"]').getAttribute('aria-current'), 'page');
    await button('＋ 新規作成').click();
    await text('タイトル').fill(label);
    await text('説明').fill('作業後に動作を確認\n記録用の説明');
    await text('対象名').fill(targetLines[0]);
    await text('対象名').press('End');
    await text('対象名').press('Enter');
    await page.keyboard.insertText(targetLines[1]);
    await page.getByLabel('実施日').fill('2026-11-30');
    await button('実施記録を開く').click();
    assert(await pdfButton.isDisabled(), 'An empty record cannot produce a PDF');
    assert(await attachmentButton.isDisabled(), 'Attachment export requires completed checks too');
    assert((await reportHint.textContent()).includes('チェック項目を追加'));
    await addRecordItem.click();
    assert(await addItemDialog.isVisible(), 'Items can be added directly to an empty record');
    assert.equal(await addItemDialog.getByLabel('追加先の区分').isVisible(), false);
    await addItemDialog.getByRole('button', { name: 'キャンセル' }).click();
    await button('編集').click();
    await button('＋ 区分を追加').click();
    await text('区分名').fill('動作の確認');
    await page.locator('summary', { hasText: '複数行から一括追加' }).click();
    await text('追加する項目').fill(' ＧＰＳの動作\n\n 写真を撮影 \n');
    await button('入力した行を追加').click();
    await entry.nth(1).getByRole('button', { name: '上へ移動' }).click();
    await button('＋ 項目').click();
    await text('項目名').last().fill('配線の固定');
    await entry.last().getByRole('button', { name: '削除' }).click();
    assert.equal(await text('項目名').count(), 2);
    await undo.click();
    assert.equal(await text('項目名').last().inputValue(), '配線の固定');
    await entry.last().getByRole('button', { name: 'ここから区分' }).click();
    await text('区分名').last().fill('最終確認');
    const moveSectionUp = editorGroup.last().getByRole('button', { name: '区分を上へ移動' });
    assert.equal(await moveSectionUp.textContent(), '区分 ↑');
    await moveSectionUp.click();
    assert.equal(await text('区分名').first().inputValue(), '最終確認');
    assert.equal(await text('項目名').first().inputValue(), '配線の固定', 'Reordering a section moves its items');
    assert(await editorGroup.first().getByRole('button', { name: '区分を下へ移動' })
      .evaluate(button => button === document.activeElement), 'Reordering a section keeps focus on its controls');
    assert.equal(await toast.textContent(), '区分を移動しました');
    await editorGroup.first().getByRole('button', { name: '区分を下へ移動' }).click();
    await editorGroup.last().getByRole('button', { name: '見出しを削除' }).click();
    assert.equal(await editorGroup.count(), 1);
    assert.equal(await text('項目名').count(), 3, 'Removing a heading does not delete its items');
    await undo.click();
    assert.equal(await editorGroup.count(), 2);
    const firstEditorGroup = editorGroup.first();
    await firstEditorGroup.getByRole('textbox', { name: '追加する項目' }).fill('補足の確認');
    await firstEditorGroup.getByRole('button', { name: '入力した行を追加' }).click();
    assert.equal(await firstEditorGroup.getByRole('textbox', { name: '項目名' }).last().inputValue(), '補足の確認');
    await firstEditorGroup.getByRole('button', { name: '削除', exact: true }).last().click();
    await page.reload();
    assert.equal(await text('タイトル').inputValue(), label, 'Draft autosaves before closing the editor');
    assert.equal(await text('対象名').inputValue(), target, 'Target name line breaks are saved');
    assert.equal(await page.getByLabel('実施日').inputValue(), '2026-11-30');
    assert.deepEqual(await text('項目名').evaluateAll(inputs => inputs.map(input => input.value)),
      ['写真を撮影', 'ＧＰＳの動作', '配線の固定']);
    await checkLayout(page);

    await button('実施記録を開く').click();
    assert.equal(await text('対象名').inputValue(), target);
    assert(await group('動作の確認').getByRole('checkbox', { name: 'ＧＰＳの動作' }).isVisible());
    assert(await group('最終確認').getByRole('checkbox', { name: '配線の固定' }).isVisible());
    assert.equal(await page.locator('.report-actions button.primary').count(), 1);
    assert(await button('＋ 備考欄を追加').isVisible());
    assert(await pdfButton.isDisabled());
    const progressColor = () => page.locator('.record-progress .progress-bar').evaluate(bar => getComputedStyle(bar).backgroundColor);
    assert.equal(await progressColor(), 'rgb(102, 102, 102)', 'No checks uses neutral gray');
    const gps = check('ＧＰＳの動作');
    await gps.evaluate(control => { control.dataset.testStable = 'true'; });
    await gps.check();
    assert.equal(await gps.getAttribute('data-test-stable'), 'true', 'A check does not replace the control');
    assert.equal(await page.locator('.record-item.is-done .item-state').textContent(), '完了');
    assert.equal(await page.getByRole('progressbar').getAttribute('aria-valuenow'), '33');
    assert.equal(await group('動作の確認').locator('.section-count').textContent(), '1 / 2 完了');
    assert((await reportHint.textContent()).includes('残り2項目'));
    assert.equal(await progressColor(), 'rgb(165, 78, 16)', 'Under half complete is orange');
    await check('写真を撮影').check();
    assert.equal(await progressColor(), 'rgb(165, 78, 16)', 'Progress stays orange until all items are checked');
    await check('配線の固定').check();
    assert.equal(await progressColor(), 'rgb(34, 115, 70)', 'All checked is green');
    assert(await pdfButton.isEnabled());
    assert(await attachmentButton.isEnabled());
    await check('配線の固定').uncheck();
    assert(await pdfButton.isDisabled());
    await check('写真を撮影').uncheck();
    const note = text('ＧＰＳの動作 の備考');
    const longNote = ['現場の備考を記録', ...Array.from({ length: 75 }, (_, index) => '動作確認 ' + (index + 1))].join('\n');
    await note.fill(longNote);
    await page.reload();
    assert.equal(await note.inputValue(), longNote, 'Note persists without waiting for blur');
    assert(await gps.isChecked());
    await check('未完了のみ表示').check();
    assert.equal(await gps.isVisible(), false);
    await checkLayout(page);
    assert(await page.locator('.filter .check-caption').evaluate(label => label.getBoundingClientRect().height <= 24),
      'The incomplete filter label fits on one line');
    await check('写真を撮影').focus();
    await page.keyboard.press('Space');
    assert(await check('配線の固定').evaluate(input => input === document.activeElement),
      'Completing a filtered item keeps keyboard focus near the work');
    assert(!await group('動作の確認').isVisible(), 'The filter hides a section with no remaining items');
    assert(await pdfButton.isDisabled(), 'Filtering does not change readiness');
    await check('配線の固定').check();
    assert(await pdfButton.isEnabled());
    assert.equal(await page.getByRole('progressbar').getAttribute('aria-valuenow'), '100');

    await page.evaluate(() => {
      const fillText = CanvasRenderingContext2D.prototype.fillText;
      window.reportText = [];
      CanvasRenderingContext2D.prototype.fillText = function (value, ...args) {
        window.reportText.push({ value, color: this.fillStyle });
        fillText.call(this, value, ...args);
      };
    });
    await page.clock.setFixedTime(new Date('2026-12-05T10:20:00Z'));
    const pdf = await download(page, pdfButton);
    assert.equal(pdf.suggestedFilename(), label + '作業報告書_20261205_1920.pdf');
    const pdfBytes = fs.readFileSync(await pdf.path());
    const pdfStructure = pdfBytes.toString('latin1');
    assert(pdfStructure.startsWith('%PDF-'), 'PDF download is an actual document');
    assert(Number(pdfStructure.match(/\/Type \/Pages \/Count (\d+)/)?.[1]) > 1, 'Long notes paginate in the PDF');
    if (outputDir && !safari) await pdf.saveAs(path.join(outputDir, 'checklist.pdf'));
    const reportText = await page.evaluate(() => window.reportText);
    assert.deepEqual(reportText.filter(line => line.color === '#285f9e').map(line => line.value),
      ['動作の確認', '最終確認'], 'Only section titles are painted blue');
    const reportLines = reportText.map(line => line.value);
    assert(!reportLines.some(line => /項目完了|\d+%/.test(line)), 'Reports omit the completion count and percentage');
    let previous = -1;
    for (const line of ['対象名：' + targetLines[0], targetLines[1], '実施日：2026-11-30', '動作の確認', '写真を撮影', 'ＧＰＳの動作', '動作確認 75', '最終確認', '配線の固定']) {
      const index = reportLines.indexOf(line);
      assert(index > previous, 'The grouped PDF includes ' + line + ' in order while the filter is on');
      previous = index;
    }
    await pdfButton.waitFor();
    await page.evaluate(key => {
      const records = JSON.parse(localStorage.getItem(key));
      records[0].items.find(item => !item.section).done = false;
      localStorage.setItem(key, JSON.stringify(records));
    }, key);
    const staleDownloads = [];
    const onDownload = file => staleDownloads.push(file);
    page.on('download', onDownload);
    await pdfButton.click();
    await page.getByRole('alert').filter({ hasText: '残り1項目' }).waitFor();
    assert.deepEqual(staleDownloads, [], 'The export checks saved data again even if its view is stale');
    page.off('download', onDownload);
    await page.reload();
    await confirmAction(page, () => button('全チェック解除').click());
    assert(!await gps.isChecked());
    assert.equal(await page.getByRole('progressbar').getAttribute('aria-valuenow'), '0');
    assert(await pdfButton.isDisabled());

    await button('‹ 一覧へ').click();
    await button('テンプレート').click();
    await button('＋ テンプレートを作成').click();
    await page.getByRole('heading', { name: 'テンプレートの編集' }).waitFor();
    assert.equal(await text('対象名').count(), 0);
    await text('タイトル').fill(label);
    await button('＋ 区分を追加').click();
    await text('区分名').fill('動作の確認');
    await page.locator('summary', { hasText: '複数行から一括追加' }).click();
    await text('追加する項目').fill('写真を撮影\nＧＰＳの動作\n配線の固定');
    await button('入力した行を追加').click();
    await text('備考').nth(1).fill('規定の確認手順');
    await button('＋ 備考欄を追加').click();
    const destination = 'https://example.test/register?model=tv&lang=ja#start';
    const remarks = '登録先（' + destination + '）。\n' + destination;
    await text('報告書の備考').fill(remarks);
    const reportLink = page.locator('.remarks-panel').getByRole('link', { name: destination, exact: true });
    assert.equal(await reportLink.count(), 1);
    assert.equal(await reportLink.getAttribute('href'), destination);
    await button('‹ 一覧へ').click();
    assert.equal(await button('テンプレート').getAttribute('aria-pressed'), 'true');
    assert.equal(await card(label).count(), 1);
    await card(label).getByRole('button', { name: 'このテンプレートを使う' }).click();
    assert.equal(await text('対象名').inputValue(), '');
    assert(await group('動作の確認').isVisible(), 'Reusing a template preserves its sections');
    assert.equal(await text('ＧＰＳの動作 の備考').inputValue(), '規定の確認手順');
    assert.equal(await text('報告書の備考').inputValue(), remarks);
    assert.equal(await reportLink.getAttribute('target'), '_blank');
    const itemNote = text('ＧＰＳの動作 の備考');
    const itemLink = page.locator('.record-item').getByRole('link', { name: destination, exact: true });
    await itemNote.fill('(' + destination + ').');
    assert.equal(await itemLink.getAttribute('href'), destination);
    await itemNote.fill('規定の確認手順');
    assert.equal(await itemLink.count(), 0);
    await page.reload();
    assert.equal(await reportLink.getAttribute('href'), destination);
    assert.equal(await reportLink.evaluate(link => getComputedStyle(link).textDecorationLine), 'underline');
    await checkLayout(page);
    await text('対象名').fill('再利用した記録');
    await check('写真を撮影').check();
    await check('ＧＰＳの動作').check();
    await check('配線の固定').check();
    assert(await pdfButton.isEnabled());
    await check('未完了のみ表示').check();
    const templateBefore = (await saved(page)).find(list => list.template);
    await addRecordItem.click();
    const submitItem = addItemDialog.getByRole('button', { name: '追加する' });
    assert(await submitItem.isDisabled(), 'A blank name cannot add an item');
    const addedName = '車種固有の警告表示を確認';
    await addItemDialog.getByLabel('項目名').fill(' ' + addedName + ' ');
    await addItemDialog.getByLabel('追加先の区分').selectOption({ label: '動作の確認' });
    await submitItem.click();
    assert(await group('動作の確認').getByRole('checkbox', { name: addedName }).isVisible());
    assert(await check('未完了のみ表示').isChecked());
    assert(await pdfButton.isDisabled(), 'A new unchecked item blocks standard export');
    assert(await attachmentButton.isDisabled(), 'A new unchecked item blocks attachment export');
    assert.deepEqual((await saved(page)).find(list => list.template), templateBefore, 'Adding to a record preserves its template');
    await check(addedName).check();
    assert(await pdfButton.isEnabled());
    await page.reload();
    assert(await check(addedName).isChecked(), 'The added item and its status survive a reload');
    const removeName = '配線の固定';
    const removeRecordItem = button('「' + removeName + '」を削除');
    await check(removeName).uncheck();
    const beforeRemoval = (await saved(page)).find(list => list.target === '再利用した記録').items;
    assert(await pdfButton.isDisabled());
    await removeRecordItem.click();
    assert.equal(await check(removeName).count(), 0);
    assert(await pdfButton.isEnabled(), 'Deleting the last unchecked item allows PDF export');
    assert(await attachmentButton.isEnabled());
    assert.deepEqual((await saved(page)).find(list => list.template), templateBefore, 'Removing a record item preserves its template');
    await undo.click();
    assert.deepEqual((await saved(page)).find(list => list.target === '再利用した記録').items, beforeRemoval);
    assert(await pdfButton.isDisabled(), 'Undo restores the unchecked item to the progress and PDF requirements');
    await removeRecordItem.click();
    await page.reload();
    assert.equal(await check(removeName).count(), 0, 'Removal survives a reload');
    await addRecordItem.click();
    await addItemDialog.getByRole('button', { name: '＋ 区分を追加' }).click();
    const sectionDialog = page.getByRole('dialog', { name: '区分を追加' });
    const sectionSubmit = sectionDialog.getByRole('button', { name: '追加する' });
    assert(await sectionSubmit.isDisabled());
    const customSection = '車種別の確認';
    await sectionDialog.getByLabel('区分名').fill(customSection);
    await sectionSubmit.click();
    assert(await group(customSection).isVisible(), 'An empty section appears immediately');
    assert(await pdfButton.isEnabled(), 'An empty section does not count as an unchecked item');
    await page.reload();
    assert(await group(customSection).isVisible(), 'The new section survives a reload');
    await addRecordItem.click();
    assert.equal(await addItemDialog.getByLabel('追加先の区分').locator('option:checked').textContent(), customSection);
    const customItem = '車両固有の設定を確認';
    await addItemDialog.getByLabel('項目名').fill(customItem);
    await submitItem.click();
    assert(await group(customSection).getByRole('checkbox', { name: customItem }).isVisible());
    assert.deepEqual((await saved(page)).find(list => list.template), templateBefore);
    await button('‹ 一覧へ').click();
    assert.equal(await button('実施記録').getAttribute('aria-pressed'), 'true');
    const search = page.getByRole('searchbox', { name: 'チェックリストを検索' });
    await search.fill('gps');
    assert.equal(await card(label).count(), 2, 'Search matches full-width item text');
    await search.fill(targetLines[1]);
    assert.equal(await card(label).count(), 1);
    assert((await card(label).innerText()).includes(target), 'The list displays the target name on separate lines');
    await card(label).getByRole('button', { name: '複製' }).click();
    assert.equal(await text('タイトル').inputValue(), label + '（コピー）');
    await button('‹ 一覧へ').click();
    const copied = card(label + '（コピー）');
    await copied.getByRole('button', { name: '削除' }).click();
    assert.equal(await copied.count(), 0);
    await undo.click();
    assert.equal(await copied.count(), 1);
    const records = await saved(page);
    const reusable = records.find(list => list.template);
    assert.equal(reusable.items.find(item => item.text === '写真を撮影').done, false);
    assert.equal(reusable.target, '');

    const separate = JSON.parse(fs.readFileSync(await (await download(page, page.locator('#export'))).path(), 'utf8'));
    assert.deepEqual(separate, { type: 'worktools_checklists', version: 1, lists: records });
    assert((await restore(page, { ...separate, lists: [] }, false)).includes('0件'));
    assert.deepEqual(await saved(page), records);
    await restore(page, { ...separate, lists: [] });
    await toast.filter({ hasText: '復元しました' }).waitFor();
    assert.deepEqual(await saved(page), []);
    await restore(page, separate);
    await toast.filter({ hasText: '復元しました' }).waitFor();
    assert.deepEqual(await saved(page), records);
    await page.goto(base + '/settings/');
    const unified = JSON.parse(fs.readFileSync(await (await download(page, page.locator('#export'))).path(), 'utf8'));
    assert.equal(unified.version, 4);
    assert.deepEqual(unified.checklists, { version: 1, lists: records });

    for (const version of [1, 2, 3, 4]) {
      const legacy = { ...unified, version };
      delete legacy.checklists;
      if (version < 4) delete legacy.inventory;
      const message = await restore(page, legacy);
      assert(message.includes('現在の実施記録とテンプレートは保持されます'));
      await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('復元しました') && !document.querySelector('#export').disabled);
      assert.deepEqual(await saved(page), records, 'An older backup keeps checklist data');
    }
    const empty = { ...unified, checklists: { version: 1, lists: [] } };
    await restore(page, empty);
    await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('復元しました') && !document.querySelector('#export').disabled);
    assert.deepEqual(await saved(page), [], 'An explicit empty unified backup can replace the checklist store');
    await restore(page, unified);
    await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('復元しました') && !document.querySelector('#export').disabled);
    assert.deepEqual(await saved(page), records, 'Unified restore restores records and templates');

    const invalid = { ...unified, profile: { business: '書き込まれない架空設定' }, checklists: { version: 1, lists: [records[0], records[0]] } };
    let invalidConfirmed = false;
    const unexpectedDialog = dialog => { invalidConfirmed = true; return dialog.dismiss(); };
    page.on('dialog', unexpectedDialog);
    await page.locator('#import').setInputFiles({
      name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(invalid))
    });
    await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('復元できませんでした'));
    page.off('dialog', unexpectedDialog);
    assert.equal(invalidConfirmed, false);
    assert.deepEqual(await saved(page), records);
    assert.equal(await page.evaluate(() => localStorage.getItem('worktools_profile_v1')), null);

    await page.evaluate(() => {
      const transaction = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (...args) {
        const tx = transaction.apply(this, args);
        if (this.name === 'worktools_inventory_v1' && args[1] === 'readwrite') queueMicrotask(() => tx.abort());
        return tx;
      };
    });
    await restore(page, empty);
    await page.waitForFunction(() => document.querySelector('#status').textContent.includes('復元前に戻しました') && !document.querySelector('#export').disabled);
    assert.deepEqual(await saved(page), records, 'Checklist data is rolled back when the inventory transaction fails');

    if (outputDir) {
      await page.goto(base + '/checklist/');
      await card(label).first().getByRole('button', { name: '開く' }).click();
      await page.screenshot({ path: path.join(outputDir, safari ? 'record-webkit.png' : desktop ? 'record-desktop.png' : 'record-mobile.png') });
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(base + '/checklist/');
    await card(label).first().getByRole('button', { name: '開く' }).click();
    assert.equal(await page.locator('.progress-bar').evaluate(bar => getComputedStyle(bar).transitionDuration), '0s');
    assert.equal(await page.locator('#app').evaluate(app => app.getAnimations().length), 0);
    await button('報告書へ').click();
    assert(await page.getByRole('heading', { name: '作業報告書' }).evaluate(heading => heading === document.activeElement),
      'Jump to report moves focus to its heading');
    assert(await button('報告書PDFを作成').evaluate(button => {
      const box = button.getBoundingClientRect();
      return box.top >= 0 && box.bottom < window.innerHeight;
    }));
    await verifyDragSorting(page, context);
    assert.deepEqual(errors, []);
    assert.deepEqual(requests, []);
    console.log('PASS: sections, editing, autosave, search, templates, progress, gated PDF and dedicated/unified backup');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
