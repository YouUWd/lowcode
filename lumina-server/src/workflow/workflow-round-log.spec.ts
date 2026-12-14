import knex, { Knex } from 'knex';
import { WorkflowService } from './workflow.service';

describe('操作流水的审批轮次快照', () => {
  let db: Knex; let service: WorkflowService;
  const chain = (name: string) => JSON.stringify([{ id: 1, module_id: 'Order', up_id: 0, next_id: 0, node_name: name, node_type: 'user_task' }]);
  beforeEach(async () => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.raw('CREATE TABLE sys_approval_instance (business_no TEXT, module_id TEXT, target_record_id TEXT, created_at TEXT, macro_status INTEGER)');
    await db.raw('CREATE TABLE sys_approval_log (id INTEGER PRIMARY KEY, business_no TEXT, action_type TEXT, operator TEXT, node_name TEXT, comment TEXT, is_system INTEGER, created_at TEXT)');
    await db.raw('CREATE TABLE workflow_chain_round (business_no TEXT, start_log_id INTEGER, nodes TEXT)');
    await db('sys_approval_instance').insert({business_no:'A',module_id:'Order',target_record_id:'1',macro_status:1});
    service = new WorkflowService(db, {} as any, {} as any, {} as any, {} as any);
  });
  afterEach(async () => db.destroy());
  it('各轮动作匹配对应提交快照，缺失或损坏不回退当前配置', async () => {
    await db('sys_approval_log').insert([
      {id:1,business_no:'A',action_type:'submit'}, {id:2,business_no:'A',action_type:'pass'},
      {id:3,business_no:'A',action_type:'resubmit'}, {id:4,business_no:'A',action_type:'pass'},
      {id:5,business_no:'A',action_type:'resubmit'}, {id:6,business_no:'A',action_type:'pass'},
    ]);
    await db('workflow_chain_round').insert([{business_no:'A',start_log_id:1,nodes:chain('旧')},{business_no:'A',start_log_id:3,nodes:chain('新')},{business_no:'A',start_log_id:5,nodes:'invalid'}]);
    const logs = await service.getRecordApprovalLog('Order','1');
    expect(logs.map(l => l.roundNodes)).toEqual([[{name:'旧'}],[{name:'旧'}],[{name:'新'}],[{name:'新'}],null,null]);
  });
  it('缺少中间重提快照时不将旧式单快照误判为第一轮', async () => {
    await db('sys_approval_log').insert([{id:1,business_no:'A',action_type:'submit'},{id:2,business_no:'A',action_type:'resubmit'},{id:3,business_no:'A',action_type:'resubmit'}]);
    await db('workflow_chain_round').insert([{business_no:'A',start_log_id:1,nodes:chain('不确定')},{business_no:'A',start_log_id:3,nodes:chain('可确认')}]);
    const logs = await service.getRecordApprovalLog('Order','1');
    expect(logs.map(l => l.roundNodes)).toEqual([null,null,[{name:'可确认'}]]);
  });
});
