import test from 'node:test';
import assert from 'node:assert/strict';
import { annotateChangeTypes } from '../src/utils/changeLog.js';

test('缺失旧版本基线时首个前值未知，后续变更使用本版本可信前值', () => {
  const e = [
    { tableName: 'orders', recordId: 10, fieldName: 'amount', newValue: 40 },
    { tableName: 'orders', recordId: 10, fieldName: 'amount', newValue: 45 },
  ];
  const out = annotateChangeTypes(e, 'orders', [], false);
  assert.equal(out[0].beforeUnknown, true);
  assert.equal(out[0].changeType, 'unknown');
  assert.equal(out[1].beforeUnknown, false);
  assert.equal(out[1].before, 40);
  assert.equal(out[1].changeType, 'update');
});

test('有基线时既保留 null/空字符串差别，也允许真实新增', () => {
  const base = [{ tableName: 'items', recordId: 2, fieldName: 'name', newValue: '' }];
  const e = [{ tableName: 'items', recordId: 2, fieldName: 'name', newValue: '甲' }, { tableName: 'items', recordId: 3, fieldName: 'name', newValue: '乙' }];
  const out = annotateChangeTypes(e, 'orders', base, true);
  assert.equal(out[0].before, ''); assert.equal(out[0].changeType, 'update');
  assert.equal(out[1].before, null); assert.equal(out[1].changeType, 'add');
});
