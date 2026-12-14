import knex, { Knex } from 'knex';
import { DatabaseService } from './database.service';
import { readFileSync } from 'fs';
import { join } from 'path';

describe('better-sqlite3 数据库兼容性', () => {
  let db: Knex;
  let service: DatabaseService;

  beforeEach(() => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    service = new DatabaseService(db, db);
  });
  afterEach(async () => { await db.destroy(); });

  it('执行多语句脚本并在错误后释放连接', async () => {
    await (service as any).executeRawSql(db, 'CREATE TABLE sample (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO sample VALUES (1, \'甲\');');
    expect(await db('sample').first()).toEqual({ id: 1, name: '甲' });
    await expect((service as any).executeRawSql(db, 'INVALID SQL;')).rejects.toMatchObject({ message: expect.stringContaining('syntax error') });
    expect(await db('sample').count({ count: '*' }).first()).toEqual({ count: 1 });
  });

  it('订单初始库的状态列默认等待提交，显式状态仍可用于审批流转', async () => {
    const sql = readFileSync(join(__dirname, '../../sql/init_business.sql'), 'utf8');
    await (service as any).executeRawSql(db, sql);
    const columns: any[] = await db.raw('PRAGMA table_info(orders)');
    expect(columns.find(c => c.name === 'status')).toMatchObject({ notnull: 1, dflt_value: '0' });
    const [id] = await db('orders').insert({ logical_id: 10001, order_no: 'DEFAULT-TEST' });
    expect((await db('orders').where({ id }).first()).status).toBe(0);
    await expect(db('orders').insert({ logical_id: 10002, order_no: 'NULL-TEST', status: null })).rejects.toMatchObject({ message: expect.stringContaining('NOT NULL constraint failed') });
    await db('orders').where({ id }).update({ status: 1 });
    expect((await db('orders').where({ id }).first()).status).toBe(1);
  });

  it('事务提交与异常回滚保持 Knex 语义', async () => {
    await db.schema.createTable('sample', t => { t.increments('id'); t.string('name'); });
    await db.transaction(async trx => { await trx('sample').insert({ name: '已提交' }); });
    await expect(db.transaction(async trx => {
      await trx('sample').insert({ name: '回滚' });
      throw new Error('回滚测试');
    })).rejects.toThrow('回滚测试');
    expect(await db('sample').select('name')).toEqual([{ name: '已提交' }]);
  });

  it('升级旧版订单并保留明细关联', async () => {
    await db.raw('PRAGMA foreign_keys = OFF');
    await db.raw(`CREATE TABLE orders (id INTEGER PRIMARY KEY, order_no TEXT, customer_id INTEGER,
      amount REAL, status TEXT, remark TEXT, created_at TEXT, updated_at TEXT)`);
    await db.raw(`CREATE TABLE order_items (id INTEGER PRIMARY KEY, order_id INTEGER REFERENCES orders(id))`);
    await db.raw(`CREATE TABLE table_meta (id INTEGER PRIMARY KEY, table_name TEXT)`);
    await db('orders').insert({ id: 7, order_no: 'legacy-7', customer_id: 2, amount: 42,
      status: 'draft', remark: '原始备注', created_at: '2024-01-01', updated_at: '2024-01-02' });
    await db('order_items').insert({ id: 9, order_id: 7 });
    await (service as any).ensureOrderVersioning();
    expect(await db('orders').where({ id: 7 }).first()).toMatchObject({
      id: 7, logical_id: 7, version: 1, status: 0, order_no: 'legacy-7', customer_id: 2, amount: 42, remark: '原始备注',
    });
    expect(await db('order_items').where({ id: 9 }).first()).toMatchObject({ order_id: 7 });
  });
  it('业务表逻辑身份升级幂等，新行生成 ID，克隆可继承且更新不可篡改', async () => {
    await db.raw(`CREATE TABLE datasource_meta (id INTEGER PRIMARY KEY, schema_name TEXT)`);
    await db.raw(`CREATE TABLE table_meta (id INTEGER PRIMARY KEY, datasource_id INTEGER, table_name TEXT, primary_column TEXT, is_versioned INTEGER DEFAULT 0)`);
    await db.raw(`CREATE TABLE field_meta (id INTEGER PRIMARY KEY AUTOINCREMENT, table_meta_id INTEGER, column_name TEXT, label TEXT, data_type TEXT, is_required INTEGER)`);
    await db.raw(`CREATE TABLE role (code TEXT PRIMARY KEY)`);
    await db.raw(`CREATE TABLE field_permission (field_meta_id INTEGER, role_code TEXT, perm_value INTEGER)`);
    await db.raw(`CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, parent_id INTEGER, name TEXT)`);
    await db('datasource_meta').insert({ id: 1, schema_name: 'business.db' });
    await db('table_meta').insert({ id: 1, datasource_id: 1, table_name: 'items', primary_column: 'id' });
    await db('role').insert({ code: 'admin' });
    await db('items').insert({ id: 7, parent_id: 2, name: '旧行' });
    await (service as any).ensureBusinessLogicalIds();
    await (service as any).ensureBusinessLogicalIds();
    expect(await db('items').where('id', 7).first()).toEqual({ id: 7, parent_id: 2, name: '旧行', logical_id: 7 });
    const [created] = await db('items').insert({ parent_id: 2, name: '新增' });
    expect((await db('items').where({ id: created }).first()).logical_id).toBe(created);
    const [cloned] = await db('items').insert({ parent_id: 3, name: '旧行', logical_id: 7 });
    expect((await db('items').where({ id: cloned }).first()).logical_id).toBe(7);
    let error: any = null;
    try { await db('items').where({ id: cloned }).update({ logical_id: 100 }); } catch (e) { error = e; }
    expect(String(error?.message)).toContain('logical_id is immutable');
    expect(await db('field_meta').where({ table_meta_id: 1, column_name: 'logical_id' })).toHaveLength(1);
  });

  it('版本主表初始化后自动生成首版身份并禁止篡改', async () => {
    await db.raw(`CREATE TABLE datasource_meta (id INTEGER PRIMARY KEY, schema_name TEXT)`);
    await db.raw(`CREATE TABLE table_meta (id INTEGER PRIMARY KEY, datasource_id INTEGER, table_name TEXT, primary_column TEXT, is_versioned INTEGER)`);
    await db.raw(`CREATE TABLE field_meta (id INTEGER PRIMARY KEY AUTOINCREMENT, table_meta_id INTEGER, column_name TEXT, label TEXT, data_type TEXT, is_required INTEGER)`);
    await db.raw(`CREATE TABLE role (code TEXT PRIMARY KEY)`);
    await db.raw(`CREATE TABLE field_permission (field_meta_id INTEGER, role_code TEXT, perm_value INTEGER)`);
    await db.raw(`CREATE TABLE docs (id INTEGER PRIMARY KEY AUTOINCREMENT, logical_id INTEGER, version INTEGER, status INTEGER DEFAULT 0)`);
    await db('datasource_meta').insert({ id: 1, schema_name: 'business.db' });
    await db('table_meta').insert({ id: 1, datasource_id: 1, table_name: 'docs', primary_column: 'id', is_versioned: 1 });
    await db('docs').insert({ id: 1, logical_id: 1, version: 1 });
    await (service as any).ensureBusinessLogicalIds([1]);
    const [id] = await db('docs').insert({ logical_id: 0, version: 1 });
    expect((await db('docs').where('id', id).first()).logical_id).toBe(id);
    await expect(db('docs').where('id', id).update({ logical_id: 99 })).rejects.toMatchObject({ message: expect.stringContaining('logical_id is immutable') });
    await db('docs').insert({ logical_id: 1, version: 2 });
    expect((await db('docs').where('version', 2).first()).logical_id).toBe(1);
    await expect(db('docs').insert({ logical_id: 1, version: 2 })).rejects.toMatchObject({ message: expect.stringContaining('UNIQUE constraint failed') });
    await db('docs').where('id', 1).update({ status: 1 });
    await expect(db('docs').where('version', 2).update({ status: 1 })).rejects.toMatchObject({ message: expect.stringContaining('UNIQUE constraint failed') });
  });

  it('旧日志只按明确的物理主表行迁移，无法判断的保留并隔离，重复执行幂等', async () => {
    await db.raw(`CREATE TABLE datasource_meta (id INTEGER PRIMARY KEY, schema_name TEXT)`);
    await db.raw(`CREATE TABLE table_meta (id INTEGER PRIMARY KEY, datasource_id INTEGER, table_name TEXT, is_versioned INTEGER)`);
    await db.raw(`CREATE TABLE orders (id INTEGER PRIMARY KEY, logical_id INTEGER, version INTEGER)`);
    await db.raw(`CREATE TABLE data_change_log (id INTEGER PRIMARY KEY, root_table TEXT, root_id INTEGER, table_name TEXT, record_id INTEGER, source TEXT, ref_id TEXT, op_time TEXT)`);
    await db('datasource_meta').insert({ id: 1, schema_name: 'business.db' });
    await db('table_meta').insert({ id: 1, datasource_id: 1, table_name: 'orders', is_versioned: 1 });
    await db('orders').insert([{ id: 1, logical_id: 1, version: 1 }, { id: 10, logical_id: 1, version: 2 }]);
    await db('data_change_log').insert([
      { id: 1, root_table: 'orders', root_id: 1, table_name: 'orders', record_id: 10, source: 'submit', ref_id: 'REQ-2', op_time: 't1' },
      { id: 2, root_table: 'orders', root_id: 1, table_name: 'items', record_id: 25, source: 'submit', ref_id: 'REQ-2', op_time: 't1' },
      { id: 3, root_table: 'orders', root_id: 1, table_name: 'items', record_id: 77, source: 'save', ref_id: 'UNKNOWN', op_time: 't2' },
      { id: 4, root_table: 'orders', root_id: 1, table_name: 'items', record_id: 78, source: 'save', ref_id: null, op_time: 't1' },
    ]);
    await (service as any).ensurePhysicalAuditRoots();
    await (service as any).ensurePhysicalAuditRoots();
    expect((await db('data_change_log').orderBy('id')).map(r => r.root_id)).toEqual([10, 10, 1, 1]);
    expect(await db('audit_root_unresolved').select('log_id')).toEqual([{ log_id: 3 }, { log_id: 4 }]);
  });

});
