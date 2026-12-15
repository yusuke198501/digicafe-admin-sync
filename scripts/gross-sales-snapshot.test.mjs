import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseGrossSales} from './gross-sales-report.js';
import {saveGrossSales} from './gross-sales-snapshot.mjs';

test('reads the gross amount before the paid-male amount and sponsor component',()=>{
 const html='<table><tr><th></th><th>グロス</th><th>有料男性</th><th>スポンサー決済</th></tr>'+
 '<tr><th>日時</th><th>売上</th><th>売上</th><th>売上</th></tr>'+
 '<tr><td>2026-12-14</td><td>1,270,820</td><td>1,256,670</td><td>14,150</td></tr></table>';
 assert.equal(parseGrossSales(html,{iso:'2026-12-14'}),1270820);
});

test('writes and verifies only the gross column on existing snapshot rows',async()=>{
 let written;
 const sheets={spreadsheets:{values:{
  get:async()=>({data:{values:[['グロス売上（スポンサー決済込み）']]}}),
  batchUpdate:async request=>{
   written=request.requestBody;
   return {data:{responses:[{updatedData:{values:[[1270820]]}}]}};
  },
 }}};
 await saveGrossSales(sheets,'test',103,[[7547,1270820]]);
 assert.deepEqual(written.data,[{range:"'シート8'!CY7547",values:[[1270820]]}]);
 assert.equal(written.includeValuesInResponse,true);
 assert.equal(written.responseValueRenderOption,'UNFORMATTED_VALUE');
});
