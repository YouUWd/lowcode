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
    <div v-for="flow in flows" :key="flow.key" class="space-y-3">
      <div class="flex items-center gap-2 flex-wrap">
        <GitBranch class="w-3.5 h-3.5 text-primary" />
        <span class="text-xs font-bold text-on-surface font-mono">{{ flow.isDraft ? '单据保存记录' : flow.key === 'UNMATCHED' ? '未关联的审批记录' : flow.key }}</span>
        <span v-if="flow.docChip" class="px-1.5 py-0.5 rounded bg-surface-container-low border border-outline-variant/30 text-[10px] font-semibold font-mono text-on-surface-variant">
          {{ flow.docChip }}
        </span>
        <span v-if="!flow.isDraft && flow.key !== 'UNMATCHED' && approvalFlowCount > 1" class="text-[10px] text-outline">流程 {{ flow.flowNumber }}</span>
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
import { ref, computed, watch, onMounted } from 'vue';
import { RotateCw, User, GitBranch, Send, CircleDot } from 'lucide-vue-next';
import { auditApi } from '../../api/audit';
import { workflowApi } from '../../api/workflow';
import { dataEngineApi } from '../../api/dataEngine';
import { appState } from '../../store/app';
import { useDocStatus } from '../../composables/useDocStatus';
import { changeTypeText, changeTypeClass } from '../../utils/changeLog';
import { summarizeApprovalChanges } from '../../utils/approvalSummary';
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
const approvalFlowCount = computed(() => flows.value.filter(f => !f.isDraft && f.key !== 'UNMATCHED').length);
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

    const out = summarizeApprovalChanges({ entries: list, logs, rootTable: rootTable.value, recordId: props.recordId, relationIndex: relIndex });
    let flowNumber = 0;
    flows.value = out.map(f => ({
      ...f,
      flowNumber: !f.isDraft && f.key !== 'UNMATCHED' ? ++flowNumber : null,
      docChip: f.sampleDoc ? docContextChip(labels.value, { ...f.sampleDoc, versionNo: null }, rootTable.value) : '',
    }));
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
