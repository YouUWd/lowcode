<template>
  <!-- 需求①：基于 data_change_log 的操作人流水账。
       r20 以操作人分区；r22 区内再按「同一次操作 (ref_id + op_time)」分批：同批字段(含新增)合并一块，不同时间仍分开。
       r23 批次头仅显示时间 (流水账)，不再单列审批节点动作标签 (如「订单主管审批-编辑」，那属于「审批节点」日志)。
       status 视为普通字段成行展示。操作人统一取数据中心当前身份。
       r27 关联 (N:M) 链接按「标签 + 目标名称」单值展示，不再显示 tag_id / order_tags#行号 / null → 2。 -->
  <div class="space-y-4">
    <p v-if="!loading && !baselineComplete" class="text-xs text-amber-700">此历史版本缺少可信前值基线，无法推断的前值显示为未知。</p>
    <div v-if="loading" class="py-8 flex flex-col items-center gap-2 text-on-surface-variant">
      <RotateCw class="w-5 h-5 text-primary animate-spin" />
      <span class="text-xs">加载操作流水...</span>
    </div>
    <div v-else-if="!operatorGroups.length" class="py-8 text-center text-xs text-outline">暂无操作流水</div>
    <div v-else class="space-y-4">
      <p v-if="references.size" class="text-[10px] text-outline">关联名称按当前资料显示，非历史名称快照。</p>
      <!-- 操作人分区 -->
      <div v-for="g in operatorGroups" :key="g.key" class="rounded-xl border border-outline-variant/25 overflow-hidden">
        <div class="flex items-center gap-2 px-3 py-2 bg-surface-container-low border-b border-outline-variant/20">
          <span class="w-6 h-6 rounded-full bg-primary/10 text-primary flex items-center justify-center shrink-0"><User class="w-3.5 h-3.5" /></span>
          <span class="text-xs font-bold text-on-surface">{{ g.operator }}</span>
          <span class="text-[10px] text-outline">{{ g.count }} 条变更 · {{ g.batches.length }} 次操作</span>
        </div>
        <div class="p-3 space-y-3">
          <!-- 同一次操作 (批次) 的字段合并一块 -->
          <div v-for="(b, bi) in g.batches" :key="(b.refId || 'single') + '-' + bi" class="rounded-lg border border-outline-variant/20 bg-surface-container-low/40 overflow-hidden">
            <!-- 流水账：以时间 + 所属单据标识分隔同一次操作的字段，不单列审批节点动作标签 (那属于「审批节点」日志) -->
            <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 border-b border-outline-variant/15 text-[10px] text-outline font-mono flex-wrap">
              <span class="flex items-center gap-1.5">
                <Clock class="w-3 h-3 shrink-0" />
                <span>{{ fmtTime(b.opTime) }}</span>
              </span>
              <span v-if="batchDoc(b)" class="px-1.5 py-0.5 rounded bg-surface border border-outline-variant/25 text-[9px] font-semibold text-on-surface-variant">
                {{ batchDoc(b) }}
              </span>
            </div>
            <div class="p-2.5 space-y-2.5">
              <div v-for="c in b.changes" :key="c.id" class="space-y-1">
                <div class="flex items-center gap-2 text-[11px] flex-wrap">
                  <span class="px-1.5 py-0.5 rounded border text-[9px] font-bold shrink-0" :class="changeTypeClass(c.changeType)">{{ changeTypeText(c.changeType) }}</span>
                  <span class="text-on-surface-variant font-semibold" :title="fieldTitle(c)">{{ fieldText(c) }}</span>
                  <span class="text-[9px] text-outline font-mono" :title="rowChipTitle(c)">[{{ rowChip(c) }}]</span>
                </div>
                <div class="ml-4 pl-4 border-l-2 border-outline-variant/25">
                  <BeforeAfter :before="beforeVal(c)" :beforeUnknown="c.beforeUnknown" :after="afterVal(c)" :changeType="c.changeType" :masked="c.masked" :deleted="c.fieldName === 'deleted'" :single="!!relOf(c)" :name-of="snapshotName(c)" :value-of="snapshotValue(c)" />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, watch, onMounted, inject } from 'vue';
