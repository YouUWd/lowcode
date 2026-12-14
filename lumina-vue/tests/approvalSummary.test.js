import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeApprovalChanges } from '../src/utils/approvalSummary.js';

const rootTable = 'orders';
const relationIndex = new Map([['order_tags', { rightFk: 'tag_id' }]]);
const entry = (source, refId, tableName, recordId, fieldName, newValue, extra = {}) => ({ source, refId, tableName, recordId, fieldName, newValue, rootTable, rootId: 7, ...extra });
const summarize = (entries, logs = [{ id: 12, businessNo: 'REQ-1' }]) => summarizeApprovalChanges({ entries, logs, rootTable, recordId: 7, relationIndex });
const changesOf = (flow, node = 0) => flow.nodes[node].changes;

test('未保存直接提交：草稿是回放基线，提交节点只显示实际修改', () => {
  const flows = summarize([
    entry('save','SAVE-1','orders',7,'order_no','A1'),
    entry('save','SAVE-1','orders',7,'remark','原值'),
    entry('save','SAVE-1','orders',7,'amount',10),
    entry('save','SAVE-1','order_items',3,'qty',1),
    entry('save','SAVE-1','order_tags',5,'tag_id',1),
    entry('submit','REQ-1','orders',7,'remark','新值'),
    entry('submit','REQ-1','orders',7,'amount',20),
    entry('submit','REQ-1','order_items',3,'qty',2),
    entry('submit','REQ-1','order_tags',6,'tag_id',2),
    entry('submit','REQ-1','order_tags',5,'deleted',1),
    entry('submit','REQ-1','orders',7,'status',1),
  ]);
  assert.equal(flows.length, 2); assert.equal(flows[0].isDraft, true);
  assert.equal(flows[1].key, 'REQ-1'); assert.equal(flows[1].nodes[0].nodeName, '提交'); assert.equal(flows[1].nodes[0].statusResult, 1);
  const cs = changesOf(flows[1]);
  assert.equal(cs.some(c => c.fieldName === 'order_no'), false);
  assert.deepEqual(cs.filter(c => c.tableName === 'orders').map(c => [c.fieldName,c.before,c.after,c.changeType]), [
    ['remark','原值','新值','update'], ['amount',10,20,'update'],
  ]);
  assert.deepEqual(cs.filter(c => c.tableName === 'order_items').map(c => [c.before,c.after,c.changeType]), [[1,2,'update']]);
  assert.deepEqual(cs.filter(c => c.tableName === 'order_tags').map(c => [c.before,c.after,c.changeType]), [[null,2,'add'],[1,null,'delete']]);
});

test('保存后再提交，提交无字段变更；下个草稿和流程独立归属', () => {
  const flows = summarize([
    entry('save','S1','orders',7,'amount',10),
    entry('save','S2','orders',7,'amount',20),
    entry('submit','REQ-1','orders',7,'status',1),
    entry('approval','12','orders',7,'status',99,{ label:'主管-通过' }),
    entry('save','S3','orders',7,'amount',30),
    entry('submit','REQ-2','orders',8,'amount',40),
  ], [{id:12,businessNo:'REQ-1'},{id:13,businessNo:'REQ-2'}]);
  assert.deepEqual(flows.map(f => f.key),['DRAFT:1','REQ-1','DRAFT:2','REQ-2']);
  assert.equal(changesOf(flows[1]).length,0);
  assert.deepEqual(changesOf(flows[2]).map(c=>[c.before,c.after]),[[20,30]]);
  assert.deepEqual(changesOf(flows[3]).map(c=>[c.before,c.after]),[[30,40]]);
});

test('保留空值区别、脱敏和子表删除快照，未知引用不归入首个流程', () => {
  const flows = summarize([
    entry('save','S1','orders',7,'remark',null),
    entry('save','S1','order_items',3,'qty',2),
    entry('submit','REQ-1','orders',7,'remark',''),
    entry('submit','REQ-1','order_items',3,'deleted',null),
    entry('approval','unknown','orders',7,'secret','***',{masked:true,label:'主管-编辑'}),
  ]);
  const submit=changesOf(flows[1]);
  assert.deepEqual([submit[0].before,submit[0].after],[null,'']);
  assert.deepEqual(submit[1].before,{qty:2});
  assert.equal(flows[2].key,'UNMATCHED'); assert.equal(changesOf(flows[2])[0].masked,true);
});

