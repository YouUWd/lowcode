import knex, { Knex } from 'knex';
import { WorkflowService } from './workflow.service';

describe('工作流同步任务', () => {
  let db: Knex;
  let service: WorkflowService;
  let applied: Set<string>;
  let failBeforeEffect: boolean;
  beforeEach(async () => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.raw("CREATE TABLE sys_approval_chain_config (id INTEGER PRIMARY KEY, module_id TEXT, up_id INTEGER, next_id INTEGER DEFAULT 0, node_name TEXT DEFAULT '审批', node_type TEXT DEFAULT 'user_task', role_target TEXT DEFAULT 'admin', approve_mode TEXT DEFAULT 'OR')");
    await db.raw('CREATE TABLE sys_approval_instance (business_no TEXT PRIMARY KEY, module_id TEXT, title TEXT, target_entity TEXT, target_record_id TEXT, action_type TEXT, reason TEXT, payload TEXT, baseline TEXT, macro_status INTEGER, submitter_id TEXT)');
    await db.raw('CREATE TABLE sys_approval_log (id INTEGER PRIMARY KEY AUTOINCREMENT, business_no TEXT, action_type TEXT, operator TEXT, comment TEXT, is_system INTEGER)');
    await db.raw('CREATE TABLE workflow_chain_snapshot (business_no TEXT PRIMARY KEY, nodes TEXT NOT NULL)');
    await db.raw('CREATE TABLE workflow_chain_round (business_no TEXT, start_log_id INTEGER, nodes TEXT, PRIMARY KEY(business_no,start_log_id))');
    await db.raw('CREATE TABLE workflow_sync_job (id TEXT PRIMARY KEY, business_no TEXT, kind TEXT, state TEXT, attempts INTEGER DEFAULT 0, last_error TEXT, payload TEXT, created_at TEXT, updated_at TEXT)');
    await db('sys_approval_chain_config').insert({ module_id: 'Order', up_id: 0 });
    applied = new Set(); failBeforeEffect = false;
    service = new WorkflowService(db, {} as any, { isRegistered: async () => true } as any,
      { explicitCreatorId: async () => 1, getDocumentCreator: async () => 'admin', getDocumentCreatorInfo: async () => ({ creator: 'admin', claimable: false }), validateModuleReferences: async () => {}, executeQueryPayload: async () => ({ orders: { status: 0 } }) } as any,
      { beginChange: async (_: string, __: number, id: string) => { if (failBeforeEffect) throw new Error('failure'); applied.add(id); } } as any);
    jest.spyOn(service as any, 'generateTasksForNode').mockResolvedValue(undefined);
  });
  afterEach(async () => { await db.destroy(); });

  it('只有创建人可首次提交，未知创建人或非创建人在流程事务之前拒绝', async () => {
    const engine: any = (service as any).engineService;
    await expect(service.startProcess({ moduleId: 'Order', targetEntity: 'orders', targetRecordId: '8', actionType: 'UPDATE', submitterId: 'other' })).rejects.toMatchObject({ message: expect.stringContaining('仅单据创建人') });
    expect(await db('sys_approval_instance')).toHaveLength(0); expect(await db('workflow_sync_job')).toHaveLength(0);
    jest.spyOn(engine, 'getDocumentCreatorInfo').mockResolvedValue({ creator: null, claimable: false });
    await expect(service.startProcess({ moduleId: 'Order', targetEntity: 'orders', targetRecordId: '8', actionType: 'UPDATE', submitterId: 'admin' })).rejects.toMatchObject({ message: expect.stringContaining('身份不可用') });
    expect(await db('sys_approval_instance')).toHaveLength(0);
    jest.spyOn(engine, 'explicitCreatorId').mockResolvedValue(null);
    await expect(service.startProcess({ moduleId: 'Order', actionType: 'INSERT', submitterId: 'editor' })).rejects.toMatchObject({ message: expect.stringContaining('已登记') });
  });

  it('新流程的链配置快照与实例同事务保存，后续配置变化不覆盖历史', async () => {
    const result = await service.startProcess({ moduleId: 'Order', targetEntity: 'orders', targetRecordId: '8', actionType: 'UPDATE', submitterId: 'admin' });
    const snapshot = await db('workflow_chain_snapshot').where({ business_no: result.businessNo }).first();
    expect(JSON.parse(snapshot.nodes)).toMatchObject([{ module_id: 'Order', up_id: 0 }]);
    await db('sys_approval_chain_config').update({ up_id: 99 });
    expect(JSON.parse((await db('workflow_chain_snapshot').where({ business_no: result.businessNo }).first()).nodes)[0].up_id).toBe(0);
  });

  it('业务失败后保留待恢复意图，限制重复流程和非管理员恢复', async () => {
    failBeforeEffect = true;
    await expect(service.startProcess({ moduleId: 'Order', targetEntity: 'orders', targetRecordId: '8', actionType: 'UPDATE', submitterId: 'admin' })).rejects.toMatchObject({ message: expect.stringContaining('请勿重复提交') });
    const job = await db('workflow_sync_job').first();
    expect(job).toMatchObject({ kind: 'start', state: 'pending', attempts: 1 });
    await expect(service.startProcess({ moduleId: 'Order', targetEntity: 'orders', targetRecordId: '8', actionType: 'UPDATE', submitterId: 'admin' })).rejects.toMatchObject({ message: expect.stringContaining('已有审批') });
    await expect(service.retrySync(job.business_no, 'viewer')).rejects.toMatchObject({ message: expect.stringContaining('仅管理员') });
    failBeforeEffect = false;
    await service.retrySync(job.business_no, 'admin');
    await service.retrySync(job.business_no, 'admin');
    expect((await db('workflow_sync_job').first()).state).toBe('done');
    expect(applied.size).toBe(1);
  });

  it('业务已提交但确认失败，重试不重复应用业务效果', async () => {
    await db.raw("CREATE TRIGGER ack_fault BEFORE UPDATE OF state ON workflow_sync_job WHEN NEW.state='done' BEGIN SELECT RAISE(ABORT,'ack fault'); END");
    await expect(service.startProcess({ moduleId: 'Order', targetEntity: 'orders', targetRecordId: '9', actionType: 'UPDATE', submitterId: 'admin' })).rejects.toMatchObject({ message: expect.stringContaining('请勿重复提交') });
    const job = await db('workflow_sync_job').first();
    expect(job.state).toBe('pending'); expect(applied.size).toBe(1);
    await db.raw('DROP TRIGGER ack_fault');
    await service.retrySync(job.business_no, 'admin');
    expect((await db('workflow_sync_job').first()).state).toBe('done'); expect(applied.size).toBe(1);
  });
});
