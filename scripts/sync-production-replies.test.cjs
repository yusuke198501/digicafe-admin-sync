'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {sheetTime, activeColumn, detailRequests, reportRequests, verifyResult} = require('./sync-production-replies.cjs');

const serial = sheetTime('2026-12-01 00:00:00');
const headers = ['返信数','送信者数','受信割合','返信率'];
const report = [
  ['','','','','10月','','','','9月'],
  ['キャラ名','用途','配信時間','キャラID',...headers,...headers],
  ['Example','','',101,8,13,1,8/13,6,10,1,0.6],
];
const rawDetail = ['2026-12',101,901,'2026-12-01 08:07:06','NULL',1,0,1];
const summary = [0,1,0,0];
const snapshot = {details:new Map([['101/901',rawDetail]]),stats:new Map([['101',summary]])};
const noCurrentDetails = {records:[],historicalMarkers:['受信月','10月']};

test('inserts the current month beside the roster and preserves existing month values', () => {
  const column = activeColumn(report,serial,'2026-12');
  assert.equal(column,-1);
  const reportPlan = reportRequests(report,snapshot,column,serial);
  assert.equal(reportPlan.index,4);
  assert.deepEqual(reportPlan.requests[0].insertDimension.range,{
    sheetId:577667315,dimension:'COLUMNS',startIndex:4,endIndex:8,
  });
  const details = detailRequests(noCurrentDetails,snapshot,serial);
  const afterReport = report.map((row,i)=>[
    ...row.slice(0,4),...[[serial,'','',''],headers,summary][i],...row.slice(4),
  ]);
  const afterDetails = {records:[[2,details.expected.get('101/901')]],historicalMarkers:noCurrentDetails.historicalMarkers};
  verifyResult(report,afterReport,4,noCurrentDetails,afterDetails,details.expected,snapshot.stats);
  assert.equal(activeColumn(afterReport,serial,'2026-12'),4);
  afterReport[2][8]++;
  assert.throws(()=>verifyResult(report,afterReport,4,noCurrentDetails,afterDetails,details.expected,snapshot.stats),
    {code:'PRODUCTION_REPLY_HISTORICAL_REPORT_CHANGED'});
});

test('retried ingestion locates an existing detail without appending a duplicate', () => {
  const first = detailRequests(noCurrentDetails,snapshot,serial);
  assert.equal(first.requests[0].appendCells.sheetId,727005200);
  const previous = {records:[[2,first.expected.get('101/901')]],historicalMarkers:noCurrentDetails.historicalMarkers};
  const retry = detailRequests(previous,snapshot,serial);
  assert.deepEqual(retry.requests,[]);
  assert.throws(()=>detailRequests(previous,{details:new Map()},serial),
    {code:'PRODUCTION_REPLY_SNAPSHOT_WOULD_LOSE_DATA'});
});