import { RotateCw, User, Clock } from 'lucide-vue-next';
import { auditApi } from '../../api/audit';
import { workflowApi } from '../../api/workflow';
import { attachAuditStatusRounds } from '../../utils/auditStatusRounds';
import { dataEngineApi } from '../../api/dataEngine';
import { appState } from '../../store/app';
import { useDocStatus } from '../../composables/useDocStatus';
import { annotateChangeTypes, changeTypeText, changeTypeClass } from '../../utils/changeLog';
import { buildRelationIndex, loadRelationNames, relationOf, relationTargetId, relationValueText } from '../../utils/relationLog';
import { buildLabelIndex, fieldLabelOf, recordContextChip, docContextChip, batchDocSummary, physicalNameOf } from '../../utils/fieldLabel';
import { buildReferenceIndex, loadReferenceNames, referenceOf, referenceValueText } from '../../utils/referenceLog';
import BeforeAfter from './BeforeAfter.vue';

const sharedReads = inject('documentLogReads', null);

const props = defineProps({
  moduleId: { type: String, required: true },
  recordId: { type: [String, Number], default: null },
  version: { type: [String, Number], default: null },
  role: { type: String, default: 'viewer' },
});

const { formatStatus } = useDocStatus(() => props.moduleId);

const loading = ref(false);
const baselineComplete = ref(true);
const operatorGroups = ref([]);
const rootTable = ref('');
const references = ref(new Map());
let loadGeneration = 0;
const relations = ref(new Map()); // 中间表 → 关联展示上下文 (标签名 / 目标名称)
const labels = ref({ fields: new Map(), tables: new Map() }); // 字段标识 / 表显示名 (元数据配置)

const load = async () => {
  const generation = ++loadGeneration;
  references.value = new Map();
  operatorGroups.value = [];
  if (!props.moduleId || props.recordId === null || props.recordId === undefined) { operatorGroups.value = []; loading.value = false; return; }
  loading.value = true;
  try {
    const [rows, meta, baseline] = await Promise.all([
      (sharedReads?.audit || auditApi).getLog(props.moduleId, props.recordId, props.role, props.version),
      (sharedReads?.data || dataEngineApi).getModuleMeta(props.moduleId).catch(() => null),
      (sharedReads?.audit || auditApi).getBaseline(props.moduleId, props.recordId, props.role, props.version),
    ]);
    if (generation !== loadGeneration) return;
    baselineComplete.value = baseline?.complete !== false;
    const list = Array.isArray(rows) ? rows : [];
    rootTable.value = list[0]?.rootTable || meta?.mainTable?.tableName || '';
    // 字段名 → 元数据配置的字段标识 (remark → 备注)，表名 → 显示名 (order_items → 订单明细)
    labels.value = buildLabelIndex(meta);
    // 关联 (N:M)：把「tag_id / order_tags#25 / 2」翻译成「标签 / 加急」，隐藏中间表物理行号
    const relIndex = buildRelationIndex(meta);
    await loadRelationNames(relIndex, (rt) => (sharedReads?.data || dataEngineApi).getRelationOptions(props.moduleId, rt, props.role));
    const refIndex = buildReferenceIndex(meta);
    await loadReferenceNames(refIndex, (table) => (sharedReads?.data || dataEngineApi).getReferenceOptions(props.moduleId, table, props.role));
    if (generation !== loadGeneration) return;
    relations.value = relIndex;
    references.value = refIndex;
    // 回放历史值，为每条变更标注类型 (新增/删除/修改) 与原值
    const annotatedBase = annotateChangeTypes(list, rootTable.value, baseline?.entries || [], baselineComplete.value)
      .map(e => relIndex.has(e.tableName) && e.fieldName !== 'deleted' ? { ...e, beforeUnknown: false, changeType: 'add' } : e);
    // 快照接口失败时仍可查看操作流水，但不得使用当前配置猜历史名称。
    const logs = annotatedBase.some(e => e.tableName === rootTable.value && e.fieldName === 'status')
      ? await (sharedReads?.workflow || workflowApi).getRecordLog(props.moduleId, props.recordId).catch(() => []) : [];
    if (generation !== loadGeneration) return;
    const annotated = attachAuditStatusRounds(annotatedBase, logs, rootTable.value);
    // 一级：以操作人分区 (operatorId 优先，其次操作人名，系统兜底)
    const opMap = new Map();
    for (const e of annotated) {
      const opKey = e.operatorId != null ? `id:${e.operatorId}` : `name:${e.operator || '系统'}`;
      if (!opMap.has(opKey)) opMap.set(opKey, { key: opKey, operator: e.operator || '系统', operatorId: e.operatorId, batches: [], batchMap: new Map(), count: 0 });
      const g = opMap.get(opKey);
      // 二级：同一次操作 = ref_id + op_time (同批字段共享 op_time)；不同时间即便同 ref_id 也分开
      const bKey = `${e.refId ?? ''}|${e.opTime ?? e.id}`;
      if (!g.batchMap.has(bKey)) {
        const b = { refId: e.refId, source: e.source, label: e.label, opTime: e.opTime, changes: [] };
        g.batchMap.set(bKey, b);
        g.batches.push(b);
      }
      g.batchMap.get(bKey).changes.push(e);
      g.count++;
    }
    // 分区按各自首条变更时间升序；组内批次/字段已按时间序
    const groups = [...opMap.values()];
    const firstKey = (g) => { const c = g.batches[0]?.changes[0]; return `${c?.opTime ?? ''}|${String(c?.id ?? 0).padStart(12, '0')}`; };
    groups.sort((a, b) => firstKey(a).localeCompare(firstKey(b)));
    groups.forEach(g => { delete g.batchMap; });
    operatorGroups.value = groups;
  } catch (e) {
    if (generation !== loadGeneration) return;
    console.warn('[AuditLog] 加载失败:', e);
    operatorGroups.value = [];
  } finally {
    if (generation === loadGeneration) loading.value = false;
  }
};

