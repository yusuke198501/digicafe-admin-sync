import test from 'node:test';
import assert from 'node:assert/strict';
import {parseAccountHourlySends,recordAccountHourlySends} from './account-hourly-sends.js';

const metric=['やり取り送信','やり取り受信','個別送信','個別受信','同報配信キャラ数','同報配信','同報受信'];
const cells=(values,tag)=>values.map(value=>'<'+tag+'>'+value+'</'+tag+'>').join('');
const html='<h3>UF_MKT系データ(ログインアカウント別/時間毎)</h3><div><table><tr><th rowspan="2"></th>'+['全体','テストA','テストB'].map(name=>'<th colspan="7">'+name+'</th>').join('')+'</tr><tr>'+cells([...metric,...metric,...metric],'th')+'</tr>'+Array.from({length:24},(_,i)=>'<tr>'+cells([i+'時',...Array(7).fill(999),i===9?'8':0,10,11,12,13,14,15,i===9?'3':i===10?'--':0,90,91,92,93,94,95],'td')+'</tr>').join('')+'</table></div>';
test('reads interaction sends per account once per hour, retaining verified zeros and future/unknown gaps',()=>{
 const [a,b]=parseAccountHourlySends(html,10);
 assert.equal(a.account,'テストA');
 assert.deepEqual(a.sends.slice(8,12),[0,8,0,null]);
 assert.deepEqual(b.sends.slice(8,12),[0,3,null,null]);
 assert.throws(()=>parseAccountHourlySends(html.replace('テストB','テストA'),10));
 assert.throws(()=>parseAccountHourlySends(html.replace('23時','22時'),10));
});
test('daily sheet keeps one row per day and cannot replace a later snapshot with a delayed one',async()=>{
 const updates=[];
 const sheets={spreadsheets:{values:{
  get:async()=>({data:{values:[['2026-12-04','2026-12-04 11:00:00']]}}),
  update:async request=>updates.push(request),
  append:async()=>assert.fail('known day should be updated'),
 }}};
 const accounts=parseAccountHourlySends(html,10);
 await recordAccountHourlySends(sheets,'mock','2026-12-04 10:30:00',accounts);
 assert.equal(updates.length,0);
 await recordAccountHourlySends(sheets,'mock','2026-12-04 11:30:00',accounts);
 assert.equal(updates[0].range,"'_アカウント時間別'!A2:C2");
 assert.deepEqual(JSON.parse(updates[0].requestBody.values[0][2]),accounts);
});
