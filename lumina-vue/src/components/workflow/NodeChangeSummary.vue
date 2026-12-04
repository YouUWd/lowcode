<template>
  <!-- 需求③：审批节点区间内的变动汇总 (当前节点数据 vs 上个节点，修改了哪些字段)
       r27 关联 (N:M) 按目标 id 归并净变更，展示「标签 + 目标名称」(本节点内加了又删则不展示)。 -->
  <div class="space-y-5">
    <div v-if="loading" class="py-8 flex flex-col items-center gap-2 text-on-surface-variant">
      <RotateCw class="w-5 h-5 text-primary animate-spin" />
      <span class="text-xs">汇总节点变动...</span>
    </div>
    <div v-else-if="!flows.length" class="py-8 text-center text-xs text-outline">暂无节点变动</div>
    <p v-if="!loading && flows.length && references.size" class="text-[10px] text-outline">关联名称按当前资料显示，非历史名称快照。</p>
    <div v-for="(flow, fi) in flows" :key="flow.key" class="space-y-3">
      <div class="flex items-center gap-2 flex-wrap">
        <GitBranch class="w-3.5 h-3.5 text-primary" />
        <span class="text-xs font-bold text-on-surface font-mono">{{ flow.key === 'DRAFT' ? '草稿（未发起）' : flow.key }}</span>
        <span v-if="flow.docChip" class="px-1.5 py-0.5 rounded bg-surface-container-low border border-outline-variant/30 text-[10px] font-semibold font-mono text-on-surface-variant">
          {{ flow.docChip }}
        </span>
        <span v-if="flows.length > 1" class="text-[10px] text-outline">流程 {{ fi + 1 }}</span>
      </div>
      <!-- 每个审批节点一张卡片：本节点相对上一节点修改的字段 -->
      <div v-for="node in flow.nodes" :key="node.nodeName" class="rounded-xl border border-outline-variant/30 bg-surface-container-low/40 overflow-hidden">
        <div class="px-3.5 py-2.5 flex items-center justify-between gap-2 border-b border-outline-variant/20 bg-surface-container-low">
          <span class="text-xs font-bold text-on-surface flex items-center gap-1.5">
            <component :is="node.nodeName === '发起提交' ? Send : CircleDot" class="w-3.5 h-3.5 text-primary" />
            {{ node.nodeName }}
          </span>
          <span v-if="node.statusResult !== null && node.statusResult !== undefined" class="px-1.5 py-0.5 rounded border text-[9px] font-bold" :class="badgeClass(node.statusResult)">
            {{ formatStatus(node.statusResult) }}
          </span>
        </div>
        <div class="p-3.5">
          <div v-if="!node.changes.length" class="text-[11px] text-outline italic">本节点无字段变更（仅状态流转）</div>
          <div v-else class="space-y-2.5">
            <div v-for="(c, ci) in node.changes" :key="ci" class="space-y-1">
              <div class="flex items-center gap-2 text-[11px] flex-wrap">
                <span class="px-1.5 py-0.5 rounded border text-[9px] font-bold shrink-0" :class="changeTypeClass(c.changeType)">{{ changeTypeText(c.changeType) }}</span>
                <span class="text-on-surface-variant font-semibold" :title="fieldTitle(c)">{{ fieldLabel(c) }}</span>
                <span class="text-[9px] text-outline font-mono" :title="rowChipTitle(c)">[{{ rowChip(c) }}]</span>
              </div>
              <div class="ml-4 pl-4 border-l-2 border-outline-variant/25">
                <BeforeAfter :before="beforeVal(c)" :after="afterVal(c)" :changeType="c.changeType" :masked="c.masked" :deleted="c.deleted" :single="!!relOf(c)" :name-of="snapshotName(c)" :value-of="snapshotValue(c)" />
              </div>
            </div>
          </div>
          <div v-if="node.operator" class="mt-2.5 pt-2 border-t border-outline-variant/15 text-[10px] text-outline flex items-center gap-1">
            <User class="w-3 h-3" />{{ node.operator }} · {{ fmtTime(node.opTime) }}
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, watch, onMounted } from 'vue';
import { RotateCw, User, GitBranch, Send, CircleDot } from 'lucide-vue-next';
import { auditApi } from '../../api/audit';
import { workflowApi } from '../../api/workflow';
import { dataEngineApi } from '../../api/dataEngine';
import { appState } from '../../store/app';
import { useDocStatus } from '../../composables/useDocStatus';
import { classifyChange, changeTypeText, changeTypeClass } from '../../utils/changeLog';
import { buildRelationIndex, loadRelationNames, relationOf, relationValueText } from '../../utils/relationLog';
import { buildLabelIndex, fieldLabelOf, recordContextChip, docContextChip, physicalNameOf } from '../../utils/fieldLabel';
import { buildReferenceIndex, loadReferenceNames, referenceOf, referenceValueText } from '../../utils/referenceLog';
import BeforeAfter from './BeforeAfter.vue';

