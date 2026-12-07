/**
 * 状态变更只通过审计行的 submit 流程号或 approval 日志 ID 关联轮次，
 * 绝不按时间、当前配置或同名节点推断。前值使用上一条状态记录的轮次。
 */
export function attachAuditStatusRounds(entries, logs, rootTable) {
  const events = Array.isArray(logs) ? logs : [];
  const byId = new Map();
  const submits = new Map();
  for (const event of events) {
    if (event?.id == null || !event.businessNo) continue;
    const id = String(event.id);
    byId.set(id, byId.has(id) ? null : event);
    if (event.action === 'submit') {
      const key = String(event.businessNo);
      submits.set(key, submits.has(key) ? null : event);
    }
  }
  const nodesFor = e => {
    if (e.refId == null) return null;
    const event = e.source === 'submit' ? submits.get(String(e.refId))
      : e.source === 'approval' ? byId.get(String(e.refId)) : null;
    if (!event || !['submit', 'resubmit', 'pass', 'reject'].includes(event.action)) return null;
    if (e.source === 'approval' && event.action === 'submit') return null;
    return Array.isArray(event.roundNodes) && event.roundNodes.length && event.roundNodes.every(n => typeof n?.name === 'string' && n.name.trim()) ? event.roundNodes : null;
  };
  let previous = null;
  return entries.map(e => {
    if (e.tableName !== rootTable || e.fieldName !== 'status' || e.rootId == null || String(e.recordId) !== String(e.rootId)) return e;
    const afterNodes = nodesFor(e);
    const beforeNodes = previous && String(previous.rootId) === String(e.rootId) && !e.beforeUnknown && String(previous.newValue) === String(e.before)
      ? previous.afterNodes : null;
    previous = { rootId: e.rootId, newValue: e.newValue, afterNodes };
    return { ...e, beforeStatusNodes: beforeNodes, afterStatusNodes: afterNodes };
  });
}
