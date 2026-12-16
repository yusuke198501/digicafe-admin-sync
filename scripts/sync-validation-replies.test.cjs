'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');
const {refreshReason} = require('./sync-validation-replies.cjs');

const day = '2026-12-16';
const roster = ['101', '202'];
const saved = {note:`validation-reply-import-v2:${day}:101,202`};

test('refreshes once per Japanese calendar day without ID additions', () => {
  assert.equal(refreshReason(saved, roster, day), null);
  assert.equal(refreshReason(saved, ['101'], day), null);
  assert.equal(refreshReason(saved, roster, '2026-12-17'), 'daily');
});

test('refreshes when an ID is added again on the same day', () => {
  assert.equal(refreshReason(saved, ['101', '202', '303'], day), 'added');
  assert.equal(refreshReason(saved, ['101', '303'], day), 'added');
  assert.equal(refreshReason(saved, roster, day, true), 'forced');
});

test('honors the date of a previously verified v1 import', () => {
  const hash = crypto.createHash('sha256').update(JSON.stringify(roster)).digest('hex');
  const legacy = {
    note:`validation-reply-import-v1:${hash}`,
    status:`2026-12 自動取り込み　SQL取得 12件／取込 12件・返信 2件（${day} 11:08:00 JST）`,
  };
  assert.equal(refreshReason(legacy, roster, day), null);
  assert.equal(refreshReason(legacy, roster, '2026-12-17'), 'daily');
  assert.equal(refreshReason(legacy, ['101', '202', '303'], day), 'changed');
  assert.equal(refreshReason({note:''}, roster, day), 'initial');
});