const props = defineProps({
  moduleId: { type: String, required: true },
  recordId: { type: [String, Number], default: null },
  role: { type: String, default: 'viewer' },
});

const { formatStatus, badgeClass } = useDocStatus(() => props.moduleId);

const loading = ref(false);
const flows = ref([]);
const rootTable = ref('');
const labels = ref({ fields: new Map(), tables: new Map() }); // 字段标识 / 表显示名 (元数据配置)
const references = ref(new Map());
let loadGeneration = 0;
const relations = ref(new Map()); // 中间表 → 关联展示上下文 (标签名 / 目标名称)

const load = async () => {
  const generation = ++loadGeneration;
  references.value = new Map();
  flows.value = [];
  if (!props.moduleId || props.recordId === null || props.recordId === undefined) { flows.value = []; loading.value = false; return; }
  loading.value = true;
  try {
    const [rows, nodeLog, meta] = await Promise.all([
      auditApi.getLog(props.moduleId, props.recordId, props.role),
      workflowApi.getRecordLog(props.moduleId, props.recordId),
      dataEngineApi.getModuleMeta(props.moduleId),
    ]);
    if (generation !== loadGeneration) return;
    const list = Array.isArray(rows) ? rows : [];
    const logs = Array.isArray(nodeLog) ? nodeLog : [];
    rootTable.value = meta?.mainTable?.tableName || list[0]?.rootTable || '';
    // 字段标识 / 表显示名映射 (主表 + 子表 + 关联参考表)，与操作流水共用同一解析工具
    labels.value = buildLabelIndex(meta);
    // 关联 (N:M)：按「标签 + 目标名称」展示，并按目标 id (而非中间表物理行号) 归并净变更
    const relIndex = buildRelationIndex(meta);
    await loadRelationNames(relIndex, (rt) => dataEngineApi.getRelationOptions(props.moduleId, rt, props.role));
    const refIndex = buildReferenceIndex(meta);
    await loadReferenceNames(refIndex, (table) => dataEngineApi.getReferenceOptions(props.moduleId, table, props.role));
    if (generation !== loadGeneration) return;
    relations.value = relIndex;
    references.value = refIndex;

    // ref_id → 实例 映射
    const bizSet = new Set(logs.map(l => l.businessNo));
    const logIdMap = new Map(logs.map(l => [String(l.id), l.businessNo]));
    const firstBiz = logs[0]?.businessNo || null;
    const resolveInstance = (refId) => {
      if (refId && bizSet.has(refId)) return refId;
      if (refId && /^\d+$/.test(String(refId)) && logIdMap.has(String(refId))) return logIdMap.get(String(refId));
      return firstBiz || 'DRAFT'; // SAVE-/DEL- 等归入首个流程的基线
    };
    const resolveNode = (e) => {
      if (e.source === 'save' || e.source === 'submit') return '发起提交';
      const m = /^(.*)-(编辑|通过|驳回)$/.exec(e.label || '');
      return m ? m[1] : (e.label || '审批');
    };

    // 回放字段级日志，维护运行值 (脱敏后)，按 实例→节点 聚合净变更 (首 before / 末 after)
    const running = new Map();
    const flowMap = new Map();
    const ensureNode = (flowKey, nodeName) => {
      if (!flowMap.has(flowKey)) flowMap.set(flowKey, { key: flowKey, nodes: new Map() });
      const f = flowMap.get(flowKey);
      if (!f.nodes.has(nodeName)) f.nodes.set(nodeName, { nodeName, changes: new Map(), statusResult: null, operator: null, opTime: null });
      return f.nodes.get(nodeName);
    };
    for (const e of list) {
      const flowKey = resolveInstance(e.refId);
      const nodeName = resolveNode(e);
      const node = ensureNode(flowKey, nodeName);
      node.operator = e.operator || node.operator;
      node.opTime = e.opTime || node.opTime;
      if (e.fieldName === 'status') { node.statusResult = e.newValue; continue; }
      const isMain = e.tableName === rootTable.value;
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
          rootTable: e.rootTable || rootTable.value, rootId: e.rootId ?? props.recordId,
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
            return c.masked || c.deleted || String(c.before ?? '') !== String(c.after ?? '');
          })
          .map(c => ({ ...c, changeType: classifyChange(c.before, c.deleted) }));
        nodes.push({ nodeName: n.nodeName, statusResult: n.statusResult, operator: n.operator, opTime: n.opTime, changes });
      }
      const docChip = f.sampleDoc ? docContextChip(labels.value, { ...f.sampleDoc, versionNo: null }, rootTable.value) : '';
      out.push({ key: f.key, docChip, nodes });
    }
    flows.value = out;
  } catch (e) {
    if (generation !== loadGeneration) return;
    console.warn('[NodeChangeSummary] 加载失败:', e);
    flows.value = [];
  } finally {
    if (generation === loadGeneration) loading.value = false;
  }
};

