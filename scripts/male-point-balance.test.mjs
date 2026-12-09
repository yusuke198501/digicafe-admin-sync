import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseMalePointBalance} from './male-point-balance.mjs';

test('sums complete positive balances only for the verified login day',()=>{
 const date='2026-12-09';
 const fields={login_start:date,login_end:date,pt_start:'1',pt_end:'',regist_start:'',regist_end:'',message_sent_start:'',message_sent_end:''};
 const filters=Object.entries(fields).map(([name,value])=>`<input name="${name}" value="${value}">`).join('');
 const scopes=['sex','is_paying','is_confirmed_identity'].map(name=>`<input type="radio" name="${name}" value="0" checked>`).join('');
 const html=`<form><input name="sum">${filters}${scopes}</form>抽出件数 2件
 <table><tr><th>ユーザID</th><th>ログイン日時</th><th>保持Pt(MON)</th></tr>
 <tr><td>101</td><td>${date} 02:30:00</td><td>1,234 Pt</td></tr>
 <tr><td>102</td><td>${date} 03:30:00</td><td>30 Pt</td></tr></table>`;
 assert.deepEqual(parseMalePointBalance(html,date),[1264,2]);
 assert.throws(()=>parseMalePointBalance(html.replace('2件','10,000件'),date),/抽出件数/);
 assert.throws(()=>parseMalePointBalance(html.replace('2件','3件'),date),/件数または合計/);
 assert.throws(()=>parseMalePointBalance(html.replace('30 Pt','—'),date),/明細/);
});
