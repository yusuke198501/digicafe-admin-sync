import assert from 'node:assert/strict';
import {test} from 'node:test';
import {extraAcquisitionRecords} from './publish-acquisition-codes.mjs';

test('retains explicit and active DC codes without inventing ASP outcomes or spend',()=>{
 const start='2026-12-01',end='2026-12-02',fetchedAt='2026-12-02T10:00:00Z';
 const row=(date,code,registrations,verified,revenue)=>({date,code,metrics:{'男性登録数':registrations,'男性年認完了数':verified,'男性課金額':revenue}});
 const result=extraAcquisitionRecords({start,end,fetchedAt,dc:{rows:[
  row(start,'none',0,'-',0),row(start,'yahoo',7,4,3600),
  row(start,'source_a',0,0,0),row(end,'source_a',2,undefined,0),
  row(start,'unused',0,0,0),row(start,'tec744',14,9,4000),
 ]}});
 assert.deepEqual(result.map(({code,maleRegistrations,maleVerified,revenue,cost,cv})=>[code,maleRegistrations,maleVerified,revenue,cost,cv]),[
  ['none',0,0,0,null,null],['yahoo',7,4,3600,null,null],['source_a',0,0,0,null,null],['source_a',2,null,0,null,null],
 ]);
});
