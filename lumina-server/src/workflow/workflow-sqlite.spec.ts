import knex from 'knex';
import { WorkflowService, WorkflowStartPayload } from './workflow.service';

describe('SQLite 流程记录 ID', () => {
  it('数字 ID 存为无小数的文本并可按单据查询', async () => {
    const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    try {
      await db.schema.createTable('sys_approval_chain_config', t => { t.increments('id'); t.string('module_id'); t.integer('up_id'); t.integer('next_id').defaultTo(0); t.string('node_name').defaultTo('审批'); t.string('node_type').defaultTo('user_task'); t.string('role_target').defaultTo('admin'); });
      await db.raw('CREATE TABLE workflow_chain_snapshot (business_no TEXT PRIMARY KEY, nodes TEXT NOT NULL)');
      await db.raw('CREATE TABLE workflow_chain_round (business_no TEXT, start_log_id INTEGER, nodes TEXT, PRIMARY KEY(business_no,start_log_id))');
      await db.raw("CREATE TABLE workflow_sync_job (id TEXT PRIMARY KEY, business_no TEXT, kind TEXT, state TEXT, attempts INTEGER DEFAULT 0, last_error TEXT, payload TEXT, created_at TEXT, updated_at TEXT)");
      await db.schema.createTable('sys_approval_instance', t => {
        t.string('business_no'); t.string('module_id'); t.string('title'); t.string('target_entity');
        t.string('target_record_id'); t.string('action_type'); t.string('reason'); t.text('payload');
        t.text('baseline'); t.integer('macro_status'); t.string('submitter_id');
      });
      await db.schema.createTable('sys_approval_log', t => {
        t.increments('id'); t.string('business_no'); t.string('action_type'); t.string('operator'); t.string('comment'); t.boolean('is_system');
      });
      await db('sys_approval_chain_config').insert({ module_id: 'Order', up_id: 0 });
      const service = new WorkflowService(db, {} as any, { isRegistered: async () => true } as any,
        { explicitCreatorId: async () => 1, getDocumentCreator: async () => 'admin', getDocumentCreatorInfo: async () => ({ creator: 'admin', claimable: false }), validateModuleReferences: async () => {}, executeQueryPayload: async () => ({ orders: { status: 0 } }) } as any,
        { beginChange: async () => {} } as any);
      jest.spyOn(service as any, 'generateTasksForNode').mockResolvedValue(undefined);
      const result = await service.startProcess({ moduleId: 'Order', targetEntity: 'orders', targetRecordId: 110,
        actionType: 'UPDATE', submitterId: 'admin' } as unknown as WorkflowStartPayload);
      expect(await db('sys_approval_instance').where({ target_record_id: '110' }).first()).toMatchObject({ business_no: result.businessNo });
    } finally { await db.destroy(); }
  });
});
