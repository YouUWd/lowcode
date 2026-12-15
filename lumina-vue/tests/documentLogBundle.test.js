import test from 'node:test';
import assert from 'node:assert/strict';
import { loadDocumentLogBundle } from '../src/utils/documentLogBundle.js';

test('聚合接口优先；非 404 错误不能被降级掩盖', async () => {
  const audit = { getDocumentLogs: async () => ({ log: ['ok'] }) };
  assert.deepEqual(await loadDocumentLogBundle({ audit }, 'Order', 1, 'viewer', 1), { log: ['ok'] });
  audit.getDocumentLogs = async () => { throw { response: { status: 500 } }; };
  await assert.rejects(loadDocumentLogBundle({ audit }, 'Order', 1, 'viewer', 1));
});
test('旧后端 404 时按相同角色和版本降级，并标记辅助读取失败', async () => {
  const calls = [];
  const audit = {
    getDocumentLogs: async () => { throw { response: { status: 404 } }; },
    getLog: async (...a) => { calls.push(a); return []; },
    getBaseline: async (...a) => { calls.push(a); return { complete: false }; },
    getUnresolvedCount: async () => ({ count: 1 }),
  };
  const data = {
    getModuleMeta: async () => ({ relations: [{ rightTable: 'tags' }], joinTables: [] }),
    getRelationOptions: async (...a) => { calls.push(a); throw new Error('failed'); },
  };
  const workflow = { getRecordLog: async () => [] };
  const result = await loadDocumentLogBundle({ audit, data, workflow }, 'Order', 1, 'viewer', 2);
  assert.deepEqual(calls, [['Order', 1, 'viewer', 2], ['Order', 1, 'viewer', 2], ['Order', 'tags', 'viewer']]);
  assert.equal(result.baseline.complete, false);
  assert.equal(result.relations.tags.ok, false);
});
