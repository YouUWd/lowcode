import { classifyChange } from './changeLog.js';
import { relationOf } from './relationLog.js';

// null 与空串不同；同一文本数值的 number/string 视为相同。
const sameValue = (a, b) => a == null || b == null ? a == null && b == null : String(a) === String(b);

/** 按时间回放全量字段日志，保存与实际审批节点分别汇总。 */
export function summarizeApprovalChanges({ entries: list = [], logs = [], rootTable, recordId, relationIndex: relIndex }) {
  const resolveNode = (e) => {
    if (e.source === 'save' || e.source === 'submit') return '发起提交';
    const m = /^(.*)-(编辑|通过|驳回)$/.exec(e.label || '');
    return m ? m[1] : (e.label || '审批');
  };

  // 回放字段级日志，维护运行值 (脱敏后)，按 实例→节点 聚合净变更 (首 before / 末 after)
  const bizSet = new Set(logs.map(l => l.businessNo));
  const logIdMap = new Map(logs.map(l => [String(l.id), l.businessNo]));
  let draftNumber = 0;
  let previousWasDraft = false;
  const running = new Map();
  const flowMap = new Map();
  const ensureNode = (flowKey, nodeName, isDraft) => {
    if (!flowMap.has(flowKey)) flowMap.set(flowKey, { key: flowKey, isDraft, nodes: new Map() });
    const f = flowMap.get(flowKey);
    if (!f.nodes.has(nodeName)) f.nodes.set(nodeName, { nodeName, changes: new Map(), statusResult: null, operator: null, opTime: null });
    return f.nodes.get(nodeName);
  };
  for (const e of list) {
    const isDraft = e.source === 'save';
    if (isDraft && !previousWasDraft) draftNumber++;
    previousWasDraft = isDraft;
    const refId = e.refId == null ? '' : String(e.refId);
    // 保存记录供回放和单独展示，不并入提交节点；未知引用不猜测为首个流程。
    const flowKey = isDraft ? `DRAFT:${draftNumber}`
      : (bizSet.has(refId) ? refId : (logIdMap.get(refId) || (e.source === 'submit' && refId ? refId : 'UNMATCHED')));
    const nodeName = isDraft ? '保存' : resolveNode(e);
    const node = ensureNode(flowKey, nodeName, isDraft);
    node.operator = e.operator || node.operator;
    node.opTime = e.opTime || node.opTime;
    if (e.fieldName === 'status') { node.statusResult = e.newValue; continue; }
    const isMain = e.tableName === rootTable;
    const deleted = e.fieldName === 'deleted';
    const rel = relationOf(relIndex, e);
    // 关联链接以「目标 id」为身份：中间表每次保存全删再插，物理行号不稳定，按行号会把同一个标签拆成两条。
    // 脱敏条目目标 id 不可见 (***)，无法按目标归并，退回按物理行分列。
    const key = rel
      ? (e.masked ? `${e.tableName}:${e.recordId}:${e.fieldName}` : `${e.tableName}:link:${e.newValue}`)
      : (isMain ? `main:${e.fieldName}` : `${e.tableName}:${e.recordId}:${e.fieldName}`);
    const after = deleted ? null : e.newValue;
    let before;
    if (deleted && rel) {
      // 移除链接：原值=该目标 id (运行值优先，其次日志记录的被移除 id)
      before = running.has(key) ? running.get(key) : e.newValue;
      running.delete(key);
    } else if (deleted) {
      // 删除行：由运行值重建被删行字段快照作原值 (与操作流水 annotateChangeTypes 一致)，并清除该行运行值
      const prefix = isMain ? 'main:' : `${e.tableName}:${e.recordId}:`;
      const snap = {};
      for (const [k, v] of running) if (k.startsWith(prefix) && v !== null && v !== undefined) snap[k.slice(prefix.length)] = v;
      before = Object.keys(snap).length ? snap : null;
      for (const k of [...running.keys()]) if (k.startsWith(prefix)) running.delete(k);
    } else {
      before = running.has(key) ? running.get(key) : null;
      running.set(key, after);
    }
    const ck = rel ? key : `${e.tableName}:${e.recordId}:${e.fieldName}`;
    const fObj = flowMap.get(flowKey);
    if (fObj && (e.docNo || e.rootId != null) && !fObj.sampleDoc) {
      fObj.sampleDoc = e;
    } else if (fObj && e.docNo) {
      fObj.sampleDoc = e;
    }
    if (!node.changes.has(ck)) {
      node.changes.set(ck, {
        rootTable: e.rootTable || rootTable, rootId: e.rootId ?? recordId,
        tableName: e.tableName, recordId: e.recordId, fieldName: e.fieldName,
        recordLabel: e.recordLabel ?? null, docNo: e.docNo ?? null, versionNo: e.versionNo ?? null,
        before, after, deleted, masked: !!e.masked,
      });
    } else {
      const c = node.changes.get(ck);
      c.after = after; c.deleted = deleted; c.masked = c.masked || !!e.masked;
      if (e.recordLabel) c.recordLabel = e.recordLabel;
      if (e.docNo) c.docNo = e.docNo;
      if (e.versionNo != null) c.versionNo = e.versionNo;
    }
  }
  // 整理：丢弃净未变更 (before===after 且非脱敏)，Map → 数组保持顺序
  const out = [];
  for (const f of flowMap.values()) {
    const nodes = [];
    for (const n of f.nodes.values()) {
      const changes = [...n.changes.values()]
        .filter(c => {
          // 关联链接：本节点内加了又移除 (原值本不存在) → 净无变化，不展示
          if (relationOf(relIndex, c) && c.deleted && (c.before === null || c.before === undefined)) return false;
          return c.masked || c.deleted || !sameValue(c.before, c.after);
        })
        .map(c => ({ ...c, changeType: classifyChange(c.before, c.deleted) }));
      nodes.push({ nodeName: n.nodeName, statusResult: n.statusResult, operator: n.operator, opTime: n.opTime, changes });
    }
    out.push({ key: f.key, isDraft: f.isDraft, sampleDoc: f.sampleDoc, nodes });
  }
  return out;
}
