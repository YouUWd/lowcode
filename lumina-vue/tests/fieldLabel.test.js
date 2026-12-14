import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLabelIndex, recordContextChip, docContextChip, batchDocSummary } from '../src/utils/fieldLabel.js';

const labels = buildLabelIndex({mainTable:{tableName:'orders',tableNameLabel:'订单主表'},subTables:[{tableName:'items',tableNameLabel:'订单明细表'}]});
const main = {tableName:'orders',rootId:3,recordId:3,docNo:'ORDER-3',versionNo:2};
test('主表和明细字段标记所属单据及可确定的版本', () => {
  assert.equal(recordContextChip(labels, main, 'orders'), '订单 · ORDER-3 · v2');
  assert.equal(recordContextChip(labels, {...main,tableName:'items',recordId:5,recordLabel:'鼠标垫'}, 'orders'), '订单 · ORDER-3 · v2 · 订单明细 · 鼠标垫 #5');
});
test('无读取权限或缺失摘要时以 ID 退回，不丢单据身份', () => {
  const masked = {...main,docNo:null};
  assert.equal(recordContextChip(labels, masked, 'orders'), '订单#3 · v2');
  assert.equal(recordContextChip(labels, {...masked,tableName:'items',recordId:5}, 'orders'), '订单#3 · v2 · 订单明细#5');
});
test('跨版本批次不猜测版本', () => {
  assert.equal(batchDocSummary(labels, {changes:[main]}, 'orders'), '订单 · ORDER-3');
  assert.equal(docContextChip(labels, {...main,docNo:null,versionNo:null}, 'orders'), '订单#3');
});
