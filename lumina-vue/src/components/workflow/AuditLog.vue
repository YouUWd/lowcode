<template>
  <!-- 需求①：基于 data_change_log 的操作人流水账 (字段级、按时间升序、按 ref_id 批次分组) -->
  <div class="space-y-4">
    <div v-if="loading" class="py-8 flex flex-col items-center gap-2 text-on-surface-variant">
      <RotateCw class="w-5 h-5 text-primary animate-spin" />
      <span class="text-xs">加载操作流水...</span>
    </div>
    <div v-else-if="!batches.length" class="py-8 text-center text-xs text-outline">暂无操作流水</div>
    <div v-else class="relative border-l-2 border-outline-variant/30 pl-5 ml-2 space-y-5">
      <div v-for="(b, i) in batches" :key="b.refId || i" class="relative">
        <span class="absolute -left-[27px] top-0.5 w-3.5 h-3.5 rounded-full border-2 bg-surface" :class="dotClass(b.source)"></span>
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <span class="text-xs font-bold text-on-surface flex items-center gap-1.5">
            {{ b.label || sourceText(b.source) }}
            <span class="px-1.5 py-0.5 rounded text-[9px] font-bold border" :class="sourceBadge(b.source)">{{ sourceText(b.source) }}</span>
          </span>
          <span class="text-[10px] text-outline font-mono">{{ fmtTime(b.opTime) }}</span>
        </div>
        <div class="text-[10px] text-on-surface-variant mt-0.5 flex items-center gap-2">
          <span class="flex items-center gap-1"><User class="w-3 h-3" />{{ b.operator || '系统' }}</span>
          <span v-if="b.status !== null && b.status !== undefined" class="flex items-center gap-1">
            <span class="px-1.5 py-0.5 rounded border text-[9px] font-bold" :class="changeTypeClass(b.statusType)">{{ changeTypeText(b.statusType) }}</span>
            <span class="px-1.5 py-0.5 rounded border text-[9px] font-bold" :class="badgeClass(b.status)">status <template v-if="b.statusBefore !== null && b.statusBefore !== undefined">{{ formatStatus(b.statusBefore) }} → </template>{{ formatStatus(b.status) }}</span>
          </span>
          <span class="text-outline font-mono">ref:{{ b.refId }}</span>
        </div>
        <!-- 字段级明细 (流水账每一行) -->
        <div v-if="b.changes.length" class="mt-2 space-y-1 bg-surface-container-low border border-outline-variant/20 rounded-lg p-2.5">
          <div v-for="c in b.changes" :key="c.id" class="flex items-start gap-2 text-[11px]">
            <span class="px-1.5 py-0.5 rounded border text-[9px] font-bold shrink-0" :class="changeTypeClass(c.changeType)">{{ changeTypeText(c.changeType) }}</span>
            <span class="text-on-surface-variant font-medium shrink-0">{{ c.fieldName === 'deleted' ? '整行' : c.fieldName }}</span>
            <span class="flex items-center gap-1.5 flex-wrap font-mono min-w-0">
              <span class="text-outline line-through break-all" :class="{ italic: c.masked }" title="原值">{{ fmtVal(c.before) }}</span>
              <ArrowRight class="w-3 h-3 text-primary shrink-0" />
              <span class="text-on-surface font-bold break-all" :class="{ 'italic text-outline': c.masked }" title="新值">{{ c.fieldName === 'deleted' ? '已删除' : fmtVal(c.newValue) }}</span>
            </span>
            <span v-if="c.tableName !== rootTable" class="text-[9px] text-outline shrink-0">[{{ c.tableName }}#{{ c.recordId }}]</span>
          </div>
        </div>
        <div v-else class="mt-1 text-[10px] text-outline italic">仅状态变迁，无字段变更</div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, watch, onMounted } from 'vue';
import { RotateCw, User, ArrowRight } from 'lucide-vue-next';
import { auditApi } from '../../api/audit';
import { appState } from '../../store/app';
import { useDocStatus } from '../../composables/useDocStatus';
import { annotateChangeTypes, changeTypeText, changeTypeClass } from '../../utils/changeLog';

const props = defineProps({
  moduleId: { type: String, required: true },
  recordId: { type: [String, Number], default: null },
  role: { type: String, default: 'viewer' },
});

const { formatStatus, badgeClass } = useDocStatus(() => props.moduleId);

const loading = ref(false);
const batches = ref([]);
const rootTable = ref('');

const load = async () => {
  if (!props.moduleId || props.recordId === null || props.recordId === undefined) { batches.value = []; return; }
  loading.value = true;
  try {
    const rows = await auditApi.getLog(props.moduleId, props.recordId, props.role);
    const list = Array.isArray(rows) ? rows : [];
    rootTable.value = list[0]?.rootTable || '';
    // 回放历史值，为每条变更标注类型 (新增/删除/修改)
    const annotated = annotateChangeTypes(list, rootTable.value);
    // 按 ref_id 批次分组，保持时间升序 (流水账)
    const map = new Map();
    for (const e of annotated) {
      const key = e.refId ?? `single-${e.id}`;
      if (!map.has(key)) map.set(key, { refId: e.refId, source: e.source, label: e.label, operator: e.operator, opTime: e.opTime, status: null, statusBefore: null, statusType: null, changes: [] });
      const b = map.get(key);
      if (e.fieldName === 'status') { b.status = e.newValue; b.statusBefore = e.before; b.statusType = e.changeType; }
      else b.changes.push(e);
    }
    batches.value = [...map.values()];
  } catch (e) {
    console.warn('[AuditLog] 加载失败:', e);
    batches.value = [];
  } finally {
    loading.value = false;
  }
};

const sourceText = (s) => ({ save: '保存', submit: '提交审批', approval: '审批', realtime_save: '实时保存', nature_switch: '性质切换' }[s] || s || '操作');
const sourceBadge = (s) => ({ save: 'bg-slate-50 text-slate-600 border-slate-200', submit: 'bg-primary/10 text-primary border-primary/30', approval: 'bg-emerald-50 text-emerald-700 border-emerald-200' }[s] || 'bg-surface-container-low text-outline border-outline-variant/30');
const dotClass = (s) => ({ save: 'border-slate-400', submit: 'border-primary', approval: 'border-emerald-500' }[s] || 'border-outline-variant');
const fmtVal = (v) => (v === null || v === undefined || v === '' ? '—' : (typeof v === 'object' ? JSON.stringify(v) : String(v)));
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
