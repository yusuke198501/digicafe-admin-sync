import {test} from 'node:test';import assert from 'node:assert/strict';
import {snapshotHealth} from './snapshot-health.mjs';
const now=Date.parse('2026-12-01T13:07:00+09:00');
test('offline runner is detected independently of workflow success',()=>assert.equal(snapshotHealth(now,[['2026-12-01 11:00:36']],[['2026-12-01 11:05:00']]).healthy,false));
test('healthy normal and GA4 cadences pass, future and invalid stamps do not hide gaps',()=>{
 assert.equal(snapshotHealth(now,[['2026-12-01 13:00:00']],[['2026-12-01 13:05:00']]).healthy,true);
 assert.equal(snapshotHealth(now,[['2026-12-01 14:00:00']],[['bad']]).healthy,false);
});
