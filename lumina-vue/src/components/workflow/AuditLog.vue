<template>
  <!-- 需求①：基于 data_change_log 的操作人流水账。
       r20 以操作人分区；r22 区内再按「同一次操作 (ref_id + op_time)」分批：同批字段(含新增)合并一块，不同时间仍分开。
       status 视为普通字段成行展示。操作人统一取数据中心当前身份。 -->
  <div class="space-y-4">
    <div v-if="loading" class="py-8 flex flex-col items-center gap-2 text-on-surface-variant">
      <RotateCw class="w-5 h-5 text-primary animate-spin" />
      <span class="text-xs">加载操作流水...</span>
    </div>
    <div v-else-if="!operatorGroups.length" class="py-8 text-center text-xs text-outline">暂无操作流水</div>
    <div v-else class="space-y-4">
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
            <div class="flex items-center justify-between gap-2 flex-wrap px-2.5 py-1.5 border-b border-outline-variant/15">
              <span class="flex items-center gap-1.5 text-[10px]">
                <span class="px-1.5 py-0.5 rounded border font-bold" :class="sourceBadge(b.source)">{{ sourceText(b.source) }}</span>
                <span class="text-on-surface-variant font-semibold">{{ b.label || sourceText(b.source) }}</span>
              </span>
              <span class="text-[9px] text-outline font-mono">{{ fmtTime(b.opTime) }}</span>
            </div>
            <div class="p-2.5 space-y-2.5">
              <div v-for="c in b.changes" :key="c.id" class="space-y-1">
                <div class="flex items-center gap-2 text-[11px]">
                  <span class="px-1.5 py-0.5 rounded border text-[9px] font-bold shrink-0" :class="changeTypeClass(c.changeType)">{{ changeTypeText(c.changeType) }}</span>
                  <span class="text-on-surface-variant font-semibold">{{ c.fieldName === 'deleted' ? '整行' : c.fieldName }}</span>
                  <span v-if="c.tableName !== rootTable" class="text-[9px] text-outline">[{{ c.tableName }}#{{ c.recordId }}]</span>
                </div>
                <div class="ml-4 pl-4 border-l-2 border-outline-variant/25">
                  <BeforeAfter :before="beforeVal(c)" :after="afterVal(c)" :changeType="c.changeType" :masked="c.masked" :deleted="c.fieldName === 'deleted'" />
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
import { ref, watch, onMounted } from 'vue';
import { RotateCw, User } from 'lucide-vue-next';
import { auditApi } from '../../api/audit';
import { appState } from '../../store/app';
import { useDocStatus } from '../../composables/useDocStatus';
import { annotateChangeTypes, changeTypeText, changeTypeClass } from '../../utils/changeLog';
import BeforeAfter from './BeforeAfter.vue';

const props = defineProps({
  moduleId: { type: String, required: true },
  recordId: { type: [String, Number], default: null },
  role: { type: String, default: 'viewer' },
});

const { formatStatus } = useDocStatus(() => props.moduleId);

const loading = ref(false);
const operatorGroups = ref([]);
const rootTable = ref('');

const load = async () => {
  if (!props.moduleId || props.recordId === null || props.recordId === undefined) { operatorGroups.value = []; return; }
  loading.value = true;
  try {
    const rows = await auditApi.getLog(props.moduleId, props.recordId, props.role);
    const list = Array.isArray(rows) ? rows : [];
    rootTable.value = list[0]?.rootTable || '';
    // 回放历史值，为每条变更标注类型 (新增/删除/修改) 与原值
    const annotated = annotateChangeTypes(list, rootTable.value);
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
    // 分区按各自首条变更时间升序；组内批次/字段已按 id 升序
    const groups = [...opMap.values()];
    groups.sort((a, b) => (a.batches[0]?.changes[0]?.id ?? 0) - (b.batches[0]?.changes[0]?.id ?? 0));
    groups.forEach(g => { delete g.batchMap; });
    operatorGroups.value = groups;
  } catch (e) {
    console.warn('[AuditLog] 加载失败:', e);
    operatorGroups.value = [];
  } finally {
    loading.value = false;
  }
};

// status 视为普通字段：值用规范化文案 (在途显示节点名) 提升可读性，null 仍显示 null
const beforeVal = (c) => (c.fieldName === 'status' ? (c.before == null ? null : formatStatus(c.before)) : c.before);
const afterVal = (c) => (c.fieldName === 'status' ? (c.newValue == null ? null : formatStatus(c.newValue)) : c.newValue);

const sourceText = (s) => ({ save: '保存', submit: '提交审批', approval: '审批', realtime_save: '实时保存', nature_switch: '性质切换' }[s] || s || '操作');
const sourceBadge = (s) => ({ save: 'bg-slate-50 text-slate-600 border-slate-200', submit: 'bg-primary/10 text-primary border-primary/30', approval: 'bg-emerald-50 text-emerald-700 border-emerald-200' }[s] || 'bg-surface-container-low text-outline border-outline-variant/30');
const fmtTime = (t) => {
  if (!t) return '';
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return String(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

watch(() => [props.moduleId, props.recordId, props.role], load);
watch(() => appState.refreshTrigger, load);
onMounted(load);
defineExpose({ reload: load });
</script>
