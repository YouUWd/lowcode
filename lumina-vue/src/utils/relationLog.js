/**
 * 关联 (N:M 多对多) 变更的友好展示工具 (操作流水 / 节点变动共用)。
 *
 * 中间表原始日志形如 field=tag_id、table=order_tags#25、value=2 —— 三者对用户都无意义
 * (外键列名 / 中间表物理行号 / 目标主键)。这里按模块元数据翻译成「标签 + 目标名称」：
 *   新增链接 → [新增] 标签  加急
 *   移除链接 → [删除] 标签  加急(删除线)
 * 目标名称取自关系右表候选项接口 (与表单勾选框同源，按角色脱敏)；取不到时回退 #id。
 * 后端 logDiff：新增链接 new_value=目标 id；移除链接 field_name='deleted' 且 new_value=被移除的目标 id。
 */

/** junctionTable → 关系展示上下文 (label / 右表 / 外键 / 名称映射) */
export function buildRelationIndex(meta) {
  const index = new Map();
  for (const rel of meta?.relations || []) {
    if (!rel?.junctionTable) continue;
    index.set(rel.junctionTable, {
      junctionTable: rel.junctionTable,
      rightTable: rel.rightTable,
      rightFk: rel.rightFk,
      rightJoinColumn: rel.rightJoinColumn || 'id',
      displayField: rel.displayField || 'name',
      // 「标签表」→「标签」：日志里作为字段名展示，去掉表后缀更贴近业务语义
      label: String(rel.rightTableLabel || rel.name || rel.rightTable).replace(/表$/, ''),
      names: new Map(),
    });
  }
  return index;
}

/** 拉取各关系右表候选项填充 id → 名称；失败不阻断日志展示 (回退 #id) */
export async function loadRelationNames(index, fetchOptions) {
  await Promise.all([...index.values()].map(async (rel) => {
    try {
      const rows = await fetchOptions(rel.rightTable);
      rel.names = new Map(
        (Array.isArray(rows) ? rows : []).map((r) => [r[rel.rightJoinColumn], r[rel.displayField]]),
      );
    } catch (e) {
      console.warn(`[relationLog] 关联候选项加载失败 [${rel.rightTable}]:`, e);
    }
  }));
  return index;
}

/** 该条变更是否属于中间表链接 (是则返回关系上下文) */
export const relationOf = (index, change) => index?.get(change?.tableName) || null;

/** 链接目标 id：新增/移除均记于 new_value；历史数据 (移除未记 id) 回退到回放出的行快照 */
export const relationTargetId = (rel, change) => {
  if (change?.newValue !== null && change?.newValue !== undefined) return change.newValue;
  const snap = change?.before;
  if (snap && typeof snap === 'object') return snap[rel.rightFk] ?? null;
  return null;
};

/** 目标展示名：脱敏优先，名称缺失回退 #id */
export const relationValueText = (rel, targetId, masked) => {
  if (masked) return '***';
  if (targetId === null || targetId === undefined) return '未知关联';
  const name = rel.names.get(targetId) ?? rel.names.get(Number(targetId)) ?? rel.names.get(String(targetId));
  return name === null || name === undefined || name === '' ? `#${targetId}` : String(name);
};
