import test from 'node:test';
import assert from 'node:assert/strict';
import { attachAuditStatusRounds } from '../src/utils/auditStatusRounds.js';
import { formatDocStatus } from '../src/utils/docStatus.js';

const nodes = (...names) => names.map(name => ({ name }));
const row = (id, source, refId, before, newValue, extra = {}) => ({ id, source, refId, before, newValue, rootId: 7, recordId: 7, tableName: 'orders', fieldName: 'status', ...extra });
const logs = [
  { id: 10, action: 'submit', businessNo: 'A', roundNodes: nodes('旧主管', '旧财务') },
  { id: 11, action: 'pass', businessNo: 'A', roundNodes: nodes('旧主管', '旧财务') },
  { id: 12, action: 'reject', businessNo: 'A', roundNodes: nodes('旧主管', '旧财务') },
  { id: 13, action: 'resubmit', businessNo: 'A', roundNodes: nodes('新主管', '新财务') },
  { id: 14, action: 'pass', businessNo: 'A', roundNodes: nodes('新主管', '新财务') },
];
test('按动作锚点和独立轮次解析状态前后值，重提不污染旧轮', () => {
  const rows = attachAuditStatusRounds([
    row(1,'submit','A',0,1), row(2,'approval','11',1,2), row(3,'approval','12',2,0),
    row(4,'approval','13',0,1), row(5,'approval','14',1,2),
  ], logs, 'orders');
  assert.equal(formatDocStatus(rows[1].before, rows[1].beforeStatusNodes), '旧主管中');
  assert.equal(formatDocStatus(rows[1].newValue, rows[1].afterStatusNodes), '旧财务中');
  assert.equal(formatDocStatus(rows[2].before, rows[2].beforeStatusNodes), '旧财务中');
  assert.equal(formatDocStatus(rows[3].newValue, rows[3].afterStatusNodes), '新主管中');
  assert.equal(formatDocStatus(rows[4].before, rows[4].beforeStatusNodes), '新主管中');
  assert.equal(formatDocStatus(rows[4].newValue, rows[4].afterStatusNodes), '新财务中');
});
test('缺快照、锚点不明、非主表与脱敏数据不猜历史', () => {
  const incomplete = [{...logs[0], roundNodes:null}, {...logs[1], roundNodes:null}];
  const rows = attachAuditStatusRounds([row(1,'submit','A',0,1), row(2,'approval','11',1,2), row(3,'approval','999',2,1), row(4,'approval','11',1,'***',{masked:true}), row(5,'approval','11',1,2,{recordId:8})], incomplete, 'orders');
  assert.equal(formatDocStatus(rows[1].before, rows[1].beforeStatusNodes || []), '审批中·步骤1');
  assert.equal(formatDocStatus(rows[1].newValue, rows[1].afterStatusNodes || []), '审批中·步骤2');
  assert.equal(rows[2].afterStatusNodes, null);
  assert.equal(formatDocStatus(rows[3].newValue, rows[3].afterStatusNodes || []), '***');
  assert.equal(rows[4].afterStatusNodes, undefined);
});
test('重复日志锚点和缺失前值的基线不按当前轮次猜前值', () => {
  const rows = attachAuditStatusRounds([row(1,'approval','11',1,2)], [...logs, logs[1]], 'orders');
  assert.equal(rows[0].beforeStatusNodes, null);
  assert.equal(rows[0].afterStatusNodes, null);
});