const relOf = (c) => relationOf(relations.value, c);
// 字段展示：关联链接=「标签」；其余取元数据配置的字段标识 (备注/金额/单据状态)，删除行=整行
const fieldText = (c) => {
  const rel = relOf(c);
  if (rel) return rel.label;
  return fieldLabelOf(labels.value, c);
};
// 物理列名 (表.列) 悬停可见，便于对照数据库排查
const fieldTitle = (c) => physicalNameOf(c);
// 每条变更均携带所属单据/明细行标识 (主表/关联显示单据号+版本，子表显示明细行业务摘要+行号；不再隐藏中间表行号)
const rowChip = (c) => relOf(c) ? docContextChip(labels.value, c, rootTable.value) : recordContextChip(labels.value, c, rootTable.value);
const rowChipTitle = (c) => relOf(c) ? `${rootTable.value}#${c.rootId}` : `${c.tableName}#${c.recordId}`;
const batchDoc = (b) => batchDocSummary(labels.value, b, rootTable.value);
// 被删行原值快照的列名 → 字段标识
const snapshotName = (c) => (k) => fieldLabelOf(labels.value, { tableName: c.tableName, fieldName: k });
const snapshotValue = (c) => (key, value) => {
  const ref = referenceOf(references.value, { tableName: c.tableName, fieldName: key });
  return ref ? referenceValueText(ref, value) : value;
};

// status 视为普通字段：值用规范化文案 (在途显示节点名) 提升可读性，null 仍显示 null
// 关联链接：单值 chip 展示目标名称 (移除时展示被移除的目标)，不再显示 null → 2
const beforeVal = (c) => {
  const rel = relOf(c);
  if (rel) return c.fieldName === 'deleted' ? relationValueText(rel, relationTargetId(rel, c), c.masked) : null;
  const ref = referenceOf(references.value, c);
  if (ref) return referenceValueText(ref, c.before, c.masked);
  return c.fieldName === 'status' ? (c.before == null ? null : formatStatus(c.before, c.beforeStatusNodes || [])) : c.before;
};
const afterVal = (c) => {
  const rel = relOf(c);
  if (rel) return relationValueText(rel, relationTargetId(rel, c), c.masked);
  const ref = referenceOf(references.value, c);
  if (ref) return referenceValueText(ref, c.newValue, c.masked);
  return c.fieldName === 'status' ? (c.newValue == null ? null : formatStatus(c.newValue, c.afterStatusNodes || [])) : c.newValue;
};

const fmtTime = (t) => {
  if (!t) return '';
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return String(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

watch(() => [props.moduleId, props.recordId, props.role, props.version], load);
watch(() => appState.refreshTrigger, load);
onMounted(load);
defineExpose({ reload: load });
</script>
