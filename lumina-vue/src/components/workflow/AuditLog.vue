<template>
  <div class="space-y-4">
    <div v-if="loading" class="py-8 flex flex-col items-center gap-2 text-on-surface-variant">
      <RotateCw class="w-5 h-5 text-primary animate-spin" />
      <span class="text-xs">加载操作日志...</span>
    </div>
    <div v-else-if="!batches.length" class="py-8 text-center text-xs text-outline">暂无操作日志</div>
    <div v-else class="relative border-l-2 border-outline-variant/30 pl-5 ml-2 space-y-5">
      <div v-for="(b, i) in batches" :key="b.refId || i" class="relative">
        <span class="absolute -left-[27px] top-0.5 w-3.5 h-3.5 rounded-full border-2 bg-surface" :class="dotClass(b.source)"></span>
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <span class="text-xs font-bold text-on-surface">{{ b.label || sourceText(b.source) }}</span>
          <span class="text-[10px] text-outline font-mono">{{ fmtTime(b.opTime) }}</span>
        </div>
        <div class="text-[10px] text-on-surface-variant mt-0.5">
          {{ b.operator || '系统' }}
          <span v-if="b.status !== null && b.status !== undefined" class="ml-2 px-1.5 py-0.5 rounded border text-[9px] font-bold" :class="badgeClass(b.status)">
            → {{ formatStatus(b.status) }}
          </span>
        </div>
        <!-- 字段变更明细 -->
        <div v-if="b.changes?.length" class="mt-2 space-y-1 bg-surface-container-low border border-outline-variant/20 rounded-lg p-2.5">
          <div v-for="c in b.changes" :key="c.id" class="flex items-start gap-2 text-[11px]">
            <span class="text-on-surface-variant font-medium shrink-0">{{ c.fieldName === 'deleted' ? '整行删除' : fieldLabel(c) }}</span>
            <span class="text-on-surface font-mono break-all">{{ c.fieldName === 'deleted' ? 'deleted' : fmtVal(c.newValue) }}</span>
            <span v-if="c.tableName !== rootTable" class="text-[9px] text-outline shrink-0">[{{ c.tableName }}]</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, watch, onMounted } from 'vue';
import { RotateCw } from 'lucide-vue-next';
import { auditApi } from '../../api/audit';
import { appState } from '../../store/app';
import { useDocStatus } from '../../composables/useDocStatus';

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
    const res = await auditApi.getStatusSummary(props.moduleId, props.recordId, props.role);
    batches.value = (res?.batches || []).slice().reverse(); // 最新在前
    rootTable.value = res?.rootTable || '';
  } catch (e) {
    console.warn('[AuditLog] 加载失败:', e);
    batches.value = [];
  } finally {
    loading.value = false;
  }
};

const sourceText = (s) => ({ save: '保存', submit: '提交审批', approval: '审批', realtime_save: '实时保存', nature_switch: '性质切换' }[s] || s || '操作');
const dotClass = (s) => ({ save: 'border-slate-400', submit: 'border-primary', approval: 'border-emerald-500' }[s] || 'border-outline-variant');
const fmtVal = (v) => (v === null || v === undefined || v === '' ? '—' : (typeof v === 'object' ? JSON.stringify(v) : String(v)));
const fieldLabel = (c) => c.fieldName;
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