test('审批中同节点净变更与关联反复增删保持原有语义', () => {
  const flows = summarize([
    entry('save','S1','orders',7,'amount',10),
    entry('submit','REQ-1','orders',7,'status',1),
    entry('approval','12','orders',7,'amount',15,{label:'主管-编辑'}),
    entry('approval','12','orders',7,'amount',18,{label:'主管-编辑'}),
    entry('approval','12','order_tags',10,'tag_id',3,{label:'主管-编辑'}),
    entry('approval','12','order_tags',10,'deleted',3,{label:'主管-编辑'}),
    entry('approval','12','orders',7,'status',2,{label:'主管-通过'}),
  ]);
  assert.equal(flows.length,2);
  const node=flows[1].nodes.find(n=>n.nodeName==='主管');
  assert.equal(node.statusResult,2);
  assert.deepEqual(node.changes.map(c=>[c.fieldName,c.before,c.after,c.changeType]),[['amount',10,18,'update']]);
});

test('版本独立日志回放比较基线，但不把基线显示为新增记录', () => {
  const entries = [
    entry('submit','REQ-1','orders',8,'amount',40),
    entry('submit','REQ-1','order_items',30,'qty',2),
    entry('submit','REQ-1','orders',8,'status',1),
  ];
  const baseline = [
    entry('baseline',null,'orders',8,'amount',30),
    entry('baseline',null,'order_items',30,'qty',1),
  ];
  const flows = summarizeApprovalChanges({ entries, baseline, logs: [{id:12,businessNo:'REQ-1'}], rootTable, recordId: 7, relationIndex });
  assert.equal(flows.length, 1);
  assert.deepEqual(changesOf(flows[0]).map(c => [c.fieldName,c.before,c.after,c.changeType]), [
    ['amount',30,40,'update'], ['qty',1,2,'update'],
  ]);
});

test('旧版本缺少基线时，未知前值不伪称新增，后续可按本版本历史回放', () => {
  const entries = [entry('submit','REQ-1','orders',8,'amount',40), entry('approval','REQ-1','orders',8,'amount',45)];
  const result = summarizeApprovalChanges({ entries, baselineComplete:false, logs:[{id:12,businessNo:'REQ-1'}], rootTable, recordId:7, relationIndex });
  const changes = result.flatMap(f => f.nodes.flatMap(n => n.changes));
  assert.equal(changes[0].beforeUnknown, true);
  assert.equal(changes[0].changeType, 'unknown');
});

test('标志附着原有节点卡片，只显示对应节点最近动作，不插入动作卡片', () => {
  const entries = [entry('submit','REQ-1','orders',7,'status',1),
    entry('approval','2','orders',7,'status',2,{label:'主管-通过'}),
    entry('approval','3','orders',7,'status',1,{label:'财务-驳回'})];
  const logs = [
    {id:1,businessNo:'REQ-1',action:'submit'}, {id:2,businessNo:'REQ-1',action:'pass',nodeName:'主管'},
    {id:3,businessNo:'REQ-1',action:'reject',nodeName:'财务',comment:'退回主管'},
    {id:4,businessNo:'REQ-1',action:'pass',nodeName:'主管'}, {id:5,businessNo:'REQ-1',action:'resubmit'},
    {id:6,businessNo:'REQ-1',action:'pass',nodeName:'无变动卡片'}, {id:7,businessNo:'REQ-2',action:'reject',nodeName:'主管'},
  ];
  const [flow] = summarize(entries,logs);
  assert.deepEqual(flow.nodes.map(n => n.nodeName), ['提交','主管','财务']);
  assert.deepEqual(flow.nodes.map(n => n.latestAction?.id), [5,4,3]);
  assert.equal(flow.nodes[2].latestAction.comment, '退回主管');
});
test('不存在可靠主表提交审计时，不为本版本节点添加动作标志', () => {
  const entries = [entry('save','S1','orders',7,'amount',10),entry('approval','12','orders',7,'status',2,{label:'主管-通过'})];
  const result = summarize(entries,[{id:12,businessNo:'REQ-1',action:'pass',nodeName:'主管'}]);
  assert.ok(result.flatMap(f=>f.nodes).every(n=>!n.latestAction));
  const wrongRoot = summarize([entry('submit','REQ-1','order_items',3,'qty',2)],[{id:1,businessNo:'REQ-1',action:'submit'}]);
  assert.ok(wrongRoot.flatMap(f=>f.nodes).every(n=>!n.latestAction));
});
