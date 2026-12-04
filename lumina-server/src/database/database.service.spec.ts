import knex, { Knex } from 'knex';
import { DatabaseService } from './database.service';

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
});
