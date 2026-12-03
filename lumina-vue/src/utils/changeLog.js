/**
 * 变更类型工具 (操作流水 / 节点变动共用)。
 * data_change_log 只存变更后值，故「新增 vs 修改」靠回放历史值得到 before 后判定：
 *   - field_name === 'deleted'        → 删除 (delete)
 *   - 无历史值 (before == null)        → 新增 (add)
 *   - 有历史值且发生变化               → 修改 (update)
 * 子表按行 id 语义 (r24，后端 logDiff)：同 id 行仅记变化字段=修改、新 id 行逐字段=新增、移除的 id 行=删除；
 * 中间表按链接值语义：新增链接=新增、移除链接=删除。
 */

export const changeTypeText = (t) => ({ add: '新增', delete: '删除', update: '修改', baseline: '初始' }[t] || '变更');

export const changeTypeClass = (t) => ({
  add: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  delete: 'bg-rose-50 text-rose-700 border-rose-200',
  update: 'bg-sky-50 text-sky-700 border-sky-200',
  baseline: 'bg-slate-100 text-slate-600 border-slate-200',
}[t] || 'bg-surface-container-low text-outline border-outline-variant/30');

/**
 * 历史初始值批次 (后端 BASELINE_LABEL)：种子/历史数据在纳入审计前已有值，
 * 首次变更该字段时后端补记变更前的真实值。它是「运行值起点」，不是一次变更：
 * 操作流水以中性「初始」徽章单值展示；节点变动只用它初始化运行值，不计入变更。
 */
export const BASELINE_LABEL = '历史初始值';
export const isBaseline = (e) => e?.label === BASELINE_LABEL;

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
 * 回放字段级日志 (按 op_time 升序、同批次内按 id)，为每条补充 before(原值) 与 changeType。
 * 返回新数组，不改动入参；status 行同样参与 (首次置值=新增、后续=修改)。
 * 删除行 (field_name='deleted') 的 before 由运行值重建该行被删前的字段快照 {字段:值}，
 * 以便操作流水展示「原值 → 已删除」。
 */
export function annotateChangeTypes(entries, rootTable) {
  const running = new Map();
  return (entries || []).map((e) => {
    // 历史初始值：只作为运行值起点 (中性「初始」展示)，不参与新增/修改判定
    if (isBaseline(e)) {
      running.set(runningKey(e, rootTable), e.newValue);
      return { ...e, before: null, changeType: 'baseline' };
    }
    const deleted = e.fieldName === 'deleted';
    if (deleted) {
      // 重建被删行/单据的原值快照 (主表按 main: 前缀，子表/中间表按 表:行: 前缀)
      const prefix = e.tableName === rootTable ? 'main:' : `${e.tableName}:${e.recordId}:`;
      const snapshot = {};
      for (const [k, v] of running) {
        if (k.startsWith(prefix) && v !== null && v !== undefined) snapshot[k.slice(prefix.length)] = v;
      }
      for (const k of [...running.keys()]) if (k.startsWith(prefix)) running.delete(k);
      const before = Object.keys(snapshot).length ? snapshot : null;
      return { ...e, before, changeType: 'delete' };
    }
    const key = runningKey(e, rootTable);
    const before = running.has(key) ? running.get(key) : null;
    const changeType = classifyChange(before, false);
    running.set(key, e.newValue);
    return { ...e, before, changeType };
  });
}
