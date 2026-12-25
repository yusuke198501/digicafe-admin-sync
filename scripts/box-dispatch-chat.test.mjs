import assert from 'node:assert/strict';
import test from 'node:test';
import {postBoxDispatch} from './box-dispatch-chat.mjs';

const notice={slot:100,token:'test-token',text:'BOX E　優先対応'};

test('does not post when there is no transition notice',async()=>{
 assert.equal(await postBoxDispatch(null,{post:()=>assert.fail(),settle:()=>assert.fail()}),'unchanged');
});

test('posts a transition once and confirms the exact receipt',async()=>{
 let sends=0;
 const result=await postBoxDispatch(notice,{post:async text=>{sends++;assert.equal(text,notice.text);return {ok:true,status:200};},
  settle:async receipt=>assert.deepEqual(receipt,{slot:100,token:'test-token',outcome:'sent'})});
 assert.equal(result,'sent');assert.equal(sends,1);
});

test('throttling allows a later retry while an ambiguous delivery holds a repeat',async()=>{
 for(const [post,result] of [[async()=>({ok:false,status:429}),'retry'],[async()=>{throw Error('timeout');},'uncertain']]){
  await postBoxDispatch(notice,{post,settle:async receipt=>assert.equal(receipt.outcome,result)});
 }
});
