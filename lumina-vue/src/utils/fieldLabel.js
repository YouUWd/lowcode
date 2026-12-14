/**
 * 字段标识 / 表显示名解析 (操作流水 / 节点变动共用)。
 *
 * 日志里存的是物理列名 (remark / amount / tag_id)，展示时统一转换为元数据中配置的**字段标识**：
 *   field_meta.label      → 字段标识 (如 备注 / 金额 / 单据状态)，配置入口：ER 图模型页 → 表 Inspector → 字段「标签」
 *   table_meta.display_name → 表显示名 (meta.tableNameLabel，如 订单明细表)，配置入口：同上「显示名称」
 * 未配置时后端已回退为列名，这里再兜底一次；物理列名仍通过 title 悬停可见，便于排查。
 */

/** 由模块元数据构建 { fields: Map<'表.列', 标识>, tables: Map<表名, 显示名> } */
export function buildLabelIndex(meta) {
  const fields = new Map();
  const tables = new Map();
  const addTable = (t) => {
    if (!t?.tableName) return;
    tables.set(t.tableName, t.tableNameLabel || t.tableName);
    for (const f of t.fields || []) {
      fields.set(`${t.tableName}.${f.columnName}`, f.label || f.columnName);
    }
  };
  addTable(meta?.mainTable);
  (meta?.subTables || []).forEach(addTable);
  (meta?.joinTables || []).forEach(addTable);
  return { fields, tables };
}

/** 字段标识：deleted 行显示「整行」，其余取配置标识，缺失回退列名 */
export const fieldLabelOf = (index, change) => {
  if (change?.fieldName === 'deleted') return '整行';
  return index?.fields?.get(`${change?.tableName}.${change?.fieldName}`) || change?.fieldName || '';
};

/** 表显示名：去掉「表」后缀更贴近业务语义 (订单明细表 → 订单明细) */
export const tableLabelOf = (index, tableName) =>
  String(index?.tables?.get(tableName) || tableName || '').replace(/表$/, '');

/**
 * 变更所属单据/明细行可读标识 chip (操作流水 / 节点变动共用)：
 *   - 主表字段或关联变更：展示所属单据标识，如 `订单主 · 20240102003` -> 更自然地用模块单据名或表显示名，如 `订单 · 20240102003 · v1`
 *   - 子表/明细行变更：展示表显示名 + 业务摘要 + 行号，如 `订单明细 · 鼠标垫 #5` (无摘要时 `订单明细#5`)
 */
export const recordContextChip = (index, change, rootTable) => {
  const isMain = change?.tableName === rootTable;
  const doc = docContextChip(index, change, rootTable);
  if (isMain) return doc;
  const subTbl = tableLabelOf(index, change?.tableName);
  const sub = change?.recordLabel
    ? `${subTbl} · ${change.recordLabel} #${change.recordId}`
    : `${subTbl}#${change?.recordId ?? ''}`;
  return `${doc} · ${sub}`;
};

/** 关联 (N:M) 变更所属主单据标识 chip，如 `订单 · 20240102003 · v1` */
export const docContextChip = (index, change, rootTable) => {
  const mainTbl = tableLabelOf(index, rootTable || change?.rootTable).replace(/主$/, '');
  const id = change?.rootId ?? '';
  const identity = change?.docNo || (id !== '' ? `#${id}` : '');
  const version = change?.versionNo != null ? `v${change.versionNo}` : '';
  return [mainTbl + (identity.startsWith('#') ? identity : ''), identity.startsWith('#') ? '' : identity, version].filter(Boolean).join(' · ');
};

/** 批次级所属单据摘要 (从同批变更提取单据号 + 版本，供操作流水批次头展示) */
export const batchDocSummary = (index, batch, rootTable) => {
  const list = batch?.changes || [];
  if (!list.length) return '';
  const sample = list.find(c => c.docNo) || list[0];
  return docContextChip(index, { ...sample, versionNo: null }, rootTable);
};

/** 物理列名 (悬停提示用)：表.列 */
export const physicalNameOf = (change) => `${change?.tableName}.${change?.fieldName}`;
