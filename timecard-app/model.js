/* Pure functions for the single-user timecard. All date grouping is JST. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.Timecard=api;})(typeof globalThis==='object'?globalThis:this,function(){
'use strict';
const TYPES={travel:{label:'移動',color:'#4c80c7',active:'移動中'},work:{label:'作業',color:'#258d6f',active:'作業中'},break:{label:'休憩',color:'#e4a54c',active:'休憩中'},other:{label:'その他',color:'#8a78b6',active:'その他業務中'}};
const ORDER=['work','travel','other','break'],OFFSET=9*3600000,DAY=86400000,KEY='kobatech-timecard-v1';
const pad=n=>String(n).padStart(2,'0');
const local=ms=>new Date(ms+OFFSET);
const dayKey=ms=>local(ms).toISOString().slice(0,10);
const monthKey=ms=>dayKey(ms).slice(0,7);
const dateTime=ms=>local(ms).toISOString().slice(0,19);
const clock=ms=>dateTime(ms).slice(11,16);
function parseDateTime(s){if(typeof s!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?$/.test(s))return NaN;const n=Date.parse(s+'+09:00');return Number.isFinite(n)&&dateTime(n).slice(0,16)===s.slice(0,16)?n:NaN;}
function dayStart(day){return /^\d{4}-\d{2}-\d{2}$/.test(day)?parseDateTime(day+'T00:00'):NaN;}
function validDay(day){return typeof day==='string'&&Number.isFinite(dayStart(day))&&dayKey(dayStart(day))===day;}
function shiftDay(d,n){return dayKey(dayStart(d)+DAY*n);}
function shiftMonth(m,n){const [y,mo]=m.split('-').map(Number);return new Date(Date.UTC(y,mo-1+n,1)).toISOString().slice(0,7);}
function rangeDay(day){const a=dayStart(day);return [a,a+DAY];}
function rangeMonth(month){return [dayStart(month+'-01'),dayStart(shiftMonth(month,1)+'-01')];}
function empty(){return {version:1,records:[],sales:{}};}
function id(){return (typeof crypto!=='undefined'&&typeof crypto.randomUUID==='function')?crypto.randomUUID():Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);}
function cleanText(x,len){if(typeof x!=='string'||x.length>len)throw Error('案件名・車種・メモの形式が正しくありません。');return x;}
function validate(raw,now=Date.now()){
 if(!raw||raw.version!==1||!Array.isArray(raw.records)||!raw.sales||typeof raw.sales!=='object'||Array.isArray(raw.sales))throw Error('タイムカードのJSON形式ではありません。');
 const ids=new Set();let open=0,prevEnd=-Infinity;
 const records=raw.records.map(r=>{
  if(!r||typeof r.id!=='string'||!r.id||r.id.length>100||ids.has(r.id)||!Object.hasOwn(TYPES,r.type))throw Error('記録IDまたは業務区分が正しくありません。');
  ids.add(r.id);
  if(!Number.isSafeInteger(r.start)||r.start<0||r.start>now||r.end!==null&&(!Number.isSafeInteger(r.end)||r.end<r.start||r.end>now))throw Error('開始・終了時刻が正しくありません。未来の時刻は記録できません。');
  if(r.end===null&&++open>1)throw Error('計測中の記録が複数あります。');
  return {id:r.id,type:r.type,start:r.start,end:r.end,job:cleanText(r.job??'',100),vehicle:cleanText(r.vehicle??'',80),note:cleanText(r.note??'',1000)};
 }).sort((a,b)=>a.start-b.start||((a.end??Infinity)-(b.end??Infinity)));
 for(const r of records){if(r.start<prevEnd)throw Error('時間帯がほかの記録と重複しています。');prevEnd=r.end??Infinity;}
 const sales={};
 for(const [d,v] of Object.entries(raw.sales)){if(!validDay(d)||!Number.isSafeInteger(v)||v<0||v>999999999)throw Error('売上の形式が正しくありません。');sales[d]=v;}
 return {version:1,records,sales};
}
const active=s=>s.records.find(r=>r.end===null)||null;
function switchMode(s,type,now=Date.now(),opts={}){
 if(!Object.hasOwn(TYPES,type))throw Error('業務区分が正しくありません。');
 const prev=active(s);
 if(prev&&prev.type===type&&!opts.newJob)return s;
 const sameProject=!opts.newJob&&prev&&['work','travel'].includes(prev.type)&&['work','travel'].includes(type);
 const records=s.records.map(r=>r===prev?{...r,end:now}:r);
 if(prev&&prev.start===now)records.splice(records.findIndex(r=>r.id===prev.id),1);
 records.push({id:id(),type,start:now,end:null,job:sameProject?prev.job:'',vehicle:sameProject?prev.vehicle:'',note:''});
 return validate({...s,records},now);
}
function clockOut(s,now=Date.now()){const a=active(s);if(!a)return s;return validate({...s,records:s.records.map(r=>r.id===a.id?{...r,end:now}:r)},now);}
function upsert(s,r,now=Date.now()){return validate({...s,records:[...s.records.filter(x=>x.id!==r.id),r]},now);}
function setSales(s,day,amount,now=Date.now()){const sales={...s.sales};if(amount===null)delete sales[day];else sales[day]=amount;return validate({...s,sales},now);}
function overlap(r,a,b,now=Date.now()){const start=Math.max(r.start,a),end=Math.min(r.end??now,b);return end>start?{start,end,duration:end-start}:null;}
function totals(records,a,b,now=Date.now()){
 const parts={work:0,travel:0,other:0,break:0};let first=null,last=null,ongoing=false;
 for(const r of records){const o=overlap(r,a,b,now);if(!o)continue;parts[r.type]+=o.duration;first=first===null?o.start:Math.min(first,o.start);last=last===null?o.end:Math.max(last,o.end);ongoing||=r.end===null&&r.start<b&&now>=a;}
 const net=parts.work+parts.travel+parts.other;return {parts,net,gross:net+parts.break,first,last,ongoing};
}
function daily(s,d,now=Date.now()){const t=totals(s.records,...rangeDay(d),now);return {...t,sales:Object.hasOwn(s.sales,d)?s.sales[d]:null};}
function monthly(s,m,now=Date.now()){
 const [a,b]=rangeMonth(m),days=[];let revenue=null,revenueNet=0,revenueDays=0,workDays=0;
 for(let n=a;n<b;n+=DAY){const d=dayKey(n),t=daily(s,d,now);if(t.gross>0||t.sales!==null)days.push({date:d,...t});if(t.gross>0)workDays++;if(t.sales!==null){revenue=(revenue??0)+t.sales;revenueNet+=t.net;revenueDays++;}}
 const jobs=new Map();
 for(const r of s.records){if(!['work','travel'].includes(r.type))continue;const o=overlap(r,a,b,now);if(!o)continue;const key=JSON.stringify([r.job,r.vehicle]);const j=jobs.get(key)||{job:r.job,vehicle:r.vehicle,work:0,travel:0};j[r.type]+=o.duration;jobs.set(key,j);}
 return {...totals(s.records,a,b,now),days,revenue,revenueDays,revenueNet,workDays,jobs:[...jobs.values()].sort((a,b)=>(b.work+b.travel)-(a.work+a.travel))};
}
function duration(ms){const m=Math.max(0,Math.floor(ms/60000));return Math.floor(m/60)+'時間'+pad(m%60)+'分';}
function stopwatch(ms){const s=Math.max(0,Math.floor(ms/1000));return [Math.floor(s/3600),Math.floor(s/60)%60,s%60].map(pad).join(':');}
function rate(sales,ms){return sales!==null&&ms>0?Math.round(sales/(ms/3600000)):null;}
function money(n){return n===null?'未入力':new Intl.NumberFormat('ja-JP').format(n)+'円';}
function csvCell(v){let s=String(v??'');if(/^[\s\uFEFF]*[=+\-@]/.test(s)||/^[\r\n\t]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';}
function csv(s,m,now=Date.now()){
 const [a,b]=rangeMonth(m),rows=[['日付','業務区分','開始時刻（JST）','終了時刻（JST）','計測秒数','案件名','車種','メモ','状態','日別売上（円）']];
 for(let t=a;t<b;t+=DAY){const day=dayKey(t),sum=daily(s,day,now);for(const r of s.records){const o=overlap(r,t,t+DAY,now);if(o)rows.push([day,TYPES[r.type].label,dateTime(o.start).replace('T',' '),dateTime(o.end).replace('T',' '),Math.floor(o.duration/1000),r.job,r.vehicle,r.note,r.end===null?'計測中':'終了','']);}if(sum.sales!==null)rows.push([day,'売上','','','','','','','',sum.sales]);}
 return '\uFEFF'+rows.map(r=>r.map(csvCell).join(',')).join('\r\n');
}
return {TYPES,ORDER,KEY,DAY,id,empty,validate,active,switchMode,clockOut,upsert,setSales,dayKey,monthKey,dateTime,clock,dayStart,validDay,parseDateTime,shiftDay,shiftMonth,rangeDay,rangeMonth,overlap,totals,daily,monthly,duration,stopwatch,rate,money,csv};
});
