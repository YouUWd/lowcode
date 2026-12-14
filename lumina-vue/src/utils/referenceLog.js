/** 主表 N:1/1:1 关联字段的 ID → 当前名称，使用与表单相同的元数据和列级权限。 */
export function buildReferenceIndex(meta) {
  const index = new Map();
  const table = meta?.mainTable?.tableName;
  if (!table) return index;
  for (const join of meta.joinTables || []) {
    if (!join.sourceField || !join.targetField || !join.displayField || !join.tableName) continue;
    index.set(`${table}.${join.sourceField}`, { ...join, names: new Map() });
  }
  return index;
}

export async function loadReferenceNames(index, fetchOptions) {
  await Promise.all([...index.values()].map(async ref => {
    try {
      const rows = await fetchOptions(ref.tableName);
      for (const row of Array.isArray(rows) ? rows : []) {
        const id = row[ref.targetField], name = row[ref.displayField];
        if (id != null && id !== '***' && name != null && name !== '' && name !== '***') {
          ref.names.set(String(id), String(name));
        }
      }
    } catch (error) {
      console.warn(`[referenceLog] 关联名称加载失败 [${ref.tableName}]`, error);
    }
  }));
  return index;
}

export const referenceOf = (index, change) => index?.get(`${change?.tableName}.${change?.fieldName}`) || null;

/** 保留 null/空字符串语义；脱敏优先；不存在或无权访问目标名称时安全回退 ID。 */
export const referenceValueText = (ref, value, masked = false) => {
  if (value === null || value === undefined || value === '') return value;
  if (masked || value === '***') return '***';
  return ref.names.get(String(value)) ?? `#${value}`;
};
