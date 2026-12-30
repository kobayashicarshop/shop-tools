/* R&C monthly attendance: independent grouping and A4 PDF export, offline. */
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory(require('./model.js'));else root.RcPdf=factory(root.Timecard);})(typeof globalThis==='object'?globalThis:this,function(M){
'use strict';
const WIDTH=1240,HEIGHT=1754,SCALE=1.5,MARGIN=60,PDF_WIDTH=595.276,PDF_HEIGHT=841.89,ROWS=32;
const FONT='-apple-system, BlinkMacSystemFont, "Hiragino Sans", "Noto Sans CJK JP", Meiryo, sans-serif';
const INK='#172c38',MUTED='#556975',LINE='#d4dfe5',BLUE='#31596e',LIGHT='#f0f5f7';
const pad=n=>String(n).padStart(2,'0');
function duration(ms){return M.stopwatch(ms);}
function timeAt(ms){return M.dateTime(ms).slice(11,19);}
function dateLabel(date){const dt=new Date(M.dayStart(date)+9*3600000);return (dt.getUTCMonth()+1)+'/'+pad(dt.getUTCDate())+' ('+'日月火水木金土'[dt.getUTCDay()]+')';}
function reportData(s,month,now=Date.now()){
 if(typeof month!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))throw Error('対象月を選択してください。');
 const [start,end]=M.rangeMonth(month),groups=new Map(),rows=[];
 for(const r of s.records){if(!M.isRC(r))continue;const k=r.groupId??r.id;const list=groups.get(k)||[];list.push(r);groups.set(k,list);}
 const shifts=[...groups.values()].map(records=>{
  const first=Math.min(...records.map(r=>r.start)),last=Math.max(...records.map(r=>r.end??now)),active=records.find(r=>r.end===null);
  return {records,first,last,active};
 }).sort((a,b)=>a.first-b.first);
 let net=0,paused=0,workDays=0,hasOpen=false;
 for(let a=start;a<end;a+=M.DAY){
  const b=a+M.DAY,date=M.dayKey(a),dayRows=[];
  for(const shift of shifts){
   let first=null,last=null,work=0,pause=0,hasActive=false;
   for(const r of shift.records){
    const p=M.overlap(r,a,b,now);
    const zero=r.start===r.end&&r.start>=a&&r.start<b;
    const openZero=r.end===null&&r.start>=a&&r.start<b&&r.start===now;
    if(!p&&!zero&&!openZero)continue;
    const rs=p?.start??r.start,re=p?.end??r.start,ms=p?.duration??0;
    first=first===null?rs:Math.min(first,rs);last=last===null?re:Math.max(last,re);
    if(r.type==='pause')pause+=ms;else work+=ms;
    if(r.end===null&&now>=a&&now<b)hasActive=true;
   }
   if(first===null)continue;
   const notes=[];
   if(shift.first<a)notes.push('前日から');
   if(shift.last>b)notes.push('翌日へ');
   if(hasActive){notes.push(shift.active?.type==='pause'?'一時停止中':'勤務中');hasOpen=true;}
   dayRows.push({date,start:first,end:last,work,pause,open:hasActive,notes:notes.join(' / ')||'-',empty:false});
  }
  if(!dayRows.length)rows.push({date,empty:true});
  else{
   if(dayRows.length>1)dayRows.forEach((r,i)=>{r.notes=(r.notes==='-'?'':r.notes+' / ')+(i+1)+'回目';});
   rows.push(...dayRows);
   const dayWork=dayRows.reduce((sum,r)=>sum+r.work,0);
   net+=dayWork;paused+=dayRows.reduce((sum,r)=>sum+r.pause,0);if(dayWork>0)workDays++;
  }
 }
 return {month,now,rows,net,paused,workDays,hasOpen};
}
function drawPage(ctx,report,pageIndex){
 const totalPages=Math.max(1,Math.ceil(report.rows.length/ROWS)),slice=report.rows.slice(pageIndex*ROWS,(pageIndex+1)*ROWS);
 ctx.fillStyle='#fff';ctx.fillRect(0,0,WIDTH,HEIGHT);
 function txt(value,x,y,size=24,weight=400,color=INK,align='left'){
  ctx.font=weight+' '+size+'px '+FONT;ctx.fillStyle=color;ctx.textAlign=align;ctx.textBaseline='middle';ctx.fillText(String(value),x,y);
 }
 function rule(x1,y1,x2,y2,color=LINE,width=1){ctx.strokeStyle=color;ctx.lineWidth=width;ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.stroke();}
 const [year,month]=report.month.split('-').map(Number);
 txt('R&C 出勤・退勤記録',MARGIN,87,46,700);
 txt(year+'年'+month+'月',MARGIN,150,31,700,BLUE);
 txt('作成日時 '+M.dateTime(report.now).replace('T',' ').slice(0,16)+' (JST)',WIDTH-MARGIN,150,22,400,MUTED,'right');
 rule(MARGIN,190,WIDTH-MARGIN,190,BLUE,2);
 const metrics=[['勤務日数',report.workDays+'日'],['月間勤務時間',duration(report.net)],['月間一時停止時間',duration(report.paused)]];
 const inner=WIDTH-2*MARGIN,col=inner/3;
 ctx.fillStyle=LIGHT;ctx.fillRect(MARGIN,217,inner,110);
 metrics.forEach(([label,value],i)=>{
  const x=MARGIN+i*col;if(i)rule(x,231,x,312,LINE,1);
  txt(label,x+24,244,22,600,MUTED);txt(value,x+24,291,34,700,BLUE);
 });
 txt('記録時刻：日本時間  /  時間表記：時:分:秒',MARGIN,350,21,500,MUTED);
 const widths=[144,180,180,190,190,236],headings=['日付','出勤','退勤','一時停止','勤務時間','状態・備考'];
 const x=[MARGIN];for(const w of widths)x.push(x.at(-1)+w);
 const tableY=378,headH=48,rowH=37;
 ctx.fillStyle=BLUE;ctx.fillRect(MARGIN,tableY,inner,headH);
 headings.forEach((label,i)=>txt(label,(x[i]+x[i+1])/2,tableY+headH/2,23,700,'#fff','center'));
 slice.forEach((r,i)=>{
  const y=tableY+headH+i*rowH,cy=y+rowH/2,week=new Date(M.dayStart(r.date)+9*3600000).getUTCDay();
  if(i%2===1){ctx.fillStyle='#f7f9fa';ctx.fillRect(MARGIN,y,inner,rowH);}
  const date=dateLabel(r.date);
  const midnight=M.dayStart(r.date)+M.DAY;
  const values=r.empty?[date,'-','-','-','-','-']:[date,timeAt(r.start),r.open?'未退勤':r.end===midnight?'24:00:00':timeAt(r.end),duration(r.pause),duration(r.work),r.notes];
  values.forEach((v,j)=>{
   const color=r.empty?MUTED:j===4?INK:j===5?MUTED:j===0&&week===0?'#9e4545':j===0&&week===6?'#3e70a0':INK;
   // Notes with several flags must fit without clipping.
   let size=j===5?20:23,weight=j===4&&!r.empty?700:400;
   ctx.font=weight+' '+size+'px '+FONT;while(ctx.measureText(String(v)).width>widths[j]-14&&size>15){size--;ctx.font=weight+' '+size+'px '+FONT;}
   txt(v,(x[j]+x[j+1])/2,cy,size,weight,color,'center');
  });
  rule(MARGIN,y+rowH,WIDTH-MARGIN,y+rowH,LINE,1);
 });
 const bottom=tableY+headH+slice.length*rowH;
 for(const xx of x)rule(xx,tableY+headH,xx,bottom,LINE,1);
 const footY=1632;
 txt('※ 一時停止時間は勤務時間に含みません。複数回の出勤は別行で表示します。',MARGIN,footY,21,400,MUTED);
 txt(report.hasOpen?'※ 未退勤の記録は作成日時までの時間を集計しています。':'※ 日付をまたぐ勤務は各日に分けて表示します。',MARGIN,footY+34,21,400,MUTED);
 txt((pageIndex+1)+' / '+totalPages,WIDTH-MARGIN,1700,22,500,MUTED,'right');
}
function imagePdf(images){
 const parts=[],offsets=[0];let length=0;
 function append(part){parts.push(part);length+=typeof part==='string'?part.length:part.size;}
 function object(id,body,image){offsets[id]=length;append(id+' 0 obj\n'+body);if(image){append('\nstream\n');append(image);append('\nendstream');}append('\nendobj\n');}
 append('%PDF-1.4\n');
 object(1,'<< /Type /Catalog /Pages 2 0 R >>');
 const pages=images.map((_,i)=>3+i*3);
 object(2,'<< /Type /Pages /Count '+pages.length+' /Kids ['+pages.map(id=>id+' 0 R').join(' ')+'] >>');
 images.forEach((image,i)=>{
  const page=pages[i],stream='q '+PDF_WIDTH+' 0 0 '+PDF_HEIGHT+' 0 0 cm /Img Do Q\n';
  object(page,'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 '+PDF_WIDTH+' '+PDF_HEIGHT+'] /Resources << /XObject << /Img '+(page+2)+' 0 R >> >> /Contents '+(page+1)+' 0 R >>');
  object(page+1,'<< /Length '+stream.length+' >>\nstream\n'+stream+'endstream');
  object(page+2,'<< /Type /XObject /Subtype /Image /Width '+image.width+' /Height '+image.height+' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '+image.blob.size+' >>',image.blob);
 });
 const xref=length;
 append('xref\n0 '+offsets.length+'\n0000000000 65535 f \n');
 for(const offset of offsets.slice(1))append(String(offset).padStart(10,'0')+' 00000 n \n');
 append('trailer\n<< /Root 1 0 R /Size '+offsets.length+' >>\nstartxref\n'+xref+'\n%%EOF\n');
 return new Blob(parts,{type:'application/pdf'});
}
async function createPdf(s,month,now=Date.now()){
 const report=reportData(s,month,now),canvas=document.createElement('canvas');
 canvas.width=Math.round(WIDTH*SCALE);canvas.height=Math.round(HEIGHT*SCALE);
 const ctx=canvas.getContext('2d',{alpha:false});if(!ctx)throw Error('PDFを作成できませんでした。');
 ctx.scale(SCALE,SCALE);
 const images=[],pageCount=Math.max(1,Math.ceil(report.rows.length/ROWS));
 try{
  for(let i=0;i<pageCount;i++){
   drawPage(ctx,report,i);
   const blob=await new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(Error('PDFを作成できませんでした。')),'image/jpeg',.94));
   images.push({blob,width:canvas.width,height:canvas.height});
  }
  return imagePdf(images);
 }finally{canvas.width=0;canvas.height=0;}
}
return {reportData,drawPage,imagePdf,createPdf,WIDTH,HEIGHT,SCALE,ROWS};
});
