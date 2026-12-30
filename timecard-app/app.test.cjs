/* Dependency-free DOM harness: verifies wiring and storage, not browser layout. */
const assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const M=require('./model.js'),html=fs.readFileSync(path.join(__dirname,'index.html'),'utf8'),js=fs.readFileSync(path.join(__dirname,'app.js'),'utf8');
class Element{
 constructor(){this.hidden=false;this.disabled=false;this.style={};this.dataset={};this.attrs={};this.children=[];this.listeners={};this.value='';this.textContent='';this.classList={toggle(){},add(){}};}
 addEventListener(t,fn){this.listeners[t]=fn;} fire(t){return this.listeners[t]?.({preventDefault(){},target:this});} click(){return this.fire('click');}
 append(...nodes){this.children.push(...nodes);} appendChild(n){this.append(n);} replaceChildren(){this.children=[];} get lastChild(){return this.children.at(-1);}
 setAttribute(k,v){this.attrs[k]=v;} removeAttribute(k){delete this.attrs[k];} showModal(){this.open=true;} close(){this.open=false;} remove(){}
}
const nodes=Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(x=>[x[1],new Element()]));
for(const id of ['editEndLabel','recordDialog','salesDialog'])nodes[id].hidden=false;
const select=attr=>[...html.matchAll(new RegExp('data-'+attr+'="([^"]+)"','g'))].map(m=>{const b=new Element();b.dataset[attr]=m[1];return b;});
const sets={'[data-mode]':select('mode'),'[data-view]':select('view'),'[data-close]':select('close')};
const document={getElementById:id=>nodes[id],querySelectorAll:q=>sets[q]||[],createElement:()=>new Element(),addEventListener(){},body:new Element(),hidden:false};
let stored=null,tick=null,fakeNow=M.parseDateTime("2026-12-30T23:59:59");
class TestDate extends Date{static now(){return fakeNow??Date.now();}}
const window={Timecard:M,addEventListener(){},scrollTo(){}};
const context={window,document,localStorage:{getItem:()=>stored,setItem:(_,value)=>{stored=value}},navigator:{onLine:true},location:{protocol:'file:',hostname:''},confirm:()=>true,setTimeout:()=>0,clearTimeout(){},setInterval(fn){tick=fn;},Date:TestDate,Math,JSON,Object,console,Blob,URL:{createObjectURL(blob){assert.equal(blob.type,'application/pdf');return 'blob:rc-pdf-test';},revokeObjectURL(){}}};
vm.runInNewContext(js,context);
const state=()=>JSON.parse(stored);
assert.equal(nodes.status.textContent,'退勤中');
assert.equal(nodes.currentTime.textContent,'23:59:59');
assert.equal(nodes.currentTime.attrs.datetime,'2026-12-30T23:59:59+09:00');
fakeNow+=1000;tick();assert.equal(nodes.currentTime.textContent,'00:00:00');
assert.equal(nodes.currentTime.attrs.datetime,'2026-12-31T00:00:00+09:00');
fakeNow=null;tick();
nodes.clockIn.click();assert.equal(M.active(state()).type,'other');
// Force real elapsed intervals by using already elapsed, valid records in storage.
let s=state();s.records[0].start-=60000;stored=JSON.stringify(s);
sets['[data-mode]'].find(b=>b.dataset.mode==='travel').click();assert.equal(M.active(state()).type,'travel');
nodes.activeDetails.click();nodes.editJob.value='テスト案件';nodes.editVehicle.value='テスト車';nodes.recordForm.fire('submit');assert.equal(M.active(state()).job,'テスト案件');
s=state();s.records[0].end-=30000;s.records[1].start-=30000;stored=JSON.stringify(s);
sets['[data-mode]'].find(b=>b.dataset.mode==='work').click();assert.equal(M.active(state()).type,'work');assert.equal(M.active(state()).job,'テスト案件');
nodes.clockOut.click();assert.equal(M.active(state()),null);
nodes.todaySalesEdit.click();nodes.salesAmount.value='17000';nodes.salesForm.fire('submit');assert.equal(state().sales[M.dayKey(Date.now())],17000);
nodes.todayHistory.click();assert.ok(nodes.historyList.children.length>0);
sets['[data-view]'].find(b=>b.dataset.view==='report').click();assert.equal(nodes.monthSales.textContent,'17,000円');
console.log('DOM harness passed: clock display, midnight rollover, UI events, persist, job editing, task switch, clock-out, sales, history, monthly report.');
// Test new controls with deterministic historical times (all records remain in the past).
stored=JSON.stringify(M.empty());
const base=Math.floor((Date.now()-20*60000)/1000)*1000;
fakeNow=base;tick();
sets['[data-view]'].find(b=>b.dataset.view==='today').click();
nodes.clockIn.click();
fakeNow+=1000;
sets['[data-mode]'].find(b=>b.dataset.mode==='work').click();
fakeNow+=120000;tick();assert.equal(nodes.timer.textContent,'00:02:00');
nodes.pauseToggle.click();assert.equal(nodes.status.textContent,'一時停止中');
fakeNow+=60000;tick();assert.equal(nodes.timer.textContent,'00:02:00');
assert.ok(sets['[data-mode]'].every(b=>b.disabled));
nodes.pauseToggle.click();assert.equal(M.active(state()).type,'work');
fakeNow+=60000;tick();assert.equal(nodes.timer.textContent,'00:03:00');
nodes.clockOut.click();assert.equal(M.active(state()),null);
fakeNow+=1000;nodes.rcClockIn.click();assert.equal(M.active(state()).type,'rc');
assert.equal(nodes.status.textContent,'R&C 勤務中');assert.equal(nodes.rcClockOut.hidden,false);
assert.ok(sets['[data-mode]'].every(b=>b.disabled));
fakeNow+=120000;tick();nodes.pauseToggle.click();
fakeNow+=60000;tick();assert.equal(nodes.timer.textContent,'00:02:00');
nodes.pauseToggle.click();fakeNow+=60000;tick();
assert.equal(nodes.timer.textContent,'00:03:00');
nodes.rcClockOut.click();
assert.equal(nodes.rcToday.textContent,'0時間03分');
assert.equal(nodes.todayNet.textContent,'0時間03分');
assert.equal(nodes.rcPausedToday.textContent,'0時間01分');
sets['[data-view]'].find(b=>b.dataset.view==='report').click();assert.equal(nodes.rcMonth.textContent,'0時間03分');
console.log('DOM harness passed: pause/resume buttons, frozen timer, separate R&C punch and totals.');

(async()=>{
 const month=nodes.reportMonth.value,original=stored;let calls=0;
 window.RcPdf={async createPdf(snapshot,selectedMonth,now){calls++;assert.equal(selectedMonth,month);assert.equal(now,fakeNow);assert.deepEqual(snapshot,JSON.parse(original));return new Blob(['%PDF-1.4\n'],{type:'application/pdf'});}};
 const pending=nodes.rcPdfExport.click();assert.equal(nodes.rcPdfExport.disabled,true);await nodes.rcPdfExport.click();
 await pending;
 assert.equal(calls,1);assert.equal(nodes.rcPdfExport.disabled,false);assert.equal(nodes.rcPdfExport.textContent,'R&C勤務表をPDF出力');
 assert.equal(document.body.lastChild.download,'RC_出勤退勤記録_'+month+'.pdf');assert.equal(stored,original);
 console.log('DOM harness passed: R&C selected-month PDF export, click guard and unmodified records.');
})().catch(e=>{console.error(e);process.exitCode=1;});
