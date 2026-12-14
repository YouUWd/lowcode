import knex, { Knex } from 'knex';
import { WorkflowService } from './workflow.service';
describe('审批结束和回退回归', () => {
  let db: Knex; let service: WorkflowService;
  beforeEach(async () => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.raw('CREATE TABLE sys_approval_instance (business_no TEXT, module_id TEXT, macro_status INTEGER, payload TEXT, target_entity TEXT, target_record_id TEXT, action_type TEXT, submitter_id TEXT)');
    await db.raw("CREATE TABLE sys_approval_chain_config (id INTEGER PRIMARY KEY AUTOINCREMENT, module_id TEXT, node_name TEXT, node_type TEXT, approver_type TEXT, approvers TEXT, re_approval_strategy TEXT, approve_mode TEXT DEFAULT 'OR', parallel_branches TEXT, next_id INTEGER DEFAULT 0, up_id INTEGER DEFAULT 0, role_target TEXT DEFAULT 'admin')");
    await db.raw('CREATE TABLE sys_approval_task (id INTEGER PRIMARY KEY AUTOINCREMENT, business_no TEXT, node_id INTEGER, branch_id TEXT, status TEXT, assignee TEXT, assignee_type TEXT)');
    await db.raw('CREATE TABLE sys_approval_log (id INTEGER PRIMARY KEY AUTOINCREMENT, business_no TEXT, action_type TEXT, operator TEXT, node_name TEXT, comment TEXT, is_system INTEGER)');
    await db.raw('CREATE TABLE workflow_chain_snapshot (business_no TEXT PRIMARY KEY, nodes TEXT NOT NULL)');
    await db.raw('CREATE TABLE workflow_chain_round (business_no TEXT, start_log_id INTEGER, nodes TEXT, PRIMARY KEY(business_no,start_log_id))');
    await db.raw('CREATE TABLE workflow_sync_job (id TEXT PRIMARY KEY, business_no TEXT, kind TEXT, state TEXT, attempts INTEGER DEFAULT 0, last_error TEXT, payload TEXT, created_at TEXT, updated_at TEXT)');
    await db.raw('CREATE TABLE sys_user (code TEXT)'); await db.raw('CREATE TABLE role (code TEXT)');
    await db('sys_user').insert({ code: 'creator' });
    await db('sys_approval_instance').insert({ business_no: 'test', module_id: 'Order', macro_status: 1, submitter_id: 'creator' });
    service = new WorkflowService(db, { emit: () => {} } as any, {} as any, { getDocumentCreator: async () => 'creator' } as any, {} as any);
    jest.spyOn(service as any, 'isTaskAuthorized').mockResolvedValue(true);
    jest.spyOn(service as any, 'runSyncJob').mockImplementation(async (id: string) => { await db('workflow_sync_job').where({ id }).update({ state: 'done' }); });
  });
  afterEach(async () => { await db.destroy(); });
  async function task(id: number, branch: string | null = null) { await db('sys_approval_task').insert({ id, business_no: 'test', node_id: 1, branch_id: branch, status: 'PENDING', assignee: 'admin', assignee_type: 'role' }); }
  async function handle(id: number, action: string) { return service.handleTask('test', { taskId: id, action, userId: 'admin' } as any); }
  it.each(['OR', 'AND', 'PARALLEL'])('%s 驳回退回提交人并作废同组其他待办', async mode => {
    await db('sys_approval_chain_config').insert({ id: 1, module_id: 'Order', node_name: '审批', node_type: mode === 'PARALLEL' ? 'parallel_group' : 'user_task', approve_mode: mode === 'PARALLEL' ? 'OR' : mode, parallel_branches: mode === 'PARALLEL' ? JSON.stringify([{ branch_id: 'a', roles: ['admin'] }, { branch_id: 'b', roles: ['admin'] }]) : null, up_id: 0, next_id: 0 });
    await task(1, mode === 'PARALLEL' ? 'a' : null); await task(2, mode === 'PARALLEL' ? 'b' : null); await handle(1, 'REJECT');
    expect((await db('sys_approval_instance').first()).macro_status).toBe(1);
    expect((await db('sys_approval_task').where({ id: 2 }).first()).status).toBe('INVALIDATED');
    expect(await db('sys_approval_task').where({ node_id: 0, status: 'PENDING' }).first()).toMatchObject({ assignee: 'creator', assignee_type: 'user' });
    await expect(handle(2, 'PASS')).rejects.toMatchObject({ message: expect.stringContaining('找不到待处理') });
  });
  it('创建人未知时不猜提交人，退回失败并回滚任务和日志', async () => {
    jest.spyOn(service['engineService'], 'getDocumentCreator').mockResolvedValue(null);
    await db('sys_approval_chain_config').insert({ id: 1, module_id: 'Order', node_name: '审批', node_type: 'user_task', up_id: 0, next_id: 0 }); await task(1);
    await expect(handle(1, 'REJECT')).rejects.toMatchObject({ message: expect.stringContaining('创建人未知') });
    expect((await db('sys_approval_task').where({ id: 1 }).first()).status).toBe('PENDING');
    expect(await db('sys_approval_log')).toHaveLength(0);
  });
  it('结束流程中历史遗留待办不得处理', async () => {
    await db('sys_approval_instance').update({ macro_status: -99 }); await task(1);
    await expect(handle(1, 'PASS')).rejects.toMatchObject({ message: expect.stringContaining('流程已结束') });
  });
  it('退回前一步后退回提交人，原流程重新提交', async () => {
    await db('sys_approval_chain_config').insert([
      { id: 1, module_id: 'Order', node_name: 'A', node_type: 'user_task', approve_mode: 'OR', up_id: 0, next_id: 2 },
      { id: 2, module_id: 'Order', node_name: 'B', node_type: 'user_task', approve_mode: 'OR', up_id: 1, next_id: 0 },
    ]);
    // 为回退目标生成真实待办。
    jest.spyOn(service as any, 'generateTasksForNode').mockImplementation(async (trx: any, businessNo: string, node: any) => trx('sys_approval_task').insert({ business_no: businessNo, node_id: node.id, status: 'PENDING' }));
    await task(1); await handle(1, 'PASS');
    let p = await db('sys_approval_task').where({ node_id: 2, status: 'PENDING' }).first(); await handle(p.id, 'REJECT');
    p = await db('sys_approval_task').where({ node_id: 1, status: 'PENDING' }).first(); await handle(p.id, 'REJECT');
    p = await db('sys_approval_task').where({ node_id: 0, status: 'PENDING' }).first();
    await service.resubmit('test', { taskId: p.id, userId: 'creator' });
    expect(await db('sys_approval_task').where({ node_id: 1, status: 'PENDING' })).toHaveLength(1);
    expect((await db('sys_approval_instance').first()).macro_status).toBe(1);
  });
  it('指定退回已到达并行组时重置整个组，未到达目标拒绝', async () => {
    const branches = [{ branch_id: 'a', name: 'A', approverType: 'role', roles: ['one', 'two'], approveMode: 'AND' }, { branch_id: 'b', name: 'B', approverType: 'role', roles: ['three'], approveMode: 'OR' }];
    await db('sys_approval_chain_config').insert([
      { id: 1, module_id: 'Order', node_name: '并行', node_type: 'parallel_group', parallel_branches: JSON.stringify(branches), up_id: 0, next_id: 2 },
      { id: 2, module_id: 'Order', node_name: '终审', node_type: 'user_task', up_id: 1, next_id: 0 },
    ]);
    await task(1, 'a'); await task(2, 'a'); await task(3, 'b');
    for (const id of [1, 2, 3]) await handle(id, 'PASS');
    let last = await db('sys_approval_task').where({ node_id: 2, status: 'PENDING' }).first();
    // 该测试节点无需实际审批人，直接补充终审待办。
    if (!last) { await db('sys_approval_task').insert({ business_no: 'test', node_id: 2, status: 'PENDING' }); last = await db('sys_approval_task').where({ node_id: 2, status: 'PENDING' }).first(); }
    await expect(service.handleTask('test', { taskId: last.id, action: 'REJECT', userId: 'admin', targetNodeId: 99 } as any)).rejects.toMatchObject({ message: expect.stringContaining('前序步骤') });
    await service.handleTask('test', { taskId: last.id, action: 'REJECT', userId: 'admin', targetNodeId: 1 } as any);
    expect(await db('sys_approval_task').where({ node_id: 1, status: 'PENDING' })).toHaveLength(3);
    expect(await db('sys_approval_task').whereIn('id', [1, 2, 3]).where({ status: 'INVALIDATED' })).toHaveLength(3);
  });
  it('退回提交人期间不能用模拟回退绕过重新提交', async () => {
    await db('sys_approval_task').insert({ business_no: 'test', node_id: 0, status: 'PENDING', assignee: 'creator', assignee_type: 'user' });
    await expect(service.mockDataChange('test')).rejects.toMatchObject({ message: expect.stringContaining('创建人重新提交') });
    expect(await db('sys_approval_task').where({ node_id: 0, status: 'PENDING' })).toHaveLength(1);
  });
  it('非法动作和无并行节点的回退不更改待办或日志', async () => {
    await db('sys_approval_chain_config').insert({ id: 1, module_id: 'Order', node_name: '审批', node_type: 'user_task', next_id: 0 }); await task(1);
    await expect(handle(1, 'CANCEL')).rejects.toMatchObject({ message: expect.stringContaining('审批动作') }); await expect(service.mockDataChange('test')).rejects.toMatchObject({ message: expect.stringContaining('没有可回退') });
    expect((await db('sys_approval_task').first()).status).toBe('PENDING'); expect(await db('sys_approval_log')).toHaveLength(0);
  });
  it('并行会签靶向回退后保留其他分支，忽略作废历史并可汇聚', async () => {
    const branches = [{ branch_id: 'a', name: 'A', approverType: 'role', roles: ['one', 'two'], approveMode: 'AND' }, { branch_id: 'b', name: 'B', approverType: 'role', roles: ['three'], approveMode: 'OR' }];
    await db('sys_approval_chain_config').insert({ id: 1, module_id: 'Order', node_name: '并行', node_type: 'parallel_group', parallel_branches: JSON.stringify(branches), next_id: 0 });
    await task(1, 'a'); await task(2, 'a'); await task(3, 'b'); await expect(service.mockDataChange('test', 'bad')).rejects.toMatchObject({ message: expect.stringContaining('分支不存在') });
    await handle(1, 'PASS'); await service.mockDataChange('test', 'a'); expect((await db('sys_approval_task').where({ id: 3 }).first()).status).toBe('PENDING');
    const pending = await db('sys_approval_task').where({ branch_id: 'a', status: 'PENDING' }); expect(pending).toHaveLength(2); await handle(3, 'PASS'); for (const t of pending) await handle(t.id, 'PASS'); expect((await db('sys_approval_instance').first()).macro_status).toBe(99);
  });
  it('配置变化不影响当前轮；退回创建人重提采用新配置并保留旧快照', async () => {
    await db('role').insert([{code:'admin'}, {code:'new_role'}]);
    await db('sys_approval_chain_config').insert([
      {id: 10, module_id:'Order', node_name:'旧一', node_type:'user_task', up_id:0, next_id:11},
      {id: 11, module_id:'Order', node_name:'旧二', node_type:'user_task', up_id:10, next_id:0},
    ]);
    const oldNodes = await db('sys_approval_chain_config').orderBy('id');
    await db('workflow_chain_snapshot').insert({business_no:'test', nodes:JSON.stringify(oldNodes)});
    const [firstLogId] = await db('sys_approval_log').insert({business_no:'test', action_type:'submit', operator:'creator'});
    await db('workflow_chain_round').insert({business_no:'test', start_log_id:firstLogId, nodes:JSON.stringify(oldNodes)});
    await db('sys_approval_task').insert({business_no:'test',node_id:10,status:'PENDING',assignee:'admin',assignee_type:'role'});
    await service.saveModuleConfig('Order', [{name:'新审核', type:'user_task', roles:['new_role'], approverType:'role', approveMode:'AND'}]);
    expect((await service.getActiveTasks('test'))[0].nodeConfig.node_name).toBe('旧一');
    let pending = await db('sys_approval_task').where({business_no:'test', status:'PENDING'}).first();
    await handle(pending.id, 'PASS');
    expect((await service.getActiveTasks('test'))[0].nodeConfig.node_name).toBe('旧二');
    pending = await db('sys_approval_task').where({business_no:'test', status:'PENDING'}).first();
    await service.handleTask('test', {taskId:pending.id,action:'REJECT',userId:'admin',targetNodeId:0});
    pending = await db('sys_approval_task').where({business_no:'test',node_id:0,status:'PENDING'}).first();
    await service.resubmit('test',{taskId:pending.id,userId:'creator'});
    const newTask=(await service.getActiveTasks('test'))[0];
    expect(newTask.nodeConfig.node_name).toBe('新审核');
    expect(newTask.assignee).toBe('new_role');
    const rounds=await db('workflow_chain_round').where({business_no:'test'}).orderBy('start_log_id');
    expect(rounds).toHaveLength(2);
    expect(JSON.parse(rounds[0].nodes).map((n:any)=>n.node_name)).toEqual(['旧一','旧二']);
    expect(JSON.parse(rounds[1].nodes).map((n:any)=>n.node_name)).toEqual(['新审核']);
    expect((await db('sys_approval_instance').first()).business_no).toBe('test');
    await handle(newTask.id,'PASS');
    expect((await db('sys_approval_instance').first()).macro_status).toBe(99);
  });
  it('无快照的旧在途流程阻止更改配置；退回创建人后可更改并重提', async () => {
    await db('role').insert({code:'admin'});
    await db('sys_approval_chain_config').insert({id:1,module_id:'Order',node_name:'旧',node_type:'user_task',up_id:0,next_id:0});
    await task(1);
    const config=[{name:'新',type:'user_task',roles:['admin']}];
    await expect(service.saveModuleConfig('Order', config)).rejects.toMatchObject({message:expect.stringContaining('缺少审批链快照')});
    await handle(1,'REJECT');
    await service.saveModuleConfig('Order',config);
    const pending=await db('sys_approval_task').where({node_id:0,status:'PENDING'}).first();
    await service.resubmit('test',{taskId:pending.id,userId:'creator'});
    expect((await service.getActiveTasks('test'))[0].nodeConfig.node_name).toBe('新');
    expect(await db('workflow_chain_round')).toHaveLength(1);
  });
  it('重提新配置损坏时事务回滚，待办和历史不变', async () => {
    await db('sys_approval_task').insert({business_no:'test',node_id:0,status:'PENDING',assignee:'creator',assignee_type:'user'});
    await db('sys_approval_chain_config').insert({id:1,module_id:'Order',node_name:'错误',node_type:'user_task',up_id:0,next_id:99});
    const pending=await db('sys_approval_task').where({node_id:0}).first();
    await expect(service.resubmit('test',{taskId:pending.id,userId:'creator'})).rejects.toMatchObject({message:expect.stringContaining('无效')});
    expect((await db('sys_approval_task').where({id:pending.id}).first()).status).toBe('PENDING');
    expect(await db('workflow_chain_snapshot')).toHaveLength(0);
    expect(await db('workflow_chain_round')).toHaveLength(0);
  });
  it('损坏快照不得回退当前配置，审批不改变待办', async () => {
    await db('sys_approval_chain_config').insert({id:1,module_id:'Order',node_name:'审批',node_type:'user_task',up_id:0,next_id:0});
    await db('workflow_chain_snapshot').insert({business_no:'test',nodes:'[]'}); await task(1);
    await expect(handle(1,'PASS')).rejects.toMatchObject({message:expect.stringContaining('快照损坏')});
    expect((await db('sys_approval_task').where({id:1}).first()).status).toBe('PENDING');
    expect(await db('sys_approval_log')).toHaveLength(0);
  });

  it('新一轮尚未到达的并行组不能借用上一轮任务触发回退', async () => {
    const branches = [{branch_id:'a',name:'A',roles:['admin'],approveMode:'OR'}];
    await db('sys_approval_chain_config').insert([
      {id:1,module_id:'Order',node_name:'前置',node_type:'user_task',up_id:0,next_id:2},
      {id:2,module_id:'Order',node_name:'并行',node_type:'parallel_group',parallel_branches:JSON.stringify(branches),up_id:1,next_id:0},
    ]);
    await db('sys_approval_task').insert({business_no:'test',node_id:2,branch_id:'a',status:'INVALIDATED'});
    await db('sys_approval_task').insert({business_no:'test',node_id:0,status:'PASS',assignee:'creator',assignee_type:'user'});
    await db('sys_approval_task').insert({business_no:'test',node_id:1,status:'PENDING',assignee:'admin',assignee_type:'role'});
    await expect(service.mockDataChange('test')).rejects.toMatchObject({message:expect.stringContaining('尚未到达')});
    expect(await db('sys_approval_task').where({node_id:1,status:'PENDING'})).toHaveLength(1);
  });

});
