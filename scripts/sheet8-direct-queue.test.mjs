import assert from 'node:assert/strict';
import {mkdtempSync,readdirSync,rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {drainSheet8Direct,enqueueSheet8Direct} from './sheet8-direct-queue.mjs';

test('failed writes survive the first run and the next run removes only the matching acknowledged event',async t=>{
 const workspace=mkdtempSync(join(tmpdir(),'dc-sheet8-queue-'));
 const directory=join(workspace,'dc-sheet8-direct-queue');
 const stamp='2026-12-25 13:30:00';
 const queued=enqueueSheet8Direct('snapshot',stamp,[[1,0],[5,83]],{workspace});
 enqueueSheet8Direct('payment',stamp,[[22,5]],{workspace});
 t.after(()=>{
  if(readdirSync(directory).length===0){rmdirSync(directory);rmdirSync(workspace);}
 });
 let attempts=0;
 const common={workspace,getToken:async()=>'test',wait:async()=>{},log:()=>{}};
 assert.deepEqual(await drainSheet8Direct('snapshot',{...common,send:async()=>{attempts++;throw Error('unavailable');}}),{saved:0,pending:1});
 assert.equal(attempts,3);
 assert.equal(readdirSync(directory).length,2);
 const acknowledge=async(_token,event)=>{assert.equal(event.id,queued.id);assert.deepEqual(event.cells,queued.cells);return {ack:true,retry:false};};
 assert.deepEqual(await drainSheet8Direct('snapshot',{...common,send:acknowledge}),{saved:1,pending:0});
 assert.equal(readdirSync(directory).length,1);
 await drainSheet8Direct('payment',{...common,send:async()=>({ack:true,retry:false})});
});
