import test from 'node:test';
import assert from 'node:assert/strict';
import { loadReportSheetInputs } from './report-sheet-inputs.js';

function fakeSheets() {
  const calls = [];
  const values = [[['ID', '名前'], ['id1', '担当者']], [['12/10(木)', 'DC'], [], ['7']], [['12/11(金)', 'DC']]];
  const sheets = { spreadsheets: {
    get: async () => { calls.push('metadata'); return { data: { sheets: ['マケ画面 アカウント対応表', '目標＆振分', "copy's"].map(title => ({ properties: { title } })) } }; },
    values: { batchGet: async params => { calls.push(params); return { data: { valueRanges: values.map(values => ({ values })) } }; } },
  } };
  return { sheets, calls, values };
}

test('reads mapping and all destinations together, preserving formatted rows and offsets', async () => {
  const { sheets, calls, values } = fakeSheets();
  const result = await loadReportSheetInputs(sheets, 'book', ['目標＆振分', "copy's"], ['マケ画面アカウント対応表']);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].ranges, ["'マケ画面 アカウント対応表'!A:B", "'目標＆振分'!A:BF", "'copy''s'!A:BF"]);
  assert.equal(calls[1].valueRenderOption, 'FORMATTED_VALUE');
  assert.equal(result.nameToId.get('担当者'), 'id1');
  assert.deepEqual(result.valuesBySheet.get('目標＆振分'), values[1]);
  assert.deepEqual(result.valuesBySheet.get("copy's"), values[2]);
});

test('each run reads fresh data; incomplete or missing destinations fail closed', async () => {
  const { sheets, calls, values } = fakeSheets();
  await loadReportSheetInputs(sheets, 'book', ['目標＆振分', "copy's"], ['マケ画面アカウント対応表']);
  values[1][0][0] = '12/11(金)';
  const second = await loadReportSheetInputs(sheets, 'book', ['目標＆振分', "copy's"], ['マケ画面アカウント対応表']);
  assert.equal(calls.length, 4);
  assert.equal(second.valuesBySheet.get('目標＆振分')[0][0], '12/11(金)');
  await assert.rejects(loadReportSheetInputs(sheets, 'book', ['missing'], ['マケ画面アカウント対応表']), /更新先/);
  values.pop();
  await assert.rejects(loadReportSheetInputs(sheets, 'book', ['目標＆振分', "copy's"], ['マケ画面アカウント対応表']), /不完全/);
});
