import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeApprovalSteps, isConfirmedUnsubmittedVersion } from '../src/utils/approvalSteps.js';
const rootTable='orders';
const e=(id,source,refId,fieldName,newValue,extra={})=>({id,source,refId,fieldName,newValue,tableName:'orders',recordId:7,rootId:7,rootTable,...extra});
const action=(id,type,nodeName=null,businessNo='REQ-1')=>({id,action:type,nodeName,businessNo});
const steps=(entries,logs,extra={})=>summarizeApprovalSteps({entries,logs,rootTable,recordId:7,relationIndex:new Map(),...extra})[0]?.nodes || [];
const change=(step,name)=>step.changes.find(c=>c.fieldName===name);

test('首次提交合并之前的多次保存及本次提交，按实际动作顺序显示重复审批',()=>{
 const rows=[e(1,'save','S1','amount',10),e(2,'save','S2','amount',20),e(3,'submit','REQ-1','amount',25),e(4,'submit','REQ-1','status',1),
 e(5,'approval','REQ-1','amount',30,{label:'主管-编辑'}),e(6,'approval','11','status',2),
 e(7,'approval','REQ-1','amount',40,{label:'财务-编辑'}),e(8,'approval','12','status',1),
 e(9,'approval','REQ-1','amount',50,{label:'主管-编辑'}),e(10,'approval','13','status',2)];
 const logs=[action(10,'submit'),action(11,'pass','主管'),action(12,'reject','财务'),action(13,'pass','主管')];
 const out=steps(rows,logs); assert.deepEqual(out.map(s=>[s.nodeName,s.action]),[['提交','submit'],['主管','pass'],['财务','reject'],['主管','pass']]);
 assert.deepEqual(out.map(s=>[change(s,'amount')?.before,change(s,'amount')?.after]),[[null,25],[25,30],[30,40],[40,50]]);
 assert.ok(out.every(s=>s.confirmed)); assert.deepEqual(out.map(s=>s.statusResult),[1,2,1,2]);
});
test('审批无字段变更时仍显示实际动作；尚未办理的修改不冒充已通过',()=>{
 const rows=[e(1,'submit','REQ-1','status',1),e(2,'approval','11','status',2),e(3,'approval','REQ-1','amount',9,{label:'财务-编辑'})];
 const out=steps(rows,[action(10,'submit'),action(11,'pass','主管')]);assert.deepEqual(out.map(s=>s.nodeName),['提交','主管','尚未办理的修改']);assert.equal(out[1].changes.length,0);assert.equal(change(out[2],'amount').after,9);
});
test('退回创建人再提交是独立步骤，编辑与历史驳回不合并',()=>{
 const rows=[e(1,'save','S','amount',1),e(2,'submit','REQ-1','status',1),e(3,'approval','11','status',0),e(4,'approval','REQ-1','amount',2,{label:'审批编辑'}),e(5,'approval','12','status',1),e(6,'approval','13','status',99)];
 const out=steps(rows,[action(10,'submit'),action(11,'reject','主管'),action(12,'resubmit','创建人'),action(13,'pass','主管')]);assert.deepEqual(out.map(s=>s.nodeName),['提交','主管','重新提交','主管']);assert.deepEqual([change(out[2],'amount').before,change(out[2],'amount').after],[1,2]);
});
test('确认未提交时保存记录不进入审批日志，提交后依然汇总',()=>{
 const save=e(1,'save','S','amount',5);assert.deepEqual(steps([save],[],{unsubmittedDraft:true}),[]);
 const out=steps([save,e(2,'submit','REQ-1','status',1)],[action(10,'submit')],{unsubmittedDraft:true});assert.equal(out[0].action,'submit');assert.equal(change(out[0],'amount').after,5);
});
test('缺同步锚点、多流程或错误版本不能猜测归属',()=>{
 const rows=[e(1,'save','S','amount',1),e(2,'submit','REQ-1','status',1),e(3,'approval','REQ-1','amount',2),e(4,'approval','12','status',2)];
 const out=steps(rows,[action(10,'submit'),action(11,'pass','主管'),action(12,'pass','财务')]);assert.deepEqual(out.slice(0,3).map(n=>n.confirmed),[true,false,false]);assert.equal(change(out.at(-1),'amount').after,2);assert.equal(out.at(-1).nodeName,'归属未知的修改');
 const ambiguous=steps([...rows,e(5,'submit','REQ-2','status',1)], [action(10,'submit'),action(20,'submit',null,'REQ-2')]);assert.equal(ambiguous[0].nodeName,'归属未知的修改');
 const wrong=steps([e(1,'save','S','amount',1)], [action(10,'submit',null,'REQ-other')]);assert.equal(wrong[0].nodeName,'归属未知的修改');
});
test('缺少版本基线不推断旧值，已具备基线正确比较',()=>{
 const rows=[e(1,'submit','REQ-1','amount',4),e(2,'submit','REQ-1','status',1)];const logs=[action(10,'submit')];
 let out=steps(rows,logs,{baselineComplete:false});assert.equal(change(out[0],'amount').beforeUnknown,true);
 out=steps(rows,logs,{baseline:[e(0,'baseline',null,'amount',3)]});assert.deepEqual([change(out[0],'amount').before,change(out[0],'amount').after],[3,4]);
});
test('只读旧流程无归属证据时，不把当前保存误称为尚未提交',()=>{
 const out=steps([e(1,'save','S','amount',5)],[action(10,'submit',null,'REQ-other')]);
 assert.equal(out[0].nodeName,'归属未知的修改');assert.equal(out[0].action,null);
});
test('首次提交前子表、关联和删除按净变更回放，不掩盖脱敏',()=>{
 const rel=new Map([['order_tags',{rightFk:'tag_id'}]]);
 const rows=[e(1,'save','S','qty',1,{tableName:'order_items',recordId:2}),e(2,'save','S','tag_id',3,{tableName:'order_tags',recordId:9}),e(3,'save','S2','deleted',3,{tableName:'order_tags',recordId:9}),e(4,'submit','REQ-1','qty',2,{tableName:'order_items',recordId:2}),e(5,'submit','REQ-1','secret','***',{masked:true}),e(6,'submit','REQ-1','status',1)];
 const [out]=steps(rows,[action(10,'submit')],{relationIndex:rel});assert.deepEqual([change(out,'qty').before,change(out,'qty').after],[null,2]);assert.equal(out.changes.some(c=>c.tableName==='order_tags'),false);assert.equal(change(out,'secret').masked,true);
});
test('错误的动作顺序不会被时间或节点名称掩盖',()=>{
 const rows=[e(1,'submit','REQ-1','status',1),e(2,'approval','12','status',2),e(3,'approval','11','status',1)];
 const out=steps(rows,[action(10,'submit'),action(11,'pass','甲'),action(12,'pass','乙')]);assert.ok(out.slice(0,3).every(s=>!s.confirmed));
});
test('步骤保留审批节点日志的原始显示信息，便于两种视图一致',()=>{
 const events=[{...action(10,'submit'),operator:'admin_sys',time:'2026-01-01 09:00:00',comment:'发起流程',isSystem:true}, {...action(11,'resubmit','创建人'),operator:'order_editor',time:'2026-01-01 09:01:00'}];
 const out=steps([e(1,'submit','REQ-1','status',1),e(2,'approval','11','status',1)],events);
 assert.deepEqual([out[0].eventNodeName,out[0].operator,out[0].opTime,out[0].comment,out[0].isSystem],[null,'admin_sys','2026-01-01 09:00:00','发起流程',true]);
 assert.equal(out[1].eventNodeName,'创建人');
});

