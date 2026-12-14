import test from 'node:test';
import assert from 'node:assert/strict';
import { approvalEditDiff } from '../src/utils/approvalEditDiff.js';
test('只提交未保存的字段和变化的完整集合', () => {
  const before = { amount: 10, remark: '旧', items: [{ id: 2, qty: 1 }], tags: [{ id: 1 }] };
  assert.deepEqual(approvalEditDiff(before, { ...before, remark: '新', items: [{ id: 2, qty: 3 }] }), { remark: '新', items: [{ id: 2, qty: 3 }] });
  assert.deepEqual(approvalEditDiff(before, { ...before }), {});
  assert.deepEqual(approvalEditDiff(before, { ...before, tags: [] }), { tags: [] });
});
