import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fetchClickSummary} from './cats-clicks.js';
import {cohortSalesUrl,parseCohortSales} from './sync-sheet8.js';
import {acquisitionRegistrationUrl,codeSnapshotCell,collectCodeBilling,enableAcquisitionCodeColumn,enableMonthAgeColumns,parseAcquisitionRegistrations} from './acquisition-code-snapshot.mjs';

const date='2026-12-07';
const ad={clientId:'8',clientName:'NORG',contentName:'デジカフェ',siteId:'2522',contentId:'8352',partnerId:'42'};
const response=logs=>async()=>({ok:true,json:async()=>({params:{totalNum:logs.length,logs}})});

test('validates loaded supplemental headers without reading the sheet again',async()=>{
 const sheets={};
 assert.equal(await enableAcquisitionCodeColumn(sheets,'id',112,['集客コード別30分実績']),true);
 assert.equal(await enableAcquisitionCodeColumn(sheets,'id',112,[]),false);
 assert.equal(await enableMonthAgeColumns(sheets,'id',112,['当月登録者数（年確集計）','当月登録者の年確数']),true);
 assert.equal(await enableMonthAgeColumns(sheets,'id',112,['当月登録者数（年確集計）']),false);
});

test('aggregates clicks using the exact catalogue identity without losing the overall count',async()=>{
 const logs=[ad,ad,{...ad,partnerId:'33'},{...ad,siteId:'999999'}];
 const result=await fetchClickSummary(date+' 00:30:00','fixture',{request:response(logs)});
 assert.equal(result.clicks,4);
 assert.equal(result.byCode.tec744,2);
 assert.equal(result.byCode.tec923,0);
 const missing=await fetchClickSummary(date+' 00:30:00','fixture',{request:response([{...ad,siteId:undefined}])});
 assert.deepEqual(missing,{clicks:1,byCode:null});
});

test('verifies separate register and payment dates and the echoed code before accepting a blank zero table',()=>{
 const url=new URL(cohortSalesUrl(date,'today','tec744'));
 assert.deepEqual(['start','end','reg_start','reg_end','frm'].map(key=>url.searchParams.get(key)),[date,date,date,date,'tec744']);
 const fields=['start','end','reg_start','reg_end','frm'].map(key=>`<input name="${key}" value="${url.searchParams.get(key)}">`).join('');
 const html=`<form>${fields}<input name="sex" value="0" checked><input name="reg_flg" value="1" checked></form>
 <table><tr><th>区切り</th><th>少額</th><th>合計</th></tr><tr><th>人</th><td></td><td></td></tr><tr><th>￥</th><td></td><td></td></tr></table>`;
 assert.deepEqual(parseCohortSales(html,date,'today','tec744'),[0,0]);
 assert.throws(()=>parseCohortSales(html,date,'today','tec923'),/集客コード/);
});

test('serializes confirmed zero separately from unavailable billing and clicks',()=>{
 const rows=JSON.parse(codeSnapshotCell({tec744:0},{tec923:[1,3600]}));
 assert.deepEqual(rows.find(([code])=>code==='tec744').slice(2),[0,null,null,null,null]);
 assert.deepEqual(rows.find(([code])=>code==='tec923').slice(2),[null,1,3600,null,null]);
});

test('uses the male registration-day report and collects none and yahoo independently',async()=>{
 const url=new URL(acquisitionRegistrationUrl(date));
 assert.deepEqual(['sex','registed_at_start','registed_at_end','term'].map(key=>url.searchParams.get(key)),['0',date,date,'d']);
 const labels='<div>アクセス(unique)</div><div>男性登録数</div><div>男性年認完了数</div>';
 const codeRow=(code,values)=>`<tr><td>広告コード： ${code}</td><td>${labels}</td><td>${values}</td></tr>`;
 const html=`<table><tr><th>広告コード</th><th>項目</th><th>${date}</th></tr>
  ${codeRow('none','<div>15</div><div>6</div><div>3</div>')}
  ${codeRow('yahoo','<div>5</div><div>－</div>')}
 </table>`;
 const registration=parseAcquisitionRegistrations(html,date);
 assert.deepEqual(registration,{none:[6,3],yahoo:[0,null]});
 const billing=await collectCodeBilling(async code=>{
  if(code==='none')return [2,5400];
  if(code==='yahoo')return [0,0];
  throw Error('unavailable');
 });
 const rows=JSON.parse(codeSnapshotCell({},billing,registration));
 assert.deepEqual(rows,[['none','',null,2,5400,6,3],['yahoo','',null,0,0,0,null]]);
});
