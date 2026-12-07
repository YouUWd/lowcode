// 仅只读评估。参数可指定业务库、配置库，默认使用当前目录 data/。
const Database = require('better-sqlite3');
const path = require('path');
const business = new Database(process.argv[2] || path.join('data', 'business.db'), { readonly: true, fileMustExist: true });
const config = new Database(process.argv[3] || path.join('data', 'config.db'), { readonly: true, fileMustExist: true });
const columns = (db, table) => db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all().map(x => x.name);
const markerTable = business.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='lumina_migrations'").get();
if (markerTable && business.prepare("SELECT 1 FROM lumina_migrations WHERE name = 'audit_physical_root_v1'").get()) {
  console.log('物理根 ID 迁移标记已存在；旧语义评估不适用于已迁移的日志。');
  business.close(); config.close(); process.exit(0);
}
const tables = config.prepare('SELECT * FROM table_meta').all();
const fieldStmt = config.prepare('SELECT column_name FROM field_meta WHERE table_meta_id = ?');
const isVersioned = t => t.is_versioned === 1 || (t.is_versioned === undefined && ['logical_id', 'version'].every(c => fieldStmt.all(t.id).some(f => f.column_name === c)));
const source = config.prepare('SELECT schema_name FROM datasource_meta WHERE id = ?');
const names = new Set(tables.filter(t => source.get(t.datasource_id)?.schema_name === 'business.db' && isVersioned(t)).map(t => t.table_name));
const grouped = new Map();
for (const row of business.prepare('SELECT id,root_table,root_id,table_name,record_id,source,ref_id,op_time FROM data_change_log ORDER BY id').iterate()) {
  if (!names.has(row.root_table)) continue;
  const batch = row.ref_id != null && row.ref_id !== '' ? `ref:${row.ref_id}:time:${row.op_time}` : `row:${row.id}`;
  const key = JSON.stringify([row.root_table, row.root_id, row.source, batch]);
  if (!grouped.has(key)) grouped.set(key, []);
  grouped.get(key).push(row);
}
let unchanged = 0, changed = 0, unresolved = 0;
for (const group of grouped.values()) {
  const row = group[0], table = row.root_table;
  const cols = columns(business, table);
  if (!cols.includes('id')) { unresolved += group.length; continue; }
  const identity = cols.includes('logical_id') ? 'logical_id' : 'id';
  const versions = business.prepare(`SELECT id FROM "${table.replaceAll('"','""')}" WHERE "${identity}" = ?`).all(row.root_id);
  const valid = new Set(versions.map(x => String(x.id)));
  const evidence = new Set(group.filter(x => x.table_name === table && valid.has(String(x.record_id))).map(x => String(x.record_id)));
  if (evidence.size !== 1) { unresolved += group.length; continue; }
  const id = [...evidence][0];
  if (String(row.root_id) === id) unchanged += group.length; else changed += group.length;
}
console.log(JSON.stringify({ versionedTables: [...names], reliablyUnchanged: unchanged, reliablyChanged: changed, unresolved, note: '只读估算；不含缺失血缘的推断；迁移后不可归属日志保持原记录并隔离。先备份并检查各数据源。' }, null, 2));
business.close(); config.close();
