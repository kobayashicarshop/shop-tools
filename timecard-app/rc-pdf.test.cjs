'use strict';
const assert=require('node:assert/strict'),M=require('./model.js'),PDF=require('./rc-pdf.js');
const d=M.parseDateTime,h=3600000;
const month='2026-12',now=d('2027-01-01T12:00:00');
let s=M.empty();
function shift(start,end,stop,resume){
 s=M.switchMode(s,'rc',d(start));if(stop){s=M.pause(s,d(stop));s=M.resume(s,d(resume));}s=M.clockOut(s,d(end));
}
shift('2026-11-30T23:30','2026-12-01T00:30');
shift('2026-12-01T09:00','2026-12-01T17:30','2026-12-01T12:00','2026-12-01T12:30');
shift('2026-12-04T09:00','2026-12-04T13:00');
shift('2026-12-04T15:00','2026-12-04T18:00');
shift('2026-12-05T23:00','2026-12-06T01:00');
s=M.switchMode(s,'work',d('2026-12-08T09:00'));s=M.clockOut(s,d('2026-12-08T17:00'));
shift('2026-12-31T23:30','2027-01-01T01:00');
const report=PDF.reportData(s,month,now);
assert.equal(report.rows.filter(r=>r.date==='2026-12-04').length,2);
const dec1=report.rows.filter(r=>r.date==='2026-12-01');
assert.equal(dec1[0].start,d('2026-12-01T00:00'));assert.equal(dec1[0].work,.5*h);assert.ok(dec1[0].notes.includes('前日から'));
assert.equal(dec1[1].work,8*h);assert.equal(dec1[1].pause,.5*h);
assert.equal(report.rows.find(r=>r.date==='2026-12-05').end,d('2026-12-06T00:00'));
assert.ok(report.rows.find(r=>r.date==='2026-12-05').notes.includes('翌日へ'));
assert.equal(report.rows.find(r=>r.date==='2026-12-08').empty,true);
assert.equal(report.rows.find(r=>r.date==='2026-12-31').work,.5*h);
const sum=M.monthly(s,month,now);
assert.equal(report.net,sum.rc);assert.equal(report.paused,sum.rcPaused);assert.equal(report.workDays,sum.rcDays);
assert.equal(PDF.reportData(M.empty(),'2028-02',now).rows.length,29);
let ongoing=M.switchMode(M.empty(),'rc',d('2026-12-29T18:00'));ongoing=M.pause(ongoing,d('2026-12-29T19:30'));
let active=PDF.reportData(ongoing,month,d('2026-12-29T21:00'));
const openRow=active.rows.find(r=>r.date==='2026-12-29');assert.equal(openRow.open,true);assert.equal(openRow.work,1.5*h);assert.equal(openRow.pause,1.5*h);assert.ok(openRow.notes.includes('一時停止中'));assert.equal(active.hasOpen,true);
assert.throws(()=>PDF.reportData(M.empty(),'2026-13',now),/対象月/);
console.log('R&C PDF report tests passed: separate records, multiple punches, pause, cross-day/month, ongoing, totals, leap year.');
if(process.argv.includes('--render')){
 (async()=>{
  const {createCanvas}=require('@napi-rs/canvas'),fs=require('node:fs');
  async function render(data,name){
   const images=[];
   for(let i=0;i<Math.ceil(data.rows.length/PDF.ROWS);i++){
    const canvas=createCanvas(Math.round(PDF.WIDTH*PDF.SCALE),Math.round(PDF.HEIGHT*PDF.SCALE)),ctx=canvas.getContext('2d');
    ctx.scale(PDF.SCALE,PDF.SCALE);PDF.drawPage(ctx,data,i);
    images.push({blob:new Blob([canvas.toBuffer('image/jpeg',94)],{type:'image/jpeg'}),width:canvas.width,height:canvas.height});
   }
   const pdf=PDF.imagePdf(images);
   fs.writeFileSync('/tmp/'+name+'.pdf',Buffer.from(await pdf.arrayBuffer()));
  }
  let typical=M.empty();
  for(let i=1;i<=31;i++){const day='2026-12-'+String(i).padStart(2,'0');if([1,2,3,5,8,9,10,12,15,16,17,19,22,23,24,26,29].includes(i)){typical=M.switchMode(typical,'rc',d(day+'T09:00'));typical=M.pause(typical,d(day+'T12:00'));typical=M.resume(typical,d(day+'T12:30'));typical=M.clockOut(typical,d(day+'T17:30'));}}
  await render(PDF.reportData(typical,month,now),'rc-attendance-test-standard');
  await render(report,'rc-attendance-test-multipage');
  await render(active,'rc-attendance-test-active');
 })().catch(e=>{console.error(e);process.exitCode=1;});
}
