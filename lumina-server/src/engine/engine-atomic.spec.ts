import knex, { Knex } from 'knex';
import { EngineService } from './engine.service';
import { DataChangeLogService } from '../audit/data-change-log.service';

describe('业务数据与审计同事务', () => {
  let business: Knex, config: Knex, engine: EngineService, audit: DataChangeLogService;
  const meta: any = { id: 'Order', mainTable: { tableName: 'orders', isVersioned: true, fields: [{ columnName: 'amount' }] }, subTables: [], relations: [] };
  beforeEach(async () => {
    business = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    config = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await business.raw('CREATE TABLE orders (id INTEGER PRIMARY KEY AUTOINCREMENT, logical_id INTEGER, version INTEGER, status INTEGER, amount INTEGER, created_at TEXT, updated_at TEXT)');
    await business.raw('CREATE TABLE data_change_log (id INTEGER PRIMARY KEY AUTOINCREMENT, module_code TEXT, root_table TEXT, root_id INTEGER, table_name TEXT, record_id INTEGER, field_name TEXT, new_value TEXT, operator_id INTEGER, mock_user_id INTEGER, role_id INTEGER, source TEXT, ref_id TEXT, label TEXT, op_time TEXT)');
    await business.raw('CREATE TABLE document_creator (root_table TEXT, logical_id INTEGER, creator_user_id INTEGER, creator_source TEXT, PRIMARY KEY (root_table, logical_id))');
    await business.raw('CREATE TABLE document_deleted_version (root_table TEXT, logical_id INTEGER, version INTEGER, root_id INTEGER, status INTEGER)');
    await business.raw('CREATE TABLE audit_root_unresolved (log_id INTEGER PRIMARY KEY, reason TEXT)');
    await config.raw('CREATE TABLE sys_user (id INTEGER PRIMARY KEY, code TEXT, role_code TEXT, name TEXT)');
    await config.raw('CREATE TABLE role (id INTEGER PRIMARY KEY, code TEXT, name TEXT)');
    await config.raw('CREATE TABLE sys_approval_instance (business_no TEXT, module_id TEXT, target_record_id TEXT, macro_status INTEGER)');
    await config.raw('CREATE TABLE workflow_sync_job (id TEXT, business_no TEXT, state TEXT)');
    await config('sys_user').insert({ id: 1, code: 'admin', role_code: 'admin', name: '管理员' });
    await config('role').insert({ id: 1, code: 'admin', name: '管理员' });
    await business('orders').insert({ id: 1, logical_id: 1, version: 1, status: 0, amount: 10 });
    const modules: any = { getModuleMeta: async () => meta };
    const permissions: any = { getFieldPermissionsForRole: async () => new Map(), hasWritePermission: () => true, hasReadPermission: () => true };
    audit = new DataChangeLogService(business, config, modules, permissions);
    engine = new EngineService(business, config, permissions, modules, audit);
  });
  afterEach(async () => { await business.destroy(); await config.destroy(); });

  it('保存审计失败则主表回滚；成功时物理根正确', async () => {
    await business.raw("CREATE TRIGGER fail_audit BEFORE INSERT ON data_change_log BEGIN SELECT RAISE(ABORT, 'audit failure'); END");
    await expect(engine.saveModuleRecord('Order', { orders: { id: 1, amount: 20 } }, 'admin')).rejects.toMatchObject({ message: expect.stringContaining('audit failure') });
    expect((await business('orders').where('id', 1).first()).amount).toBe(10);
    await business.raw('DROP TRIGGER fail_audit');
    await engine.saveModuleRecord('Order', { orders: { id: 1, amount: 20 } }, 'admin');
    expect((await business('orders').where('id', 1).first()).amount).toBe(20);
    expect((await business('data_change_log').first()).root_id).toBe(1);
  });

  it('新建在同一事务内记录明确创建人，审计失败不留下创建人或单据', async () => {
    await business.raw("CREATE TRIGGER fail_audit BEFORE INSERT ON data_change_log BEGIN SELECT RAISE(ABORT, 'audit failure'); END");
    await expect(engine.saveModuleRecord('Order', { orders: { amount: 13 } }, 'admin', 'admin')).rejects.toMatchObject({ message: expect.stringContaining('audit failure') });
    expect(await business('document_creator')).toHaveLength(0); expect(await business('orders')).toHaveLength(1);
    await business.raw('DROP TRIGGER fail_audit');
    const id = await engine.saveModuleRecord('Order', { orders: { amount: 13 } }, 'admin', 'admin');
    expect(await business('orders').where({ id }).first()).toMatchObject({ logical_id: id, version: 1, status: 0 });
    expect(await business('document_creator').where({ root_table: 'orders', logical_id: id }).first()).toMatchObject({ creator_user_id: 1 });
    expect(await engine.getDocumentCreator('Order', id)).toBe('admin');
  });

  it('删除审计失败同时回滚业务行和墓碑；成功后日志仍可查', async () => {
    await business.raw("CREATE TRIGGER fail_audit BEFORE INSERT ON data_change_log BEGIN SELECT RAISE(ABORT, 'audit failure'); END");
    await expect(engine.deleteModuleRecord('Order', 1)).rejects.toMatchObject({ message: expect.stringContaining('audit failure') });
    expect(await business('orders')).toHaveLength(1);
    expect(await business('document_deleted_version')).toHaveLength(0);
    await business.raw('DROP TRIGGER fail_audit');
    await engine.deleteModuleRecord('Order', 1);
    expect(await business('orders')).toHaveLength(0);
    expect(await business('document_deleted_version')).toHaveLength(1);
    expect((await audit.getChangeLog('Order', 1, 'admin', 1)).map(r => [r.rootId, r.fieldName])).toEqual([[1, 'deleted']]);
  });
});
