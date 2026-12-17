import assert from 'node:assert/strict';
import test from 'node:test';
import {broadcastHistory,broadcastReplyState,cohortRows} from './new-member-flow.mjs';
import {memberDetailsGrid} from './new-member-details.mjs';

const header=['受信月','送信ID','受信ID','受信日時','返信日時','開封フラグ','課金フラグ','本人確認フラグ'];
const status='2026-12 自動取り込み　SQL取得 3件／取込 3件・返信 1件（2026-12-16 12:30:25 JST）';
const details=[header,
 ['2026-12','81','19','2026-12-04 09:00:00','2026-12-05 09:00:00',1,0,1],
 ['2026-12','82','19','2026-12-04 09:04:00','NULL',1,0,1],
 ['2026-12','81','20','2026-12-03 12:00:00','NULL',1,0,0],
];

test('counts distinct recipients by acquisition code, using only history from registration onwards',()=>{
 const rows=cohortRows({from:'2026-12-04',to:'2026-12-04',observed:'2026-12-16 13:00:00',
  members:[{id:'19',registered:'2026-12-04',code:'tec123',send:'2026-12-14',login:'2026-12-16',loginKnown:true},
   {id:'20',registered:'2026-12-04',code:'tec123',send:null,login:'2026-12-16',loginKnown:true}],
  verified:new Set(['19']),payments:new Map([['20',500]]),broadcast:broadcastHistory(status,details),
 });
 assert.deepEqual(JSON.parse(rows[0][3]),[['tec123',2,1,1,1,1,2,1,1,0,null,null,1,0,1,0]]);
});

test('rejects incomplete imports and preserves unknown broadcast coverage',()=>{
 assert.throws(()=>broadcastHistory(status,details.slice(0,-1)),/件数/);
 const rows=cohortRows({from:'2026-11-30',to:'2026-11-30',observed:'2026-12-16 13:00:00',
  members:[{id:'19',registered:'2026-11-30',code:null,send:null}],
  verified:new Set(),payments:new Map(),broadcast:broadcastHistory(status,details),
 });
 assert.deepEqual(JSON.parse(rows[0][3]),[['',1,0,null,null,0,1,0,null,null,null,null,0,0,0,0]]);
});

test('reply lists require a received broadcast on or after registration',()=>{
 const history=broadcastHistory(status,details);
 assert.equal(broadcastReplyState(history,'19','2026-12-04'),true);
 assert.equal(broadcastReplyState(history,'20','2026-12-03'),false);
 assert.equal(broadcastReplyState(history,'20','2026-12-04'),null);
 assert.equal(broadcastReplyState(history,'19','2026-11-30'),null);
 const input={from:'2026-12-03',to:'2026-12-03',observed:'2026-12-16 13:00:00',
  members:[{id:'20',registered:'2026-12-03',code:'tec123',send:null}],payments:null,broadcast:history};
 assert.deepEqual(JSON.parse(cohortRows({...input,verified:new Set(['20']),verifiedSendStates:new Map([['20',false]])})[0][3])[0].slice(8,12),[1,1,0,1]);
 assert.deepEqual(JSON.parse(cohortRows({...input,verified:new Set(['20']),verifiedSendStates:new Map([['20','']])})[0][3])[0].slice(8,12),[1,1,0,0]);
 assert.deepEqual(JSON.parse(cohortRows({...input,verified:new Set()})[0][3])[0].slice(8,12),[0,0,null,null]);
});

test('same-day logins are counted independently for verified and unverified members',()=>{
 const day='2026-12-16';
 const members=[['1',day,true],['2','2026-12-15',true],['3',null,true],['4',null,false],['5','2026-12-17',true]]
  .map(([id,login,loginKnown])=>({id,registered:day,code:'a',login,loginKnown}));
 const [row]=cohortRows({from:day,to:day,observed:day+' 13:00:00',members,verified:new Set(['1','2','4']),payments:null,broadcast:null});
 assert.deepEqual(JSON.parse(row[3])[0].slice(12),[0,1,1,1]);
});

test('private login rows preserve no login and unknown as separate values',()=>{
 const day='2026-12-16';
 const [headers,,...rows]=memberDetailsGrid([
  {id:'1',day,code:'a',login:'',sent:false,paid:false,loggedIn:false,verified:true},
  {id:'2',day,code:'a',login:'',sent:'',paid:false,loggedIn:null,verified:false},
 ],day,day,day+' 13:00:00','login');
 assert.deepEqual(headers.slice(7),['会員数','当日ログイン','年齢確認済み']);
 assert.deepEqual(rows.map(row=>row.slice(8)),[[false,true],['',false]]);
});
