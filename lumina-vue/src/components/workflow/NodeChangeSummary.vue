<template>
  <!-- 需求③：审批节点区间内的变动汇总 (当前节点数据 vs 上个节点，修改了哪些字段)
       r27 关联 (N:M) 按目标 id 归并净变更，展示「标签 + 目标名称」(本节点内加了又删则不展示)。 -->
  <div class="space-y-5">
    <p v-if="!loading && !baselineComplete" class="text-xs text-amber-700">此历史版本缺少可信前值基线，无法推断的前值显示为未知。</p>
    <div v-if="loading" class="py-8 flex flex-col items-center gap-2 text-on-surface-variant">
      <RotateCw class="w-5 h-5 text-primary animate-spin" />
      <span class="text-xs">汇总节点变动...</span>
    </div>
    <div v-else-if="loadError" class="py-8 text-center text-xs text-outline">审批日志加载失败，请重试。 <button type="button" class="text-primary underline" @click="load">重试</button></div>
    <div v-else-if="!flows.length" class="py-8 text-center text-xs text-outline">暂无审批日志</div>
    <p v-if="!loading && flows.length" class="text-[10px] text-outline">按实际审批动作顺序汇总；无法确认归属的历史变更单独显示。</p>
    <p v-if="!loading && flows.length && references.size" class="text-[10px] text-outline">关联名称按当前资料显示，非历史名称快照。</p>
    <div v-for="flow in flows" :key="flow.key" class="space-y-3">
      <div class="relative border-l-2 border-outline-variant/30 pl-5 ml-2 space-y-4">
        <ApprovalTimelineEntry v-for="node in flow.nodes" :key="node.key"
          :action="node.action" :node-name="node.action ? node.eventNodeName : node.nodeName"
          :operator="node.operator" :time="node.opTime" :comment="node.comment" :is-system="node.isSystem"
          :comment-label="node.action === 'pass' || node.action === 'reject' ? '审批意见' : '备注'" content-before-details operator-inline>
          <div class="mt-2 rounded-lg border border-outline-variant/20 bg-surface-container-low/40 px-3 py-2.5">
            <div class="text-[10px] font-bold text-on-surface-variant mb-2">变更汇总</div>
            <div v-if="!node.confirmed" class="text-[11px] text-amber-700">此动作的业务同步或历史归属无法确认，暂不推断该步骤的变更。</div>
            <div v-else-if="!node.changes.length" class="text-[11px] text-outline italic">本步骤无字段变更</div>
            <div v-else class="space-y-2.5">
              <div v-for="(c, ci) in node.changes" :key="ci" class="space-y-1">
                <div class="flex items-center gap-2 text-[11px] flex-wrap">
                  <span class="px-1.5 py-0.5 rounded border text-[9px] font-bold shrink-0" :class="changeTypeClass(c.changeType)">{{ changeTypeText(c.changeType) }}</span>
                  <span class="text-on-surface-variant font-semibold" :title="fieldTitle(c)">{{ fieldLabel(c) }}</span>
                  <span class="text-[9px] text-outline font-mono" :title="rowChipTitle(c)">[{{ rowChip(c) }}]</span>
                </div>
                <div class="ml-4 pl-4 border-l-2 border-outline-variant/25">
                  <BeforeAfter :before="beforeVal(c)" :beforeUnknown="c.beforeUnknown" :after="afterVal(c)" :changeType="c.changeType" :masked="c.masked" :deleted="c.deleted" :single="!!relOf(c)" :name-of="snapshotName(c)" :value-of="snapshotValue(c)" />
                </div>
              </div>
            </div>
          </div>
        </ApprovalTimelineEntry>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, watch, onMounted, inject } from 'vue';
import { RotateCw } from 'lucide-vue-next';
import ApprovalTimelineEntry from './ApprovalTimelineEntry.vue';
import { auditApi } from '../../api/audit';
import { workflowApi } from '../../api/workflow';
import { versionApi } from '../../api/version';
import { dataEngineApi } from '../../api/dataEngine';
import { appState } from '../../store/app';
import { changeTypeText, changeTypeClass } from '../../utils/changeLog';
import { summarizeApprovalSteps, isConfirmedUnsubmittedVersion } from '../../utils/approvalSteps';
import { buildRelationIndex, loadRelationNames, relationOf, relationValueText } from '../../utils/relationLog';
import { buildLabelIndex, fieldLabelOf, recordContextChip, docContextChip, physicalNameOf } from '../../utils/fieldLabel';
import { buildReferenceIndex, loadReferenceNames, referenceOf, referenceValueText } from '../../utils/referenceLog';
import BeforeAfter from './BeforeAfter.vue';

