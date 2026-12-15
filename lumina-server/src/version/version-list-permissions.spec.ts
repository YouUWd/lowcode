import knex, { Knex } from 'knex';
import { DocumentVersionService } from './document-version.service';

describe('版本列表字段权限', () => {
  let db: Knex; let service: DocumentVersionService;
  beforeEach(async () => {
    db = knex({client:'better-sqlite3',connection:{filename:':memory:'},useNullAsDefault:true});
    await db.raw('CREATE TABLE orders (id INTEGER PRIMARY KEY, logical_id INTEGER, version INTEGER, status INTEGER, created_at TEXT, updated_at TEXT)');
    await db.raw('CREATE TABLE data_change_log (id INTEGER PRIMARY KEY, root_table TEXT, root_id INTEGER, table_name TEXT, record_id INTEGER, field_name TEXT, new_value TEXT, operator_id INTEGER, role_id INTEGER, source TEXT, ref_id TEXT, label TEXT)');
    await db.raw('CREATE TABLE audit_root_unresolved (log_id INTEGER PRIMARY KEY)');
    await db.raw('CREATE TABLE sys_user (id INTEGER PRIMARY KEY, name TEXT)');
    await db.raw('CREATE TABLE role (id INTEGER PRIMARY KEY, name TEXT)');
    await db('orders').insert({id:3,logical_id:1,version:2,status:0});
    await db('data_change_log').insert([{id:1,root_table:'orders',root_id:3,table_name:'orders',record_id:3,field_name:'visible',new_value:'"公开"'}, {id:2,root_table:'orders',root_id:3,table_name:'orders',record_id:3,field_name:'secret',new_value:'"敏感内容"'}]);
    const meta={mainTable:{tableName:'orders',fields:[{columnName:'visible',label:'名称'},{columnName:'secret',label:'敏感字段'}]}};
    const perm={getFieldPermissionsForRole:async()=>new Map(),hasReadPermission:(role:string,_t:string,c:string)=>role==='admin'||c==='visible'};
    service=new DocumentVersionService(db,db,{isVersioned:()=>true} as any,{getModuleMeta:async()=>meta} as any,{} as any,perm as any);
  });
  afterEach(async()=>{await db.destroy();});
  it('版本摘要只包含当前角色有读取权限的字段',async()=>{
    const [restricted]=await service.listVersions('Order',1,'viewer');
    expect(restricted.changeSummary).toBe('名称: 公开');
    expect(JSON.stringify(restricted)).not.toContain('敏感');
    const [admin]=await service.listVersions('Order',1,'admin');
    expect(admin.changeSummary).toContain('敏感字段: 敏感内容');
  });
});
