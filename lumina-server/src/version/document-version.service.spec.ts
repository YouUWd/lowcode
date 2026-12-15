import knex, { Knex } from 'knex';
import { DocumentVersionService } from './document-version.service';

const meta = {
  mainTable: { tableName: 'orders', fields: [{ columnName: 'amount' }] },
  subTables: [{ tableName: 'items', foreignKey: 'order_id', fields: [
    { columnName: 'id' }, { columnName: 'order_id' }, { columnName: 'name' },
  ] }],
  relations: [],
};

describe('版本明细复制与归属', () => {
  let db: Knex;
  let service: any;
  beforeEach(async () => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.schema.createTable('orders', t => {
      t.increments('id'); t.integer('logical_id'); t.integer('version'); t.integer('status');
      t.integer('amount'); t.timestamp('created_at'); t.timestamp('updated_at');
    });
    await db.schema.createTable('items', t => { t.increments('id'); t.integer('logical_id'); t.integer('order_id'); t.string('name'); });
    await db.raw("CREATE TABLE document_creator (root_table TEXT, logical_id INTEGER, creator_user_id INTEGER, creator_source TEXT, PRIMARY KEY(root_table, logical_id))");
    await db.raw('CREATE TABLE document_deleted_version (root_table TEXT, logical_id INTEGER, version INTEGER, root_id INTEGER, status INTEGER)');
    await db('orders').insert({ id: 1, logical_id: 1, version: 1, status: 99, amount: 10 });
    await db('items').insert([{ id: 1, logical_id: 1, order_id: 1, name: '相同' }, { id: 2, logical_id: 2, order_id: 1, name: '相同' }]);
    service = new DocumentVersionService(db, db, { validateReferenceValues: jest.fn() } as any, {} as any, {} as any, {} as any);
  });
  afterEach(async () => { await db.destroy(); });

  it('虚拟创建人首次认领与业务事务一并回滚，成功后不能被其他人覆盖', async () => {
    await expect(db.transaction(async trx => { await service.claimOrVerifyCreator(trx, 'orders', 1, 11); throw new Error('失败回滚'); })).rejects.toThrow('失败回滚');
    expect(await db('document_creator')).toHaveLength(0);
    await db.transaction(trx => service.claimOrVerifyCreator(trx, 'orders', 1, 11));
    expect(await db('document_creator').first()).toMatchObject({ creator_user_id: 11, creator_source: 'virtual_claim' });
    await expect(db.transaction(trx => service.claimOrVerifyCreator(trx, 'orders', 1, 12))).rejects.toMatchObject({ message: expect.stringContaining('创建人') });
    expect((await db('document_creator').first()).creator_user_id).toBe(11);
  });

  it('克隆映射不依赖内容或顺序，删除和修改只影响副本', async () => {
    const ids = new Map();
    const newId = await db.transaction(async trx => {
      const id = await service.copyVersionRow(meta, 1, { logicalId: 1, version: 2, status: 0, childIds: ids }, trx);
      const payload = service.translateClonedChildren(meta, { items: [{ id: 2, name: '变更' }] }, ids);
      await service.applyProposal(meta, id, payload, trx);
      return id;
    });
    expect(await db('items').where('order_id', 1).orderBy('id')).toEqual([
      { id: 1, logical_id: 1, order_id: 1, name: '相同' }, { id: 2, logical_id: 2, order_id: 1, name: '相同' },
    ]);
    expect(await db('items').where('order_id', newId)).toEqual([{ id: ids.get('items').get('2'), logical_id: 2, order_id: newId, name: '变更' }]);
    const snapshot = { main: {}, subs: { items: [{ id: 1 }, { id: 2 }] }, junctions: {} };
    expect(service.alignCloneSnapshot(snapshot, ids).subs.items.map((r: any) => r.id)).toEqual([
      ids.get('items').get('1'), ids.get('items').get('2'),
    ]);
  });

  it('外来或重复明细拒绝并回滚', async () => {
    for (const items of [[{ id: 999, name: '外来' }], [{ id: 1 }, { id: 1 }]]) {
      await expect(db.transaction(trx => service.applyProposal(meta, 1, { items }, trx))).rejects.toThrow();
      expect(await db('items').where('order_id', 1).orderBy('id')).toHaveLength(2);
    }
    expect(() => service.translateClonedChildren(meta, { items: [{ id: 999 }] }, new Map())).toThrow();
  });
});
