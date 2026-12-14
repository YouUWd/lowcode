/**
 * 单据生命周期状态规范（参考 Order 模块审批链设计）。
 *
 * 状态值不变（与 workflow macro_status / 审批链节点序号对齐）：
 *   0        等待提交（可直接原地保存或退回创建人）
 *   (0, 99)  审批在途 —— 值 = 当前待办节点在审批链中的 1-based 序号
 *   99       审批完结（归档冻结）
 *   -99      取消（归档冻结，终态）
 *
 * 「规范化」体现在显示层：在途状态不再显示通用的「审批中·步骤N」，而是按审批链
 * 节点名渲染（如「订单主管审批中」「财务审核中」）。本模块为全前端唯一的状态文案/
 * 徽章来源，列表 / 版本历史 / 表单 / 审批面板统一复用，消除各处重复的 formatStatus。
 */

export const DOC_STATUS = Object.freeze({
  DRAFT: 0,
  FINALIZED: 99,
  CANCELLED: -99,
});

/** 语义色调：draft / progress / finalized / cancelled / unknown */
export const docStatusTone = (status) => {
  if (status === null || status === undefined || status === '') return 'unknown';
  const n = Number(status);
  if (Number.isNaN(n)) return 'unknown';
  if (n === DOC_STATUS.DRAFT) return 'draft';
  if (n === DOC_STATUS.FINALIZED) return 'finalized';
  if (n === DOC_STATUS.CANCELLED) return 'cancelled';
  if (n > 0 && n < DOC_STATUS.FINALIZED) return 'progress';
  return 'unknown';
};

/** 在途状态序号 N → 审批链第 N 个节点名（chainNodes 按链顺序，元素含 name）。非在途返回 null。 */
export const chainNodeName = (status, chainNodes = []) => {
  const n = Number(status);
  if (!(n > 0 && n < DOC_STATUS.FINALIZED)) return null;
  const node = Array.isArray(chainNodes) ? chainNodes[n - 1] : null;
  return node?.name || null;
};

/**
 * 状态 → 规范文案。
 * @param status 数值生命周期状态（或非数值业务串，原样返回）
 * @param chainNodes 审批链节点（按链顺序，[{ name }]），用于在途节点命名；缺省回退「审批中·步骤N」
 */
export const formatDocStatus = (status, chainNodes = []) => {
  if (status === null || status === undefined || status === '') return '—';
  const n = Number(status);
  if (Number.isNaN(n)) return String(status); // 非数值业务串原样显示
  if (n === DOC_STATUS.DRAFT) return '等待提交';
  if (n === DOC_STATUS.FINALIZED) return '审批完结';
  if (n === DOC_STATUS.CANCELLED) return '取消';
  if (n > 0 && n < DOC_STATUS.FINALIZED) {
    const name = chainNodeName(n, chainNodes);
    return name ? `${name}中` : `审批中·步骤${n}`;
  }
  return String(status);
};

/** 徽章配色（含暗色模式与边框），按语义色调统一。 */
const BADGE_CLASS = Object.freeze({
  draft: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200/50',
  progress: 'bg-amber-50 dark:bg-amber-950/20 text-amber-600 dark:text-amber-400 border border-amber-200/50',
  finalized: 'bg-emerald-50 dark:bg-emerald-950/20 text-emerald-600 dark:text-emerald-400 border border-emerald-200/50',
  cancelled: 'bg-rose-50 dark:bg-rose-950/20 text-rose-600 dark:text-rose-400 border border-rose-200/50',
  unknown: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200/50',
});

export const docStatusBadgeClass = (status) => BADGE_CLASS[docStatusTone(status)] || BADGE_CLASS.unknown;
