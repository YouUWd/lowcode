import knex, { Knex } from 'knex';
import { EngineService } from './engine.service';

const meta = {
  mainTable: { tableName: 'orders' },
  joinTables: [{ tableName: 'customers', sourceField: 'customer_id', targetField: 'id', displayField: 'name', fields: [
    {columnName:'id'}, {columnName:'name'}, {columnName:'secret'},
  ] }],
};
describe('主表关联选择', () => {
  let db: Knex;
  let service: EngineService;
  const readable = new Set(['orders.customer_id', 'customers.id', 'customers.name']);
  beforeAll(async () => {
    db = knex({client:'better-sqlite3',connection:{filename:':memory:'},useNullAsDefault:true});
    await db.schema.createTable('customers', t => { t.integer('id').primary(); t.string('name'); t.string('secret'); });
    await db('customers').insert([{id:1,name:'客户甲',secret:'hidden'},{id:2,name:'客户乙',secret:'hidden2'}]);
    const permissions = {getFieldPermissionsForRole: async () => new Map(), hasReadPermission: (_r: string,t: string,c: string) => readable.has(`${t}.${c}`)};
    const modules = { getModuleMeta: async () => meta };
    service = new EngineService(db, db, permissions as any, modules as any, {} as any);
  });
  afterAll(async () => { await db.destroy(); });
  it('按字段权限返回选项和参考数据', async () => {
    expect(await service.getReferenceOptions('Order','customers','editor')).toEqual([
      {id:1,name:'客户甲',secret:'***'}, {id:2,name:'客户乙',secret:'***'},
    ]);
  });
  it('显示列无读权限不泄露候选项', async () => {
    readable.delete('customers.name');
    try { expect(await service.getReferenceOptions('Order','customers','viewer')).toEqual([]); }
    finally { readable.add('customers.name'); }
  });
  it('只允许配置内的关联表', async () => {
    await expect(service.getReferenceOptions('Order','orders','editor')).rejects.toThrow();
  });
  it('允许合法键和清空，拒绝不存在的键', async () => {
    await expect(service.validateReferenceValues(meta,{customer_id:1})).resolves.toBeUndefined();
    await expect(service.validateReferenceValues(meta,{customer_id:null})).resolves.toBeUndefined();
    await expect(service.validateReferenceValues(meta,{customer_id:999})).rejects.toThrow();
  });
});
