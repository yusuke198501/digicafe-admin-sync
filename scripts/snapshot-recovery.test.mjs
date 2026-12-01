import {test} from 'node:test';
import assert from 'node:assert/strict';
import {collectionPlan} from './snapshot-recovery.mjs';
test('resuming at 13:07 collects now after an outage, without inventing 11:30 results',()=>{
 const p=collectionPlan('2026-12-01 13:07:36',[['2026-12-01 11:00:36']]);
 assert.equal(p.full,true);assert.equal(p.recovery,true);assert.equal(p.ageMinutes,127);
});
test('GA4 retains five-minute frequency while normal healthy snapshots stay half-hourly',()=>{
 assert.equal(collectionPlan('2026-12-01 13:10:00',[['2026-12-01 13:00:00']]).full,false);
 assert.equal(collectionPlan('2026-12-01 13:30:00',[['2026-12-01 13:00:00']]).full,true);
});
test('out-of-order and future records cannot suppress recovery, and midnight works',()=>{
 assert.equal(collectionPlan('2026-12-02 00:07:00',[['2026-12-02 01:00:00'],['2026-12-01 23:00:00']]).recovery,true);
 assert.equal(collectionPlan('2026-12-01 13:07:00',[]).full,true);
 assert.equal(collectionPlan('2026-12-01 13:07:00',[],{finalSnapshot:true}).recovery,false);
});
