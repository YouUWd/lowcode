import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReferenceIndex, loadReferenceNames, referenceOf, referenceValueText } from '../src/utils/referenceLog.js';
const meta = { mainTable:{tableName:'orders'}, joinTables:[{tableName:'customers',sourceField:'customer_id',targetField:'id',displayField:'name'}] };
test('按模块关系解析 ID，兼容字符串与数字', async () => {
 const idx=buildReferenceIndex(meta);
 await loadReferenceNames(idx, async ()=>[{id:1,name:'张三'},{id:2,name:'李四'}]);
 const ref=referenceOf(idx,{tableName:'orders',fieldName:'customer_id'});
 assert.equal(referenceValueText(ref,2),'李四'); assert.equal(referenceValueText(ref,'1'),'张三');
 assert.equal(referenceOf(idx,{tableName:'items',fieldName:'customer_id'}),null);
});
test('脱敏、空值、已删除或不可读的名称回退', async () => {
 const idx=buildReferenceIndex(meta);
 await loadReferenceNames(idx,async()=>[{id:1,name:'***'},{id:2,name:'李四'}]);
 const ref=referenceOf(idx,{tableName:'orders',fieldName:'customer_id'});
 assert.equal(referenceValueText(ref,1),'#1'); assert.equal(referenceValueText(ref,2,true),'***');
 assert.equal(referenceValueText(ref,'***'),'***');assert.equal(referenceValueText(ref,null),null); assert.equal(referenceValueText(ref,null,true),null);assert.equal(referenceValueText(ref,''),'');
});
test('请求失败不中断日志',async()=>{
 const idx=buildReferenceIndex(meta); const warn=console.warn;console.warn=()=>{};
 try { await loadReferenceNames(idx,async()=>{throw Error('offline')}); } finally {console.warn=warn;}
 assert.equal(referenceValueText(referenceOf(idx,{tableName:'orders',fieldName:'customer_id'}),7),'#7');
});
