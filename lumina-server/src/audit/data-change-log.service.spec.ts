import knex, { Knex } from 'knex';
import { DataChangeLogService } from './data-change-log.service';

describe('版本日志物理 root_id', () => {
  let db: Knex;
  let service: DataChangeLogService;
  const meta: any = {
    id: 'Order', mainTable: { tableName: 'orders', isVersioned: true, fields: [{ columnName: 'amount' }] },
    subTables: [{ tableName: 'items', foreignKey: 'order_id', fields: [{ columnName: 'id' }, { columnName: 'order_id' }, { columnName: 'logical_id' }, { columnName: 'qty' }] }], relations: [],
  };
  beforeEach(async () => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.raw('CREATE TABLE orders (id INTEGER PRIMARY KEY, logical_id INTEGER, version INTEGER, status INTEGER, amount INTEGER)');
    await db.raw('CREATE TABLE items (id INTEGER PRIMARY KEY, logical_id INTEGER, order_id INTEGER, qty INTEGER)');
    await db.raw('CREATE TABLE data_change_log (id INTEGER PRIMARY KEY AUTOINCREMENT, module_code TEXT, root_table TEXT, root_id INTEGER, table_name TEXT, record_id INTEGER, field_name TEXT, new_value TEXT, operator_id INTEGER, mock_user_id INTEGER, role_id INTEGER, source TEXT, ref_id TEXT, label TEXT, op_time TEXT)');
    await db.raw('CREATE TABLE audit_root_unresolved (log_id INTEGER PRIMARY KEY, reason TEXT)');
    await db.raw('CREATE TABLE document_version_baseline (root_table TEXT, root_id INTEGER, snapshot TEXT)');
    await db.raw('CREATE TABLE document_deleted_version (root_table TEXT, logical_id INTEGER, version INTEGER, root_id INTEGER, status INTEGER)');
    await db.raw('CREATE TABLE sys_user (id INTEGER PRIMARY KEY, code TEXT, name TEXT)');
    await db.raw('CREATE TABLE role (id INTEGER PRIMARY KEY, code TEXT, name TEXT)');
    await db('orders').insert([{ id: 1, logical_id: 1, version: 1, status: 99, amount: 30 }, { id: 2, logical_id: 1, version: 2, status: 1, amount: 40 }]);
    const modules: any = { getModuleMeta: async () => meta };
    const permissions: any = { getFieldPermissionsForRole: async () => new Map(), hasReadPermission: () => true };
    service = new DataChangeLogService(db, db, modules, permissions);
  });
  afterEach(async () => { await db.destroy(); });

  it('变更、状态、删除写各自物理 root_id，默认查询当前版本', async () => {
    const before = { main: { amount: 30 }, subs: { items: [{ id: 5, logical_id: 5, qty: 1 }] }, junctions: {} };
    const after = { main: { amount: 40 }, subs: { items: [{ id: 8, logical_id: 5, qty: 2 }] }, junctions: {} };
    await service.logDiff(meta, 1, before, after, 2, { source: 'submit', refId: 'REQ' });
    await service.logStatus(meta, 1, 2, 1, { source: 'submit', refId: 'REQ' });
    await service.logDelete(meta, 1, [1, 2], { source: 'save' });
    const rows = await db('data_change_log').orderBy('id');
    expect(rows.map(r => r.root_id)).toEqual([2, 2, 2, 1, 2]);
    expect(rows.filter(r => r.table_name === 'items').map(r => [r.record_id, r.field_name, r.new_value])).toEqual([[8, 'qty', '2']]);
    expect((await service.getChangeLog('Order', 1, 'admin', 1)).map(r => r.rootId)).toEqual([1]);
    expect((await service.getChangeLog('Order', 1, 'admin')).map(r => r.rootId)).toEqual([2, 2, 2, 2]);
    await expect(service.getChangeLog('Order', 2, 'admin')).rejects.toThrow('单据不存在');
  });
  it('版本缺少历史基线时不将未知伪装成空值', async () => {
    expect(await service.getVersionBaseline('Order', 1, 'admin', 1)).toEqual({ entries: [], complete: true });
    expect(await service.getVersionBaseline('Order', 1, 'admin', 2)).toEqual({ entries: [], complete: false });
  });

  it('已删除版本以墓碑解析物理根，不混入其他单据', async () => {
    await service.logStatus(meta, 1, 1, 99, { source: 'submit' });
    await service.logStatus(meta, 1, 2, 1, { source: 'submit' });
    await db('document_deleted_version').insert([
      { root_table: 'orders', logical_id: 1, version: 1, root_id: 1, status: 99 },
      { root_table: 'orders', logical_id: 1, version: 2, root_id: 2, status: 1 },
    ]);
    await db('orders').where('logical_id', 1).delete();
    expect((await service.getChangeLog('Order', 1, 'admin', 1)).map(r => r.rootId)).toEqual([1]);
    expect((await service.getChangeLog('Order', 1, 'admin', 2)).map(r => r.rootId)).toEqual([2]);
    await expect(service.getChangeLog('Order', 2, 'admin')).rejects.toThrow('单据不存在');
  });

});