const sharedReads = inject('documentLogReads', null);

const props = defineProps({
  moduleId: { type: String, required: true },
  recordId: { type: [String, Number], default: null },
  version: { type: [String, Number], default: null },
  role: { type: String, default: 'viewer' },
});


const loading = ref(false);
const loadError = ref(false);
const baselineComplete = ref(true);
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
  loadError.value = false;
  baselineComplete.value = true;
  if (!props.moduleId || props.recordId === null || props.recordId === undefined) { flows.value = []; loading.value = false; return; }
  loading.value = true;
  try {
    const [rows, nodeLog, meta, baseline] = await Promise.all([
      (sharedReads?.audit || auditApi).getLog(props.moduleId, props.recordId, props.role, props.version),
      (sharedReads?.workflow || workflowApi).getRecordLog(props.moduleId, props.recordId),
      (sharedReads?.data || dataEngineApi).getModuleMeta(props.moduleId),
      (sharedReads?.audit || auditApi).getBaseline(props.moduleId, props.recordId, props.role, props.version),
    ]);
    if (generation !== loadGeneration) return;
    baselineComplete.value = baseline?.complete !== false;
    if (!Array.isArray(rows) || !Array.isArray(nodeLog)) throw new Error('审批日志数据不完整');
    const list = rows;
    const logs = nodeLog;
    rootTable.value = meta?.mainTable?.tableName || list[0]?.rootTable || '';
    // 字段标识 / 表显示名映射 (主表 + 子表 + 关联参考表)，与操作流水共用同一解析工具
    labels.value = buildLabelIndex(meta);
    // 关联 (N:M)：按「标签 + 目标名称」展示，并按目标 id (而非中间表物理行号) 归并净变更
    const relIndex = buildRelationIndex(meta);
    await loadRelationNames(relIndex, (rt) => (sharedReads?.data || dataEngineApi).getRelationOptions(props.moduleId, rt, props.role));
    const refIndex = buildReferenceIndex(meta);
    await loadReferenceNames(refIndex, (table) => (sharedReads?.data || dataEngineApi).getReferenceOptions(props.moduleId, table, props.role));
    if (generation !== loadGeneration) return;
    relations.value = relIndex;
    references.value = refIndex;

    // 仅在可能是草稿时查询版本/实例；不让非版本化模块或已提交日志依赖版本接口。
    let unsubmittedDraft = false;
    const fields = meta?.mainTable?.fields || [];
    const versioned = meta?.mainTable?.isVersioned === true || ['logical_id', 'version', 'status'].every(col => fields.some(f => f.columnName === col));
    if (versioned && list.every(e => e.source === 'save')) {
      const [versions, instances] = await Promise.all([
        (sharedReads?.version || versionApi).listVersions(props.moduleId, props.recordId, props.role),
        (sharedReads?.workflow || workflowApi).getInstances({ moduleId: props.moduleId, targetEntity: rootTable.value, targetRecordId: String(props.recordId) }),
      ]);
      if (generation !== loadGeneration) return;
      if (!Array.isArray(versions) || !Array.isArray(instances)) throw new Error('版本或流程信息不完整');
      unsubmittedDraft = isConfirmedUnsubmittedVersion({ versions, instances, logs, version: props.version });
    }
    flows.value = summarizeApprovalSteps({ entries: list, logs, baseline: baseline?.entries || [], baselineComplete: baseline?.complete !== false, rootTable: rootTable.value, recordId: props.recordId, relationIndex: relIndex, unsubmittedDraft });
  } catch (e) {
    if (generation !== loadGeneration) return;
    console.warn('[NodeChangeSummary] 加载失败:', e);
    flows.value = [];
    loadError.value = true;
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
watch(() => [props.moduleId, props.recordId, props.role, props.version], load);
watch(() => appState.refreshTrigger, load);
onMounted(load);
defineExpose({ reload: load });
</script>
