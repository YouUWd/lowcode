import test from 'node:test';
import assert from 'node:assert/strict';
import { formatDocStatus } from '../src/utils/docStatus.js';
test('状态 0 显示等待提交，审批状态继续按节点显示', () => {
  assert.equal(formatDocStatus(0), '等待提交');
  assert.equal(formatDocStatus(1, [{ name: '主管审批' }]), '主管审批中');
  assert.equal(formatDocStatus(99), '审批完结');
});
