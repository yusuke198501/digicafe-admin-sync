import test from 'node:test';
import assert from 'node:assert/strict';
import {isReceiveRecoveryTime,parseReceiveHours,parseReplyHours,receiveRecoveryTasks,
 repairReceiveHours,withReceiveQuotaRetry} from './receive-hours.mjs';

const table=(title,rows)=>'<h3>'+title+'</h3><table>'+rows.map(row=>'<tr>'+row.map(cell=>'<td>'+cell+'</td>').join('')+'</tr>').join('')+'</table>';
const hours=Array.from({length:24},(_,h)=>h+'時');
const html=[
 table('UF_MKT系データ(ログインアカウント別/時間毎)',[['','全体'],['やり取り送信','やり取り受信'],...hours.map((hour,i)=>[hour,i===3?10:0,i===3?8:0]),['合計',10,8]]),
 table('UF_MKT系データ(フォルダ別/時間毎)',[['','E受信','C受信','B受信','A受信','Bやり取り','Eやり取り','Aやり取り','Cやり取り'],...hours.map((hour,i)=>[hour,0,0,0,i===3?8:0,...(i===3?[1,2,3,4]:[0,0,0,0])])]),
 table('UF_MKT系データ(フォルダ別/日毎)',[['','A受信','B受信','C受信','E受信'],['2026/12/08',8,0,0,0]]),
].join('');

test('uses source hour rows, validates the full-day totals and retains zeros',()=>{
 const points=parseReceiveHours(html,'2026-12-08',24);
 assert.deepEqual(points[3],[8,8,0,0,0]);
 assert.deepEqual(points[23],[0,0,0,0,0]);
 assert.equal(parseReceiveHours(html,'2026-12-08',3)[3],null);
 assert.throws(()=>parseReceiveHours(html.replace('合計</td><td>10</td><td>8','合計</td><td>10</td><td>9'),'2026-12-08',24),/一致/);
});

test('reads reply counts in BOX order and excludes unfinished hours',()=>{
 const replies=parseReplyHours(html,4);
 assert.deepEqual(replies[3],[10,3,1,4,2]);
 assert.deepEqual(replies[2],[0,0,0,0,0]);
 assert.equal(replies[4],null);
 assert.throws(()=>parseReplyHours(html.replace('合計</td><td>10','合計</td><td>11'),24),/一致/);
});

test('selects only gaps in completed hours and treats stored zeros as records',()=>{
 const complete=JSON.stringify(Array.from({length:24},()=>[0,0,0,0,0]));
 const partial=JSON.stringify([[0,0,0,0,0],[0,0,null,0,0]]);
 const index=[['2026-12-13','',complete,complete],['2026-12-14','',complete,complete],['2026-12-15','',partial,complete]];
 assert.deepEqual(receiveRecoveryTasks(index,'2026-12-15 01:15:00'),[]);
 assert.deepEqual(receiveRecoveryTasks(index,'2026-12-15 02:15:00'),[
  {day:'2026-12-15',throughHour:2,observedAt:'2026-12-15 02:15:00'},
 ]);
 assert.deepEqual(receiveRecoveryTasks(index.slice(0,1),'2026-12-15 00:15:00'),[
  {day:'2026-12-14',throughHour:24,observedAt:'2026-12-14 23:59:59'},
 ]);
 assert.equal(isReceiveRecoveryTime('2026-12-15 09:15:02'),true);
 assert.equal(isReceiveRecoveryTime('2026-12-15 09:48:02'),true);
 assert.equal(isReceiveRecoveryTime('2026-12-15 09:30:02'),false);
});

test('waits after a Sheets quota error, then repairs gaps without changing measured values',async()=>{
 const complete=JSON.stringify(Array.from({length:24},()=>[0,0,0,0,0]));
 const input=[
  ['対象日','取得日時','時間別受信集計','時間別やり取り返信集計'],
  ['2026-12-13','2026-12-13 23:59:59',complete,complete],
  ['2026-12-14','2026-12-14 23:59:59',complete,complete],
  ['2026-12-15','2026-12-15 03:00:00',JSON.stringify([[7,1,2,3,4],[0,0,0,0,0],[0,0,0,0,0]]),''],
 ];
 let reads=0;
 const waits=[],calls=[],writes=[];
 const sheets={spreadsheets:{values:{
  get:async()=>{if(++reads===1)throw {response:{status:429,headers:{'retry-after':'70'}}};return {data:{values:input}};},
  update:async request=>writes.push(request),
 }}};
 const retry=operation=>withReceiveQuotaRetry(operation,{wait:async ms=>waits.push(ms),log:()=>{}});
 const output=await repairReceiveHours({
  sheets,spreadsheetId:'test',metadata:[{properties:{title:'_時間帯別受信',gridProperties:{columnCount:4}}}],
  timestamp:'2026-12-15 04:15:03',retry,
  fetchReport:async day=>{calls.push(day);return html;},
 });
 assert.deepEqual(waits,[70000]);
 assert.equal(reads,2);
 assert.deepEqual(calls,['2026-12-15']);
 assert.deepEqual(output,{checked:['2026-12-15'],remaining:[]});
 assert.equal(writes.length,1);
 assert.equal(writes[0].range,"'_時間帯別受信'!A4:D4");
 const [,stamp,receive,reply]=writes[0].requestBody.values[0];
 assert.equal(stamp,'2026-12-15 04:15:03');
 assert.deepEqual(JSON.parse(receive)[0],[7,1,2,3,4]);
 assert.deepEqual(JSON.parse(receive)[3],[8,8,0,0,0]);
 assert.equal(JSON.parse(receive)[4],null);
 assert.deepEqual(JSON.parse(reply)[3],[10,3,1,4,2]);
});

test('does not retry non-quota failures or wait past the job deadline',async()=>{
 for(const [code,deadline] of [[403,Infinity],[429,65000]]){
  const failure=Object.assign(new Error('test'),{code});
  let attempts=0;
  await assert.rejects(withReceiveQuotaRetry(()=>{attempts++;throw failure;},{
   deadline,now:()=>0,wait:()=>assert.fail('must not wait'),log:()=>{},
  }),error=>error===failure);
  assert.equal(attempts,1);
 }
});
