(function(){
'use strict';
const M=window.Timecard,$=id=>document.getElementById(id),show=(el,yes)=>el.hidden=!yes;
let state=M.empty(),view='today',editId=null,toastTimeout,installPrompt,currentDay=M.dayKey(Date.now()),storageHealthy=true;
const today=()=>M.dayKey(Date.now());
const punchTime=()=>Math.floor(Date.now()/1000)*1000;
$('historyDate').value=today();$('reportMonth').value=M.monthKey(Date.now());
function notify(message){$('toast').textContent=message;show($('toast'),true);clearTimeout(toastTimeout);toastTimeout=setTimeout(()=>show($('toast'),false),2500);}
function fatal(message){storageHealthy=false;$('fatal').textContent=message;show($('fatal'),true);$('connection').textContent='保存できません';}
function readStorage(){const raw=localStorage.getItem(M.KEY);return raw===null?M.empty():M.validate(JSON.parse(raw));}
try{state=readStorage();localStorage.setItem(M.KEY,JSON.stringify(state));}catch(e){fatal('保存データを読み込めません。ブラウザの保存設定を確認してください。元のデータは上書きしていません。');}
function commit(change){
 if(!storageHealthy)throw Error('端末内の保存が利用できません。');
 const latest=readStorage(),next=change(latest);
 const validated=M.validate(next);localStorage.setItem(M.KEY,JSON.stringify(validated));state=validated;render();return state;
}
function safe(fn){try{fn();}catch(e){notify(e.message||'保存できませんでした。');}}
window.addEventListener('storage',e=>{if(e.key===M.KEY){try{state=readStorage();render();}catch(err){fatal('別の画面で変更されたデータを読み込めません。');}}});
document.addEventListener('visibilitychange',()=>{if(!document.hidden){try{if(storageHealthy)state=readStorage();render();}catch(e){fatal('保存データを読み込めません。');}}});
function el(tag,cls,txt){const n=document.createElement(tag);if(cls)n.className=cls;if(txt!==undefined)n.textContent=txt;return n;}
function labelDate(d,weekday=true){const date=new Date(M.dayStart(d)+9*3600000);return (date.getUTCMonth()+1)+'月'+date.getUTCDate()+'日'+(weekday?'（'+'日月火水木金土'[date.getUTCDay()]+'）':'');}
function field(label,value){const n=el('div');n.append(el('span','',label),el('strong','',value));return n;}
function categoryDisplay(list,progress,t){
 list.replaceChildren();progress?.replaceChildren();
 for(const k of M.ORDER){const v=t.parts[k],type=M.TYPES[k],row=el('div','category'),dot=el('span','dot');dot.style.background=type.color;row.append(dot,el('span','',type.label),el('b','',M.duration(v)));list.append(row);
 if(progress&&v>0){const seg=el('span');seg.style.background=type.color;seg.style.flexGrow=String(v);seg.title=type.label+' '+M.duration(v);progress.append(seg);}}
}
function rateText(sales,ms){const rate=M.rate(sales,ms);return rate===null?'—':M.money(rate)+'/h';}
function renderToday(now=Date.now()){
 const day=M.dayKey(now),a=M.active(state),t=M.daily(state,day,now);
 const paused=a?.type==='pause',rcActive=M.isRC(a),kobaActive=!!a&&!rcActive,hadAttendance=t.gross>0||t.rc>0||t.paused>0||t.rcPaused>0;
 $('todayDate').textContent=labelDate(day);$('status').textContent=paused?(rcActive?'R&C 停止中':'一時停止中'):rcActive?'R&C 勤務中':a?'勤務中':'退勤中';$('status').classList.toggle('on',!!a&&!paused);$('status').classList.toggle('paused',!!paused);$('timerDot').classList.toggle('on',!!a&&!paused);$('timerDot').classList.toggle('paused',!!paused);
 $('timerLabel').textContent=a?M.TYPES[a.type].active:(hadAttendance?'退勤済み':'勤務開始前');
 $('timer').textContent=a?M.stopwatch(M.elapsed(state,now)):'00:00:00';
 const context=a?([a.job,a.vehicle].filter(Boolean).join(' / ')||'開始 '+M.clock(a.start)):'';
 $('timerContext').textContent=a?(paused?M.TYPES[a.resumeType].label+'を一時停止中'+(a.job?' / '+a.job:''):context):(hadAttendance?'お疲れさまでした':'出勤を記録しましょう');
 show($('pauseToggle'),!!a);$('pauseToggle').textContent=paused?'計測を再開':'一時停止';$('pauseToggle').classList.toggle('resume',!!paused);
 show($('clockInGroup'),!a);show($('activeControls'),kobaActive);show($('rcClockOut'),rcActive);
 $('clockInLabel').textContent=t.first!==null?'再出勤':'出勤';$('rcClockInLabel').textContent=t.rcFirst!==null?'再出勤':'出勤';
 $('modeHint').textContent=rcActive?'R&C勤務中は利用できません':paused?'再開してから切り替えできます':a?'タップして切り替え':'出勤後に選択できます';
 document.querySelectorAll('[data-mode]').forEach(b=>{b.disabled=!kobaActive||paused;const selected=a?.type===b.dataset.mode;b.classList.toggle('selected',selected);b.setAttribute('aria-pressed',String(!!selected));});
 $('nextJob').disabled=!a||!['work','travel'].includes(a.type);$('activeDetails').disabled=!!paused;
 $('todayNet').textContent=M.duration(t.net);$('todayGross').textContent=M.duration(t.gross);categoryDisplay($('todayCategories'),$('todayProgress'),t);
 $('pausedToday').textContent=t.paused>0?'一時停止（集計外） '+M.duration(t.paused):'';
 $('todayIn').textContent=t.first!==null?M.clock(t.first):(kobaActive?M.clock(a.start):'—');
 $('todayOut').textContent=kobaActive?'—':t.last===null?'—':M.clock(t.last);
 $('rcToday').textContent=M.duration(t.rc);$('rcPausedToday').textContent=M.duration(t.rcPaused);
 $('rcTodayIn').textContent=t.rcFirst!==null?M.clock(t.rcFirst):rcActive?M.clock(a.start):'—';$('rcTodayOut').textContent=rcActive?'—':t.rcLast===null?'—':M.clock(t.rcLast);
 $('todaySales').textContent=M.money(t.sales);$('todayRate').textContent=rateText(t.sales,t.net);
}
function renderHistory(now=Date.now()){
 const d=$('historyDate').value;if(!M.validDay(d))return;
 const t=M.daily(state,d,now),[a,b]=M.rangeDay(d),list=$('historyList'),sum=$('historySummary');
 sum.replaceChildren();const top=el('div','summary-top');top.append(field('コバテックラボ 実働時間',M.duration(t.net)),field('勤務時間（休憩含む）',M.duration(t.gross)));top.lastChild.classList.add('right');sum.append(top);
 const cats=el('div','category-list');sum.append(cats);categoryDisplay(cats,null,t);if(t.paused>0)sum.append(el('div','excluded-time','一時停止（集計外） '+M.duration(t.paused)));
 const rcLine=el('div','excluded-time','R&C 勤務時間 '+M.duration(t.rc)+(t.rcPaused?'（停止 '+M.duration(t.rcPaused)+'）':''));sum.append(rcLine);
 const salesLine=el('div','sales-line');salesLine.append(el('div','','売上 '+M.money(t.sales)+'　｜　時給 '+rateText(t.sales,t.net)));
 const edit=el('button','link-btn','売上を編集');edit.addEventListener('click',()=>openSales(d));salesLine.append(edit);sum.append(salesLine);
 list.replaceChildren();let count=0;
 for(const r of state.records){const p=M.overlap(r,a,b,now);const zero=r.end===r.start&&r.start>=a&&r.start<b;if(!p&&!zero&&!(r.end===null&&r.start>=a&&r.start<b))continue;
 const start=p?.start??r.start,end=p?.end??r.start,button=el('button','record'),dot=el('span','dot');dot.style.background=M.TYPES[r.type].color;
 const details=el('div');details.append(el('strong','',(r.type==='pause'&&M.isRC(r)?'R&C 一時停止':M.TYPES[r.type].label)+(r.job?' · '+r.job:'')),el('small','',(start===a&&r.start<a?'前日から ':M.clock(start))+' 〜 '+(r.end===null&&now<b?(r.type==='pause'?'一時停止中':'計測中'):end===b?'24:00':M.clock(end))+(r.vehicle?' ・ '+r.vehicle:'')));if(r.note)details.append(el('small','',r.note));
 button.append(dot,details,el('span','time',M.duration(Math.max(0,end-start))));button.addEventListener('click',()=>openRecord(r.id));list.append(button);count++;}
 $('historyCount').textContent=count+'件';if(!count)list.append(el('div','empty','この日の記録はありません。'));
}
function renderReport(now=Date.now()){
 const month=$('reportMonth').value;if(!/^\d{4}-\d{2}$/.test(month))return;
 const t=M.monthly(state,month,now);
 $('monthNet').textContent=M.duration(t.net);$('rcMonth').textContent=M.duration(t.rc);$('rcMonthDays').textContent=t.rcDays+'日';$('monthDays').textContent=t.workDays+'日勤務';categoryDisplay($('monthCategories'),$('monthProgress'),t);
 $('monthSales').textContent=M.money(t.revenue);$('monthRate').textContent=rateText(t.revenue,t.revenueNet);
 $('monthSalesCoverage').textContent=t.revenueDays?'売上入力 '+t.revenueDays+'日分。時給は売上入力日の実働時間で計算。':'日ごとの売上を記録すると、実質時給を集計できます。';
 const list=$('monthList');list.replaceChildren();
 for(const d of [...t.days].reverse()){const row=el('button','record'),details=el('div');details.append(el('strong','',labelDate(d.date)),el('small','','移動 '+M.duration(d.parts.travel)+' ・ 作業 '+M.duration(d.parts.work)+(d.rc>0?' ・ R&C '+M.duration(d.rc):'')+(d.sales!==null?' ・ 売上 '+M.money(d.sales):'')));row.append(details,el('span','time',(d.rc>0&&d.gross===0?'R&C '+M.duration(d.rc):M.duration(d.net))));row.addEventListener('click',()=>{$('historyDate').value=d.date;setView('history');});list.append(row);}
 if(!t.days.length)list.append(el('div','empty','この月の記録はありません。'));
 const jobs=$('jobList');jobs.replaceChildren();
 for(const j of t.jobs){const row=el('div','record'),details=el('div');details.append(el('strong','',j.job||'案件名未入力'),el('small','',(j.vehicle?j.vehicle+' ・ ':'')+'作業 '+M.duration(j.work)+' ・ 移動 '+M.duration(j.travel)));row.append(details,el('span','time',M.duration(j.work+j.travel)));jobs.append(row);}
 if(!t.jobs.length)jobs.append(el('div','empty','作業・移動の記録がありません。'));
}
function renderCurrentTime(now=Date.now()){const clock=$('currentTime');if(!clock)return;const date=M.dateTime(now);clock.textContent=date.slice(11,19);clock.setAttribute('datetime',date+'+09:00');}
function render(){const now=Date.now();renderCurrentTime(now);renderToday(now);if(view==='history')renderHistory(now);if(view==='report')renderReport(now);}
function setView(next){view=next;for(const name of ['today','history','report','settings'])show($(name+'View'),name===view);document.querySelectorAll('[data-view]').forEach(b=>{if(b.dataset.view===view)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});render();window.scrollTo(0,0);}
document.querySelectorAll('[data-view]').forEach(b=>b.addEventListener('click',()=>setView(b.dataset.view)));
$('clockIn').addEventListener('click',()=>safe(()=>{commit(s=>{if(M.active(s))throw Error('すでに出勤しています。');return M.switchMode(s,'other',punchTime());});notify('出勤を記録しました');}));
$('rcClockIn').addEventListener('click',()=>safe(()=>{commit(s=>{if(M.active(s))throw Error('先に現在の勤務を退勤してください。');return M.switchMode(s,'rc',punchTime());});notify('R&Cの出勤を記録しました');}));
$('rcClockOut').addEventListener('click',()=>safe(()=>{if(!confirm('R&Cの勤務を終了して退勤しますか？'))return;commit(s=>{if(!M.isRC(M.active(s)))throw Error('R&Cの勤務中ではありません。');return M.clockOut(s,punchTime());});notify('R&Cの退勤を記録しました');}));
$('pauseToggle').addEventListener('click',()=>safe(()=>{const a=M.active(state);if(!a)return;const wasPaused=a.type==='pause';commit(s=>wasPaused?M.resume(s,punchTime()):M.pause(s,punchTime()));notify(wasPaused?'計測を再開しました':'一時停止しました');}));
$('clockOut').addEventListener('click',()=>safe(()=>{if(!confirm('現在の計測を終了して退勤しますか？'))return;commit(s=>{if(M.isRC(M.active(s)))throw Error('R&Cの退勤ボタンをご使用ください。');return M.clockOut(s,punchTime());});notify('退勤を記録しました');}));
document.querySelectorAll('[data-mode]').forEach(b=>b.addEventListener('click',()=>safe(()=>{const type=b.dataset.mode;if(M.active(state)?.type===type)return;commit(s=>{if(!M.active(s))throw Error('先に出勤してください。');if(M.isRC(M.active(s)))throw Error('R&Cの勤務中は業務を切り替えられません。');return M.switchMode(s,type,punchTime());});notify(M.TYPES[type].active+'に切り替えました');})));
$('activeDetails').addEventListener('click',()=>{const a=M.active(state);if(a)openRecord(a.id);});
$('nextJob').addEventListener('click',()=>safe(()=>{let next=commit(s=>{const a=M.active(s);if(!a||!['work','travel'].includes(a.type))throw Error('作業・移動を計測中に使用できます。');return M.switchMode(s,a.type,punchTime(),{newJob:true});});notify('新しい案件の計測を開始しました');openRecord(M.active(next).id);}));
$('todayHistory').addEventListener('click',()=>{$('historyDate').value=today();setView('history');});
$('historyDate').addEventListener('change',()=>renderHistory());$('reportMonth').addEventListener('change',()=>renderReport());
for(const [id,dir] of [['prevDate',-1],['nextDate',1]])$(id).addEventListener('click',()=>{$('historyDate').value=M.shiftDay($('historyDate').value||today(),dir);renderHistory();});
for(const [id,dir] of [['prevMonth',-1],['nextMonth',1]])$(id).addEventListener('click',()=>{$('reportMonth').value=M.shiftMonth($('reportMonth').value||M.monthKey(Date.now()),dir);renderReport();});
function openRecord(id=null){
 editId=id;const r=id?state.records.find(x=>x.id===id):null;if(id&&!r){notify('記録が見つかりません');return;}
 const day=$('historyDate').value||today(),now=Date.now(),end=Math.min(M.dayStart(day)+M.DAY,now),start=Math.max(M.dayStart(day),end-3600000);
 $('recordTitle').textContent=r?'記録を編集':'記録を追加';$('editType').value=r?.type||'work';$('editType').disabled=r?.type==='pause'&&r?.end===null;$('editStart').value=M.dateTime(r?.start??start);$('editEnd').value=r?(r.end===null?'':M.dateTime(r.end)):M.dateTime(end);$('editEnd').required=!r||r.end!==null;show($('editEndLabel'),!r||r.end!==null);$('editJob').value=r?.job||'';$('editVehicle').value=r?.vehicle||'';$('editNote').value=r?.note||'';$('recordError').textContent='';show($('deleteRecord'),!!r);$('recordDialog').showModal();
}
$('addRecord').addEventListener('click',()=>openRecord());
$('recordForm').addEventListener('submit',e=>{e.preventDefault();try{
 const old=editId?state.records.find(r=>r.id===editId):null;
 const parsedStart=M.parseDateTime($('editStart').value),parsedEnd=$('editEndLabel').hidden?null:M.parseDateTime($('editEnd').value);
 const start=old&&parsedStart===Math.floor(old.start/1000)*1000?old.start:parsedStart,end=old?.end!=null&&parsedEnd===Math.floor(old.end/1000)*1000?old.end:parsedEnd;
 const record={...(old??{}),id:editId||M.id(),type:$('editType').value,start,end,job:$('editJob').value.trim(),vehicle:$('editVehicle').value.trim(),note:$('editNote').value.trim()};
 if(old&&record.type!==old.type){delete record.groupId;delete record.resumeType;}
 commit(s=>{if(editId){const prev=s.records.find(r=>r.id===editId);if(!prev||((prev.end===null)!==(record.end===null)))throw Error('記録が変更されています。画面を閉じて開き直してください。');}return M.upsert(s,record);});$('recordDialog').close();notify('記録を保存しました');
 }catch(e){$('recordError').textContent=e.message;}});
$('deleteRecord').addEventListener('click',()=>{if(!editId||!confirm('この記録を削除しますか？'))return;try{commit(s=>({...s,records:s.records.filter(r=>r.id!==editId)}));$('recordDialog').close();notify('記録を削除しました');}catch(e){$('recordError').textContent=e.message;}});
function openSales(date){$('salesDate').value=date;$('salesAmount').value=Object.hasOwn(state.sales,date)?String(state.sales[date]):'';$('salesError').textContent='';$('salesDialog').showModal();}
$('todaySalesEdit').addEventListener('click',()=>openSales(today()));$('salesDate').addEventListener('change',()=>{$('salesAmount').value=Object.hasOwn(state.sales,$('salesDate').value)?String(state.sales[$('salesDate').value]):'';});
$('salesForm').addEventListener('submit',e=>{e.preventDefault();try{const d=$('salesDate').value,v=$('salesAmount').value;if(!M.validDay(d))throw Error('日付を入力してください。');commit(s=>M.setSales(s,d,v===''?null:Number(v)));$('salesDialog').close();notify('売上を保存しました');}catch(e){$('salesError').textContent=e.message;}});
document.querySelectorAll('[data-close]').forEach(b=>b.addEventListener('click',()=>$(b.dataset.close).close()));
function download(name,data,type){const blob=new Blob([data],{type}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);}
$('jsonExport').addEventListener('click',()=>safe(()=>{state=readStorage();download('timecard_'+today()+'.json',JSON.stringify(state,null,2),'application/json');notify('バックアップを出力しました');}));
$('csvExport').addEventListener('click',()=>safe(()=>{state=readStorage();const m=$('reportMonth').value;if(!/^\d{4}-\d{2}$/.test(m))throw Error('集計月を選択してください。');download('timecard_'+m+'.csv',M.csv(state,m),'text/csv;charset=utf-8');notify('CSVを出力しました');}));
$('rcPdfExport').addEventListener('click',async()=>{
 const button=$('rcPdfExport');if(button.disabled)return;
 const month=$('reportMonth').value;
 try{
  if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))throw Error('集計月を選択してください。');
  button.disabled=true;button.textContent='PDFを作成中…';
  const snapshot=readStorage(),now=Date.now();
  if(!window.RcPdf)throw Error('アプリを開き直してから再度お試しください。');
  const pdf=await window.RcPdf.createPdf(snapshot,month,now);
  download('RC_出勤退勤記録_'+month+'.pdf',pdf,'application/pdf');
  notify('R&C勤務表のPDFを出力しました');
 }catch(e){notify(e.message||'PDFを作成できませんでした。');}
 finally{button.disabled=false;button.textContent='R&C勤務表をPDF出力';}
});
$('jsonImport').addEventListener('click',()=>$('importFile').click());
$('importFile').addEventListener('change',async e=>{const f=e.target.files?.[0];e.target.value='';if(!f)return;try{if(f.size>20*1024*1024)throw Error('ファイルが大きすぎます。');const imported=M.validate(JSON.parse(await f.text()));if(!confirm('現在の記録をすべて置き換えます。復元前に必要なバックアップを保存してください。\n\n復元する記録：'+imported.records.length+'件\n売上：'+Object.keys(imported.sales).length+'日分\n\n復元しますか？'))return;commit(()=>imported);notify('バックアップを復元しました');}catch(err){notify('復元できません：'+err.message);}});
window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();installPrompt=e;show($('install'),true);});$('install').addEventListener('click',async()=>{if(!installPrompt)return;await installPrompt.prompt();installPrompt=null;show($('install'),false);});
function connection(){if(storageHealthy)$('connection').textContent=navigator.onLine?'端末に保存':'オフライン';}
window.addEventListener('online',connection);window.addEventListener('offline',connection);connection();
if('serviceWorker'in navigator&&(location.protocol==='https:'||location.hostname==='localhost'||location.hostname==='127.0.0.1')){
 navigator.serviceWorker.register('./sw.js',{scope:'./'}).then(()=>navigator.serviceWorker.ready).then(()=>{$('offlineStatus').textContent='オフラインで使える準備ができました。';}).catch(()=>{$('offlineStatus').textContent='オフラインの準備ができませんでした。オンラインで再度開いてください。';});
}else $('offlineStatus').textContent='オフライン利用にはHTTPSでの公開が必要です。';
render();setInterval(()=>{renderCurrentTime();const d=today();if(d!==currentDay){if($('historyDate').value===currentDay)$('historyDate').value=d;currentDay=d;render();}else if(M.active(state)){if(view==='today')renderToday();else if(Date.now()%60000<1100){if(view==='history')renderHistory();else if(view==='report')renderReport();}}},1000);
})();
