import test from 'node:test';
import assert from 'node:assert/strict';
import { createDocumentDetailReads } from '../src/utils/documentDetailReads.js';

test('详情、审批上下文和日志可共享相同读取，但候选项角色与单据身份不混用', async () => {
  let context = ['Order', 7, 'viewer', 'alice', 0];
  const calls = [];
  const fetch = name => async (...args) => { calls.push([name, args]); return { name, args, call: calls.length }; };
  const reads = createDocumentDetailReads(() => context, {
    getModuleMeta: fetch('meta'), getRelationOptions: fetch('relation'), getReferenceOptions: fetch('reference'),
  }, { getInstances: fetch('instances') });
  const filter = { moduleId: 'Order', targetEntity: 'orders', targetRecordId: '7' };
  assert.strictEqual(await reads.getInstances(filter), await reads.getInstances({ ...filter }));
  assert.strictEqual(await reads.getModuleMeta('Order'), await reads.getModuleMeta('Order'));
  assert.strictEqual(await reads.getReferenceOptions('Order', 'customer', 'viewer'), await reads.getReferenceOptions('Order', 'customer', 'viewer'));
  assert.notStrictEqual(await reads.getReferenceOptions('Order', 'customer', 'viewer'), await reads.getReferenceOptions('Order', 'customer', 'admin'));
  assert.equal(calls.length, 4);
  context = ['Order', 7, 'viewer', 'bob', 0];
  await reads.getInstances(filter);
  context = ['Order', 7, 'viewer', 'bob', 1];
  await reads.getInstances(filter);
  reads.invalidate(); // 版本变更、抽屉关闭或动作前显式失效
  await reads.getInstances(filter);
  assert.equal(calls.length, 7);
});

test('失效前的慢请求不能覆盖新请求，错误结果允许重试', async () => {
  let resolve;
  let n = 0;
  const reads = createDocumentDetailReads(() => ['Order', 1, 'viewer'], {
    getModuleMeta: () => ++n === 1 ? new Promise(r => { resolve = r; }) : Promise.resolve(n),
  }, {});
  const old = reads.getModuleMeta('Order');
  await Promise.resolve();
  reads.invalidate();
  assert.equal(await reads.getModuleMeta('Order'), 2);
  resolve(1);
  assert.equal(await old, 1);
  assert.equal(await reads.getModuleMeta('Order'), 2);
  let attempt = 0;
  const retry = createDocumentDetailReads(() => [], { getModuleMeta: () => {
    if (++attempt === 1) throw new Error('network');
    return 'ok';
  } }, {});
  await assert.rejects(retry.getModuleMeta('Order'));
  assert.equal(await retry.getModuleMeta('Order'), 'ok');
});

test('详情查询仅复用完全相同的角色、版本与关联参数', async () => {
  const calls = [];
  const reads = createDocumentDetailReads(() => ['Order', 1, 'viewer'], {
    query: async (...args) => { calls.push(args); return calls.length; },
  }, {});
  const payload = { id: 1, with: [{ tableName: 'tags' }] };
  assert.equal(await reads.query('Order', payload, 'viewer'), 1);
  assert.equal(await reads.query('Order', { id: 1, with: [{ tableName: 'tags' }] }, 'viewer'), 1);
  assert.equal(await reads.query('Order', payload, 'admin'), 2);
  assert.equal(await reads.query('Order', { ...payload, version: 1 }, 'viewer'), 3);
  assert.equal(await reads.query('Order', { id: 1 }, 'viewer'), 4);
  reads.invalidate();
  assert.equal(await reads.query('Order', payload, 'viewer'), 5);
});
