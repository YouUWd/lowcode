/**
 * 校验并排序一轮审批使用的完整链配置。
 * 不从当前配置修补快照：无效配置必须由调用方拒绝，而不是猜测审批规则。
 */
export function validateApprovalChain(nodes: unknown, moduleId: string): any[] {
  const invalid = () => { throw new Error('审批链配置不完整或无效'); };
  if (!Array.isArray(nodes) || nodes.length === 0) return invalid();
  const byId = new Map<number, any>();
  for (const node of nodes) {
    if (!node || typeof node !== 'object' || !Number.isSafeInteger(node.id) || node.id <= 0 ||
        byId.has(node.id) || node.module_id !== moduleId || !Number.isSafeInteger(node.up_id) ||
        !Number.isSafeInteger(node.next_id) || node.up_id < 0 || node.next_id < 0 ||
        typeof node.node_name !== 'string' || !node.node_name.trim() ||
        !['user_task', 'parallel_group'].includes(node.node_type) ||
        !['OR', 'AND'].includes(node.approve_mode || 'OR')) return invalid();
    byId.set(node.id, node);
  }
  const roots = nodes.filter(n => n.up_id === 0);
  if (roots.length !== 1) return invalid();
  const ordered: any[] = [];
  const visited = new Set<number>();
  let current = roots[0];
  while (current) {
    if (visited.has(current.id)) return invalid();
    visited.add(current.id);
    ordered.push(current);
    if (current.next_id === 0) break;
    const next = byId.get(current.next_id);
    if (!next || next.up_id !== current.id) return invalid();
    current = next;
  }
  if (visited.size !== nodes.length) return invalid();
  return ordered;
}

/** 已存快照损坏与没有快照必须区分；调用方不可静默回退现行配置。 */
export function parseApprovalChainSnapshot(serialized: unknown, moduleId: string): any[] {
  if (typeof serialized !== 'string') throw new Error('审批链快照损坏');
  let parsed: unknown;
  try { parsed = JSON.parse(serialized); } catch { throw new Error('审批链快照损坏'); }
  try { return validateApprovalChain(parsed, moduleId); }
  catch { throw new Error('审批链快照损坏'); }
}
