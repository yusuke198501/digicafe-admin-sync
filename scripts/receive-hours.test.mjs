import test from 'node:test';
import assert from 'node:assert/strict';
import {parseReceiveHours,parseReplyHours} from './receive-hours.mjs';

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