const draftVersion={versionNo:2,status:0,isCurrent:true,businessNo:null,businessNoAmbiguous:false};
test('当前草稿无实例或已知的其他版本实例时明确未提交',()=>{
 assert.equal(isConfirmedUnsubmittedVersion({versions:[draftVersion],instances:[],logs:[],version:2}),true);
 const v1={versionNo:1,status:99,isCurrent:false,businessNo:'REQ-old',businessNoAmbiguous:false};
 assert.equal(isConfirmedUnsubmittedVersion({versions:[draftVersion,v1],instances:[{businessNo:'REQ-old',macroStatus:99}],logs:[{businessNo:'REQ-old',action:'submit'}],version:2}),true);
 assert.deepEqual(steps([e(1,'save','S','amount',5)],[action(10,'submit',null,'REQ-old')],{unsubmittedDraft:true}),[]);
});
test('退回创建人、在途未同步、流程归属未知与多版本歧义均不得认定未提交',()=>{
 const v=draftVersion;
 for (const arg of [
  {versions:[{...v,businessNo:'REQ-1'}],instances:[],logs:[]},
  {versions:[v],instances:[{businessNo:'REQ-1',macroStatus:1}],logs:[]},
  {versions:[v],instances:[{businessNo:'REQ-1',macroStatus:99}],logs:[]},
  {versions:[v],instances:[],logs:[{businessNo:'REQ-1'}]},
  {versions:[{...v,businessNoAmbiguous:true}],instances:[],logs:[]},
  {versions:[v,v],instances:[],logs:[]},
  {versions:null,instances:[],logs:[]},
 ]) assert.equal(isConfirmedUnsubmittedVersion({...arg,version:2}),false);
 assert.equal(steps([e(1,'save','S','amount',5)],[])[0].nodeName,'归属未知的修改');
});
