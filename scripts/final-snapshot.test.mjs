import test from 'node:test';import assert from 'node:assert/strict';
import {finalSnapshotTimestamp,isFinalSnapshotRetry,isFinalSnapshotRun,saveFinalSnapshot} from './final-snapshot.mjs';
test('00:10 launch window and previous-day month/year rollover',()=>{
 assert.equal(isFinalSnapshotRun('2026-11-04 00:10:20'),true);
 for(const t of ['00:05','00:15','12:10'])assert.equal(isFinalSnapshotRun('2026-11-04 '+t+':00'),false);
 assert.equal(finalSnapshotTimestamp('2026-11-01 00:10:20'),'2026-10-31 23:59:59');
 assert.equal(finalSnapshotTimestamp('2027-01-01 00:10:20'),'2026-12-31 23:59:59');
});
test('later midnight dispatches provide a bounded retry window before the next snapshot slot',()=>{
 for(const t of ['00:15','00:20','00:25','00:29'])assert.equal(isFinalSnapshotRetry('2026-12-25 '+t+':00'),true);
 for(const t of ['00:10','00:30','09:05'])assert.equal(isFinalSnapshotRetry('2026-12-25 '+t+':00'),false);
});
test('final record inserts before the next day and updates the same row on retry',async()=>{
 const requests=[],writes=[];
 const s={spreadsheets:{batchUpdate:async q=>requests.push(q),values:{update:async q=>writes.push(q)}}};
 const row=['2026-11-03 23:59:59',5];
 const inserted=await saveFinalSnapshot(s,'id',[['2026-11-03 23:30:20'],['2026-11-04 00:00:20']],row);
 assert.equal(requests.length,1);assert.equal(inserted.data.updates.updatedRange,"'シート8'!A3:AE3");
 assert.deepEqual(requests[0].requestBody.requests[2].updateCells.rows[0].values.map(cell=>cell.userEnteredValue),[{stringValue:row[0]},{numberValue:5}]);
 assert.equal(writes.length,0);
 await saveFinalSnapshot(s,'id',[['2026-11-03 23:30:20'],[row[0]],['2026-11-04 00:00:20']],row);
 assert.equal(requests.length,1);assert.equal(writes[0].range,inserted.data.updates.updatedRange);
});

test('new cohort columns survive the final snapshot insert and retry',async()=>{
 const requests=[],writes=[];const s={spreadsheets:{batchUpdate:async q=>requests.push(q),values:{update:async q=>writes.push(q)}}};
 const row=['2026-11-21 23:59:59',...Array(30).fill(0),19,38];
 const inserted=await saveFinalSnapshot(s,'id',[['2026-11-22 00:00:01']],row);
 assert.equal(inserted.data.updates.updatedRange,"'シート8'!A2:AG2");
 assert.deepEqual(requests[0].requestBody.requests[2].updateCells.rows[0].values.slice(31).map(cell=>cell.userEnteredValue.numberValue),[19,38]);
 assert.equal(requests[0].requestBody.requests[1].copyPaste.destination.endColumnIndex,33);
});
