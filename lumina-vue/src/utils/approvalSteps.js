import { summarizeApprovalChanges } from './approvalSummary.js';

/** 仅在版本及流程均可核实的情况下认定当前版本尚未提交。 */
export function isConfirmedUnsubmittedVersion({ versions, instances, logs, version }) {
  if (!Array.isArray(versions) || !Array.isArray(instances) || !Array.isArray(logs)) return false;
  const matches = version == null ? versions.filter(v => v.isCurrent === true)
    : versions.filter(v => String(v.versionNo) === String(version));
  if (matches.length !== 1) return false;
  const current = matches[0];
  if (current.isCurrent !== true || current.status == null || current.status === '' || Number(current.status) !== 0 || current.businessNo || current.businessNoAmbiguous) return false;
  if (instances.some(i => Number(i.macroStatus) === 1 || !i.businessNo)) return false;
  const otherRefs = versions.filter(v => v !== current && !v.businessNoAmbiguous && v.businessNo).map(v => String(v.businessNo));
  const known = new Set(otherRefs);
  if (known.size !== otherRefs.length || instances.some(i => !known.has(String(i.businessNo)))) return false;
  const instanceRefs = new Set(instances.map(i => String(i.businessNo)));
  return logs.every(l => l.businessNo && instanceRefs.has(String(l.businessNo)));
}

/**
 * 以业务审计中的状态行作为动作边界，按物理版本重放字段变化。
 * 配置库动作时间只有秒精度且业务回写可延迟，不能仅按时间或节点名称猜测归属。
 */
export function summarizeApprovalSteps({ entries = [], logs = [], baseline = [], baselineComplete = true, rootTable, recordId, relationIndex, unsubmittedDraft = false }) {
  const rows = [...entries];
  // 审计 id 是业务库写入顺序；没有 id 的旧测试/数据保留原顺序。
  if (rows.every(e => Number.isSafeInteger(Number(e.id)) && e.id != null)) rows.sort((a, b) => Number(a.id) - Number(b.id));
  const isMain = e => e.tableName === rootTable && e.rootId != null && String(e.recordId) === String(e.rootId);
  const refs = [...new Set(rows.filter(e => isMain(e) && e.source === 'submit' && e.refId).map(e => String(e.refId)))];
  // 已确认尚未提交的当前版本：保存只属于操作流水，不产生审批日志。
  // 保存审计本身不变，首次提交后仍参与提交步骤的净变更汇总。
  if (unsubmittedDraft && !refs.length && rows.every(e => e.source === 'save')) return [];
  const businessNo = refs.length === 1 ? refs[0] : null;
  const events = businessNo ? logs.filter(l => String(l.businessNo) === businessNo && ['submit', 'resubmit', 'pass', 'reject'].includes(l.action)) : [];
  // API 按审批日志 id 排序；id 是配置库事务顺序，不依赖时区/秒级时间。
  if (events.every(e => Number.isSafeInteger(Number(e.id)) && e.id != null)) events.sort((a, b) => Number(a.id) - Number(b.id));
  const associated = events.length > 0 && events[0].action === 'submit' && events.filter(e => e.action === 'submit').length === 1;
  const actualEvents = associated ? events : [];
  const anchors = actualEvents.map(event => {
    const indices = [];
    rows.forEach((e, i) => {
      if (!isMain(e) || e.fieldName !== 'status') return;
      const matches = event.action === 'submit'
        ? e.source === 'submit' && String(e.refId) === businessNo
        : e.source === 'approval' && String(e.refId) === String(event.id);
      if (matches) indices.push(i);
    });
    return indices.length === 1 ? indices[0] : null;
  });
  let previousAnchor = -1;
  let invalidOrder = false;
  for (const anchor of anchors) if (anchor !== null) {
    if (anchor <= previousAnchor) invalidOrder = true;
    previousAnchor = anchor;
  }
  if (invalidOrder) anchors.fill(null);

  const assignments = rows.map(() => null);
  const steps = actualEvents.map((event, i) => ({
    key: `action:${event.id}`, nodeName: event.action === 'submit' ? '提交' : event.action === 'resubmit' ? '重新提交' : (event.nodeName || '节点未知'),
    action: event.action, eventNodeName: event.nodeName, operator: event.operator, opTime: event.time, comment: event.comment, isSystem: !!event.isSystem,
    confirmed: anchors[i] !== null && (i === 0 || (anchors[i - 1] !== null && anchors[i - 1] < anchors[i])), changes: [], statusResult: null,
  }));
  steps.forEach((step, i) => {
    if (!step.confirmed) return;
    const from = i === 0 ? 0 : anchors[i - 1] + 1;
    for (let j = from; j <= anchors[i]; j++) {
      const e = rows[j];
      const allowed = i === 0
        ? e.source === 'save' || (e.source === 'submit' && String(e.refId) === businessNo)
        : e.source === 'approval' && (String(e.refId) === businessNo || String(e.refId) === String(actualEvents[i].id));
      if (allowed) assignments[j] = step.key;
    }
  });

  const lastAnchor = anchors.length ? anchors[anchors.length - 1] : null;
  const pendingKey = '__pending';
  const unknownKey = '__unknown';
  rows.forEach((e, i) => {
    if (assignments[i]) return;
    const pending = associated && lastAnchor !== null && i > lastAnchor && e.source === 'approval' && String(e.refId) === businessNo;
    assignments[i] = pending ? pendingKey : unknownKey;
  });

  // 借用已有按审计顺序回放/净变更逻辑，将每个动作分配独立聚合键。
  // 仅重写本地副本的分组键，不改审计内容或数据库。
  const replay = rows.map((e, i) => ({ ...e, source: 'submit', refId: assignments[i] }));
  const summarized = summarizeApprovalChanges({ entries: replay, logs: [], baseline, baselineComplete, rootTable, recordId, relationIndex });
  const byKey = new Map(summarized.map(f => [f.key, f]));
  for (const step of steps) {
    const node = byKey.get(step.key)?.nodes[0];
    if (node) { step.changes = node.changes; step.statusResult = node.statusResult; }
  }
  for (const [key, label] of [[pendingKey, '尚未办理的修改'], [unknownKey, '归属未知的修改']]) {
    const node = byKey.get(key)?.nodes[0];
    if (node && node.changes.length) steps.push({ key, nodeName: label, action: null, confirmed: true, changes: node.changes, statusResult: null });
  }
  if (!steps.length) return [];
  return [{ key: associated ? businessNo : 'UNMATCHED', isDraft: false, nodes: steps, sampleDoc: rows.find(e => e.docNo || e.rootId != null) }];
}
