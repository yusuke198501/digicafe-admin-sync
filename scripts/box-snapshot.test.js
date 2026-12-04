import test from 'node:test';
import assert from 'node:assert/strict';
import {boxSnapshotValues,SNAPSHOT_BOXES} from './box-snapshot.js';
const now=new Date('2026-12-04T05:01:00Z');
const html='<body>最終更新：2026-12-04 14:00:30<table><tr><th rowspan="2">BOX</th><th rowspan="2">現在の未読数</th><th>1時間以内</th><th colspan="3">当日</th><th colspan="2">昨日</th></tr><tr><th>対応アカウント</th><th>やりとり送信</th><th>やりとり受信</th><th>同報受信</th><th>やりとり送信</th><th>やりとり受信</th></tr>'+SNAPSHOT_BOXES.map((b,i)=>`<tr><td>${b}</td><td>${i}</td><td>${b==="H"?"—":b==="I"?"テスト担当1, テスト担当2":"テスト担当 "+b}</td><td>${i*10}</td><td>${i*20}</td><td>9999</td><td>8888</td><td>7777</td></tr>`).join('')+'</table></body>';
test('preserves legacy 12 columns, appending H/I/J/M/Q send/receive/unread triplets',()=>{
 const values=boxSnapshotValues(html,{now});
 assert.deepEqual(values.slice(0,27),[0,1,2,3,0,0,10,20,20,40,30,60,40,80,4,50,100,5,60,120,6,70,140,7,80,160,8]);
 assert.equal(values.length,36);
 assert.deepEqual(values.slice(27),['テスト担当 A','テスト担当 B','テスト担当 C','テスト担当 E','なし','テスト担当1, テスト担当2','テスト担当 J','テスト担当 M','テスト担当 Q']);
});
test('one missing BOX leaves only its fields blank; zero and historical missing remain distinct',()=>{
 const values=boxSnapshotValues(html.replace('<td>H</td>','<td>X</td>'),{now});
 assert.equal(values[31],'');
 assert.ok(boxSnapshotValues(html.replace('1時間以内','3時間以内'),{now}).slice(27).every(v=>v===''));
 assert.deepEqual(values.slice(12,15),['','','']);assert.deepEqual(values.slice(15,18),[50,100,5]);assert.equal(values[0],0);
 assert.deepEqual(boxSnapshotValues(html.replace('14:00:30','13:00:30'),{now}),Array(36).fill(''));
});