const relOf = (c) => relationOf(relations.value, c);
const fieldLabel = (c) => {
  const rel = relOf(c);
  if (rel) return rel.label; // 关联链接展示「标签」而非 tag_id
  return fieldLabelOf(labels.value, c);
};
const fieldTitle = (c) => physicalNameOf(c);
const rowChip = (c) => relOf(c) ? docContextChip(labels.value, c, rootTable.value) : recordContextChip(labels.value, c, rootTable.value);
const rowChipTitle = (c) => relOf(c) ? `${rootTable.value}#${c.rootId}` : `${c.tableName}#${c.recordId}`;
const snapshotName = (c) => (k) => fieldLabelOf(labels.value, { tableName: c.tableName, fieldName: k });
const snapshotValue = (c) => (key, value) => {
  const ref = referenceOf(references.value, { tableName: c.tableName, fieldName: key });
  return ref ? referenceValueText(ref, value) : value;
};
// 关联链接：单值 chip 展示目标名称 (移除时展示被移除的目标)
const beforeVal = (c) => {
  const rel = relOf(c);
  if (rel) return c.deleted ? relationValueText(rel, c.before, c.masked) : null;
  const ref = referenceOf(references.value, c);
  return ref ? referenceValueText(ref, c.before, c.masked) : c.before;
};
const afterVal = (c) => {
  const rel = relOf(c);
  if (rel) return relationValueText(rel, c.after ?? c.before, c.masked);
  const ref = referenceOf(references.value, c);
  return ref ? referenceValueText(ref, c.after, c.masked) : c.after;
};
const fmtTime = (t) => {
  if (!t) return '';
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return String(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

watch(() => [props.moduleId, props.recordId, props.role], load);
watch(() => appState.refreshTrigger, load);
onMounted(load);
defineExpose({ reload: load });
</script>
