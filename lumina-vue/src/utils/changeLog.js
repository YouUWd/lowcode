/**
 * 变更类型工具 (操作流水 / 节点变动共用)。
 * data_change_log 只存变更后值，故「新增 vs 修改」靠回放历史值得到 before 后判定：
 *   - field_name === 'deleted'        → 删除 (delete)
 *   - 无历史值 (before == null)        → 新增 (add)
 *   - 有历史值且发生变化               → 修改 (update)
 * 子表/中间表按值对象语义：新增行逐字段=新增、移除行=删除 (后端 logDiff 即如此记录)。
 */

export const changeTypeText = (t) => ({ add: '新增', delete: '删除', update: '修改' }[t] || '变更');

export const changeTypeClass = (t) => ({
  add: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  delete: 'bg-rose-50 text-rose-700 border-rose-200',
  update: 'bg-sky-50 text-sky-700 border-sky-200',
}[t] || 'bg-surface-container-low text-outline border-outline-variant/30');

/** 由 before / deleted 判定单条变更类型 */
export const classifyChange = (before, deleted) => {
  if (deleted) return 'delete';
  if (before === null || before === undefined) return 'add';
  return 'update';
};

/** 运行值键：主表按逻辑字段 (跨版本)，子表/中间表按 物理行+字段 */
const runningKey = (e, rootTable) =>
  e.tableName === rootTable ? `main:${e.fieldName}` : `${e.tableName}:${e.recordId}:${e.fieldName}`;

/**
 * 回放字段级日志 (按 id 升序)，为每条补充 before(上一已知值) 与 changeType。
 * 返回新数组，不改动入参；status 行同样参与 (首次置值=新增、后续=修改)。
 */
export function annotateChangeTypes(entries, rootTable) {
  const running = new Map();
  return (entries || []).map((e) => {
    const key = runningKey(e, rootTable);
    const before = running.has(key) ? running.get(key) : null;
    const deleted = e.fieldName === 'deleted';
    const after = deleted ? null : e.newValue;
    const changeType = classifyChange(before, deleted);
    running.set(key, after);
    return { ...e, before, changeType };
  });
}
