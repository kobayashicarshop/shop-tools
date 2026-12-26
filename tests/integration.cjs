const { chromium } = require('playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const base = process.env.TEST_BASE_URL || 'http://127.0.0.1:8765';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4////fwAJ+wP9kEQ+5gAAAABJRU5ErkJggg==','base64');
const viewport = { width: Number(process.env.TEST_VIEWPORT_WIDTH || 390), height: 844 };

async function assertLayout(page) {
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Content fits the viewport');
  const activeNav = page.locator('.tool-nav a[aria-current="page"]');
  assert.equal(await activeNav.evaluate(link => getComputedStyle(link).backgroundColor), 'rgb(240, 240, 240)');
}

async function assertDocumentLayout(page) {
  assert.equal(await page.locator('.top').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(245, 245, 245)');
  assert.equal(await page.locator('#s-home .primary').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(48, 48, 48)');
  await assertLayout(page);
}

async function assertPreviewActions(page) {
  assert(await page.locator('#s-preview').evaluate(preview =>
    preview.querySelector('#downloadPdf').getBoundingClientRect().bottom < preview.querySelector('canvas').getBoundingClientRect().top
  ), 'PDF controls are above the preview');
  await assertLayout(page);
}

(async()=>{
 const browser=await chromium.launch({headless:true});
 const context=await browser.newContext({acceptDownloads:true,viewport,reducedMotion:'reduce'});
 const page=await context.newPage(), errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.goto(base+'/',{waitUntil:'load'});
  assert.deepEqual(await page.locator('nav.tool-nav a').evaluateAll(links=>links.map(link=>link.dataset.toolLink)),
   ['home','receipt','estimate','calc','photo','checklist']);
  await assertLayout(page);
  assert.equal(await page.locator('a.tool[href="./estimate/"]').count(),1);
  await page.locator('a.tool[href="./receipt/"]').click();
  await page.waitForURL('**/receipt/');

  assert.equal(await page.locator('#s-home .big-btn').count(),3,'Exact three-way receipt home');
  await assertDocumentLayout(page);
  await page.locator('button[data-go="edit"]').first().click();
  assert.equal(await page.locator('#screenTitle').innerText(),'領収書を入力');
  await page.fill('#recipient','確認用テスト');
  const paymentChoices=await page.locator('#payment option').allTextContents();
  assert.deepEqual(paymentChoices,['記載しない','クレジットカード','銀行振込','現金','オンラインカード決済','後払い']);
  await page.selectOption('#payment','オンラインカード決済');
  await page.fill('#amount','28000');
  await page.fill('#purpose','作業代金として');
  await page.fill('#issuerText','テスト事業者\\n東京都〇〇区');
  await page.locator('#saveIssuer').click();
  page.once('dialog',dialog=>dialog.accept('作業費用テンプレート'));
  await page.locator('#saveTemplate').click();
  await page.locator('#create').click();
  await page.locator('#s-preview.active').waitFor();
  await assertPreviewActions(page);
  assert.equal(await page.locator('#sharePdf').count(),0,'PDF share button must be absent');
  assert.equal(await page.locator('#s-preview.active #downloadPdf').count(),1,'Keep the save button');
  assert((await page.locator('#pdfCanvas').evaluate(c=>c.width))>1500);
  const printLayout=await page.locator('#pdfCanvas').evaluate(c=>{
    const ctx=c.getContext('2d'),k=c.width/1654,p=(x,y)=>Array.from(ctx.getImageData(Math.round(x*k),Math.round(y*k),1,1).data).slice(0,3);
    return {paperEdge:p(64,60),headerRule:p(400,216),outsideFrame:p(64,570),size:[c.width,c.height]};
  });
  assert.deepEqual(printLayout.size,[2339,1654],'Match reference image resolution');
  assert(printLayout.paperEdge.every(v=>v>245),'Reference receipt uses a clean white paper without a frame');
  assert(printLayout.headerRule.every(v=>v<100),'Reference receipt has a thin horizontal rule under the title');
  assert(printLayout.outsideFrame.every(v=>v>245),'No enclosing border must be drawn around the receipt');

  const downloadPromise=page.waitForEvent('download');
  await page.locator('#downloadPdf').click();
  const download=await downloadPromise;
  assert(download.suggestedFilename().endsWith('.pdf'));
  const pdfBytes=fs.readFileSync(await download.path());
  assert.equal(pdfBytes.subarray(0,4).toString(),'%PDF');
  assert(pdfBytes.includes(Buffer.from('/Width 2339 /Height 1654')),'Match reference PDF raster resolution');
  assert(pdfBytes.includes(Buffer.from('/MediaBox [0 0 841.89 595.28]')),'PDF should be A4 landscape');
  await page.waitForFunction(()=>JSON.parse(localStorage.getItem('receipt_unified_history_v2')||'[]').length>=1);
  await page.locator('#back').click();
  await page.locator('#back').click();
  await page.locator('button[data-go="history"]').click();
  assert((await page.locator('#historyList .item').count())>=1,'History must list saved PDFs');
  await page.locator('#back').click();
  await page.locator('button[data-go="templates"]').click();
  assert((await page.locator('#templateList .item').count())>=1,'Templates should be available');
  await page.locator('[data-load-template]').first().click();
  assert.equal(await page.inputValue('#amount'),'28000');
  await page.locator('nav.tool-nav a[data-tool-link="calc"]').click();
  await page.waitForURL('**/merchant-calculator/');
  assert.equal(await page.locator('#heading').count(),1);
  await assertLayout(page);
  await page.locator('[data-page="fee"]').click();
  assert.equal(await page.locator('[data-mode="deduct"]').getAttribute('aria-pressed'), 'true');
  await page.fill('#amount','30000');
  assert.equal(await page.locator('#feeResults .result strong').innerText(),'23,400円');
  await assertLayout(page);
  await page.locator('nav.tool-nav a[data-tool-link="receipt"]').click();
  await page.waitForURL('**/receipt/');
  await page.locator('#s-home button[data-go="edit"]').click();
  assert.equal(await page.inputValue('#recipient'),'確認用テスト','Receipt draft should survive switching');

  await page.locator('nav.tool-nav a[data-tool-link="photo"]').click();
  await page.waitForURL('**/before-after-tsukurukun/');
  await assertLayout(page);
  await page.locator('#reportDetails summary').click();
  await page.locator('#customerName').fill('写真保存テスト');
  await page.locator('#reportDetails summary').click();
  const before=page.locator('input[data-file="before"]').first();
  const after=page.locator('input[data-file="after"]').first();
  await before.setInputFiles({name:'before.png',mimeType:'image/png',buffer:png});
  await page.waitForFunction(()=>document.querySelectorAll('img.photo').length>=1);
  await after.setInputFiles({name:'after.png',mimeType:'image/png',buffer:png});
  await page.waitForFunction(()=>document.querySelectorAll('img.photo').length>=2);
  await page.locator('[data-panel="comparison"] summary').click();
  await page.locator('[data-mode="slider"]').click();
  assert.equal(await page.locator('[data-mode="slider"]').getAttribute('aria-pressed'),'true');
  const comparisonPosition=page.locator('[data-slider]');
  await comparisonPosition.press('ArrowRight');
  const dividerPosition=await comparisonPosition.inputValue();
  await page.getByRole('button',{name:'重ねて位置合わせ'}).click();
  const sliderSurface=page.locator('[data-slide-surface]');
  assert.equal(await sliderSurface.getAttribute('data-aligning'),'true');
  assert.equal(await page.locator('.slider-layer.after').evaluate(el=>getComputedStyle(el).opacity),'0.5');
  await sliderSurface.scrollIntoViewIfNeeded();
  const photoBounds=await sliderSurface.boundingBox();
  const startX=photoBounds.x+photoBounds.width*.5, startY=photoBounds.y+photoBounds.height*.5;
  await page.mouse.move(startX,startY);
  await page.mouse.down();
  await page.mouse.move(startX+photoBounds.width*.15,startY+photoBounds.height*.1);
  await page.mouse.up();
  assert.equal(await comparisonPosition.inputValue(),dividerPosition);
  assert.equal(await page.getByRole('slider',{name:'作業前の左右'}).inputValue(),'0');
  assert(Math.abs(Number(await page.getByRole('slider',{name:'作業後の左右'}).inputValue())-15)<.6);
  assert(Math.abs(Number(await page.getByRole('slider',{name:'作業後の上下'}).inputValue())-10)<.6);
  await page.getByRole('button',{name:'作業後を拡大'}).click();
  assert.equal(await page.locator('[data-alignment-zoom]').innerText(),'102%');
  await page.getByRole('button',{name:'比較に戻る'}).click();
  assert.equal(await sliderSurface.getAttribute('data-aligning'),'false');
  assert.equal(await comparisonPosition.inputValue(),dividerPosition);
  await page.locator('label.tool-toggle').click();
  assert.equal(await page.locator('[data-labels]').isChecked(),false);
  await page.locator('[data-panel="pdf"] summary').click();
  await page.locator('[data-pdf-layout]').selectOption('lr');
  await page.locator('[data-marker-kind="before"]').selectOption('circle');
  await page.locator('[data-marker-target="before"] img').waitFor();
  await page.locator('[data-marker-target="before"]').press('ArrowRight');
  await page.waitForFunction(()=>document.querySelector('#saveStatus')?.textContent.includes('保存済み'));

  await page.locator('#openPdfPreview').click();
  await page.waitForFunction(()=>!document.querySelector('#savePreviewPdf').disabled);
  await page.locator('#pdfPreviewImage').waitFor();
  await page.locator('#closePdfPreview').click();

  // Hold the final PDF assembly long enough to check the real progress state.
  await page.evaluate(()=>{
   const prototype=window.PDFLib.PDFDocument.prototype;
   const save=prototype.save;
   prototype.save=function(options){
    return new Promise(resolve=>{
     window.finishPhotoPdf=()=>{prototype.save=save;resolve(save.call(this,options))};
    });
   };
  });
  await page.locator('[data-panel="comment"] summary').click();
  await page.locator('[data-text="title"]').fill('作業記録の確認');
  const photoDownload=page.waitForEvent('download');
  await page.locator('#createPdf').click();
  await page.waitForFunction(()=>typeof window.finishPhotoPdf==='function');
  const pdfControl=page.locator('#createPdf');
  assert.equal(await pdfControl.getAttribute('aria-busy'),'true');
  assert.equal(await pdfControl.isDisabled(),true);
  assert.equal(await page.locator('#sharePdf').isDisabled(),true);
  assert.equal(await page.locator('#photoEditor').evaluate(el=>el.inert),true);
  assert.match(await pdfControl.evaluate(el=>getComputedStyle(el,'::before').backgroundImage),/conic-gradient/);
  assert.equal(await pdfControl.evaluate(el=>getComputedStyle(el,'::before').animationName),'none');
  await page.waitForFunction(()=>document.querySelector('#saveStatus')?.textContent.includes('保存済み'));
  await page.evaluate(()=>window.finishPhotoPdf());
  const photoFile=await photoDownload;
  const photoPdf=fs.readFileSync(await photoFile.path());
  assert.equal(photoPdf.subarray(0,8).toString(),'%PDF-1.7');
  assert(photoPdf.includes(Buffer.from('/Count 1')));
  assert(photoPdf.includes(Buffer.from('/FontFile2')) && photoPdf.includes(Buffer.from('/ToUnicode')), 'PDF embeds a Japanese text font');
  assert(photoPdf.length <= 4_000_000, 'The downloadable PDF fits the attachment limit');
  await page.locator('#toast.show[data-tone="success"]').waitFor();

  await page.locator('nav.tool-nav a[data-tool-link="home"]').click();
  await page.waitForURL(base+'/');
  await page.locator('nav.tool-nav a[data-tool-link="photo"]').click();
  await page.waitForURL('**/before-after-tsukurukun/');
  await page.locator('#reportDetails summary').click();
  assert.equal(await page.inputValue('#customerName'),'写真保存テスト','Photo draft should survive navigation');
  assert((await page.locator('img.photo').count())>=2,'Restored comparison images should remain visible');
  assert.equal(await page.locator('[data-mode="slider"]').getAttribute('aria-pressed'),'true');
  const restoredPdfSettings=page.locator('[data-panel="pdf"]');
  await restoredPdfSettings.locator('summary').click();
  assert.equal(await restoredPdfSettings.locator('[data-pdf-layout]').inputValue(),'lr');
  assert.equal(await restoredPdfSettings.locator('[data-marker-kind="before"]').inputValue(),'circle');
  assert.equal(await restoredPdfSettings.locator('.marker-pointer[data-kind="circle"]').evaluate(el=>el.style.getPropertyValue('--marker-x')),'52%');

  // Quotation: inclusive input is the default; unit fields are completely removed.
  await page.goto(base+'/estimate/');
  assert.equal(await page.locator('#s-home .big-btn').count(),3);
  await assertDocumentLayout(page);
  await page.locator('#s-home button[data-go="edit"]').click();
  assert.equal(await page.locator('input[name="priceMode"]:checked').inputValue(),'incl','Default mode is tax-inclusive');
  assert.equal(await page.locator('[data-field="unit"]').count(),0,'There must be no unit input field');
  assert.equal(await page.locator('#showTaxDetails').isChecked(),false,'Tax display still defaults OFF');
  await page.fill('#recipient','見積テスト宛先');
  await page.fill('#subject','機器取付見積もり');
  await page.fill('#issuerText','テスト事業者');
  await page.locator('.estimate-line').first().locator('[data-field="description"]').fill('取付工賃');
  await page.locator('.estimate-line').first().locator('[data-field="quantity"]').fill('2');
  await page.locator('.estimate-line').first().locator('[data-field="unitPrice"]').fill('10000');
  await page.locator('#addItem').click();
  await page.locator('.estimate-line').nth(1).locator('[data-field="description"]').fill('部品');
  await page.locator('.estimate-line').nth(1).locator('[data-field="unitPrice"]').fill('5000');
  await page.locator('.estimate-line').nth(1).locator('[data-field="rate"]').selectOption('8');
  assert.equal((await page.locator('#liveTotal').innerText()).trim(),'¥25,000','Mixed 10%/8% inclusive input must not add tax again');

  // Switching only changes interpretation, never silently edits entered prices.
  await page.locator('#priceModePicker label:has(input[value="excl"])').click();
  assert.equal((await page.locator('#liveTotal').innerText()).trim(),'¥27,400','Exclusive mode adds grouped 10%/8% tax');
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('estimate_worktools_price_mode_v1'))),'excl','Price mode preference is saved');
  assert.equal(await page.locator('.estimate-line').first().locator('[data-field="unitPrice"]').inputValue(),'10000');
  await page.reload();
  await page.locator('#s-home button[data-go="edit"]').click();
  assert.equal(await page.locator('input[name="priceMode"]:checked').inputValue(),'excl','Remember price mode across reload');
  assert.equal((await page.locator('#liveTotal').innerText()).trim(),'¥27,400','Reloaded draft keeps exclusive calculation');
  await page.locator('#priceModePicker label:has(input[value="incl"])').click();
  assert.equal((await page.locator('#liveTotal').innerText()).trim(),'¥25,000');
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('estimate_worktools_price_mode_v1'))),'incl');

  await page.locator('#create').click();
  await page.locator('#s-preview.active').waitFor();
  await assertPreviewActions(page);
  assert.equal(await page.locator('#previewPages canvas').count(),1);
  const noUnitInk=await page.locator('#previewPages canvas').evaluate(canvas=>{
   const data=canvas.getContext('2d').getImageData(1060,765,110,65).data;
   let dark=0;for(let i=0;i<data.length;i+=4)if(Math.max(data[i],data[i+1],data[i+2])<140)dark++;return dark;
  });
  assert(noUnitInk<25,'No unit is rendered in the former unit column');
  const taxPixels=async()=>page.locator('#previewPages canvas').evaluate(canvas=>{
   const px=canvas.getContext('2d').getImageData(1000,1740,550,95).data;
   let dark=0;for(let i=0;i<px.length;i+=4)if(px[i]<140&&px[i+1]<140&&px[i+2]<140)dark++;return dark;
  });
  const defaultInk=await taxPixels();
  assert(defaultInk<25,'Tax details OFF leaves breakdown blank');
  await page.locator('#back').click();
  await page.locator('label.switch:has(#showTaxDetails)').click();
  assert.equal(await page.locator('#showTaxDetails').isChecked(),true);
  await page.locator('#create').click();
  await page.locator('#s-preview.active').waitFor();
  assert((await taxPixels())>defaultInk+150,'Tax breakdown appears only when enabled');
  await page.locator('#back').click();
  await page.locator('label.switch:has(#showTaxDetails)').click();
  await page.reload();
  await page.locator('#s-home button[data-go="edit"]').click();
  assert.equal(await page.locator('input[name="priceMode"]:checked').inputValue(),'incl');
  assert.equal(await page.locator('#showTaxDetails').isChecked(),false);
  assert.equal(await page.inputValue('#recipient'),'見積テスト宛先');
  assert.equal(await page.locator('[data-field="unit"]').count(),0);

  await page.locator('#create').click();
  await page.locator('#s-preview.active').waitFor();
  const quoteDownloadPromise=page.waitForEvent('download');
  await page.locator('#downloadPdf').click();
  const quoteDownload=await quoteDownloadPromise;
  const quotePdf=fs.readFileSync(await quoteDownload.path());
  assert.equal(quotePdf.subarray(0,4).toString(),'%PDF');
  assert(quotePdf.includes(Buffer.from('/MediaBox [0 0 595.28 841.89]')),'A4 portrait PDF');
  await page.waitForFunction(()=>JSON.parse(localStorage.getItem('estimate_worktools_history_v1')||'[]').length>=1);
  await page.locator('#back').click();await page.locator('#back').click();
  await page.locator('#s-home button[data-go="history"]').click();
  assert.equal(await page.locator('#historyList .item').count(),1);
  await page.locator('#historyList [data-reuse]').first().click();
  assert.equal(await page.locator('input[name="priceMode"]:checked').inputValue(),'incl','History preserves price mode');
  assert.equal(await page.locator('[data-field="unit"]').count(),0);
  await page.locator('#back').click();
  await page.locator('#s-home button[data-go="edit"]').click();
  page.once('dialog',dialog=>dialog.accept('定番のお見積り'));
  await page.locator('#saveTemplate').click();
  page.once('dialog',dialog=>dialog.accept());
  await page.locator('#clearDraft').click();
  assert.equal(await page.locator('input[name="priceMode"]:checked').inputValue(),'incl','New quotes inherit inclusive preference');
  await page.locator('#back').click();
  await page.locator('#s-home button[data-go="templates"]').click();
  assert.equal(await page.locator('#templateList .item').count(),1);
  await page.locator('#templateList [data-template]').first().click();
  assert.equal(await page.locator('input[name="priceMode"]:checked').inputValue(),'incl','Templates preserve price mode');
  assert.equal(await page.locator('[data-field="unit"]').count(),0);
  await page.locator('#back').click();
  await page.locator('#s-home button[data-go="edit"]').click();
  await page.fill('#recipient','複数ページ見積テスト');
  await page.fill('#issuerText','テスト事業者');
  await page.locator('.estimate-line').first().locator('[data-field="description"]').fill('基礎作業');
  await page.locator('.estimate-line').first().locator('[data-field="unitPrice"]').fill('1000');
  for(let j=0;j<10;j++){
    await page.locator('#addItem').click();
    const item=page.locator('.estimate-line').last();
    await item.locator('[data-field="description"]').fill('追加工事項目 '+(j+1));
    await item.locator('[data-field="unitPrice"]').fill('1000');
  }
  await page.locator('#create').click();
  await page.locator('#s-preview.active').waitFor();
  assert.equal(await page.locator('#previewPages canvas').count(),2);
  const multiDownload=page.waitForEvent('download');
  await page.locator('#downloadPdf').click();
  const secondFile=await multiDownload;
  const secondPdf=fs.readFileSync(await secondFile.path());
  assert(secondPdf.includes(Buffer.from('/Count 2')),'11-item quote has two PDF pages');
  await page.waitForFunction(()=>JSON.parse(localStorage.getItem('estimate_worktools_history_v1')||'[]').length>=2);

  await page.goto(base+'/settings/');
  await assertLayout(page);
  await page.fill('#business','テスト事業者');
  await page.locator('#saveProfile').click();
  assert((await page.locator('#status').innerText()).includes('保存しました'));
  assert.equal(await page.locator('#status').getAttribute('data-tone'),'success');
  const backupDownload=page.waitForEvent('download');
  await page.locator('#export').click();
  const backupFile=await backupDownload;
  const backup=JSON.parse(fs.readFileSync(await backupFile.path(),'utf8'));
  assert.equal(backup.version,4,'Unified backup version 4');
  assert.deepEqual(backup.inventory,{version:1,products:[],movements:[]},'Inventory is included even when empty');
  assert(backup.receipt.history.length>=1,'Receipt history must be included in unified backup');
  assert(Object.keys(backup.receiptPdfs).length>=1,'Actual receipt PDF blobs must be backed up');
  assert(backup.estimate.history.length>=1,'Quotation history in unified backup');
  assert(Object.keys(backup.estimatePdfs).length>=1,'Quote PDF binary in unified backup');
  await page.locator('nav.tool-nav a[data-tool-link="receipt"]').click();
  await page.waitForURL('**/receipt/');
  await page.locator('#s-home button[data-go="edit"]').click();
  assert.equal(await page.inputValue('#recipient'),'確認用テスト');
  assert.equal(errors.length,0,'JS runtime errors: '+errors.join('; '));
  console.log('PASS: unified home, receipt, estimates, taxes, portrait PDFs, history, photo-draft and backup');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});
