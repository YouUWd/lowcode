<template>
  <!-- 需求①：基于 data_change_log 的操作人流水账。r20：以操作人分区，每个字段变更(含 status)都归到其操作人名下，组内按时间升序 -->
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
          <span class="text-[10px] text-outline">{{ g.changes.length }} 条变更</span>
        </div>
        <!-- 该操作人的字段变更 (时间升序，status 视为普通字段) -->
        <div class="p-3 space-y-3">
          <div v-for="c in g.changes" :key="c.id" class="space-y-1">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <div class="flex items-center gap-2 text-[11px]">
                <span class="px-1.5 py-0.5 rounded border text-[9px] font-bold shrink-0" :class="changeTypeClass(c.changeType)">{{ changeTypeText(c.changeType) }}</span>
                <span class="text-on-surface-variant font-semibold">{{ c.fieldName === 'deleted' ? '整行' : c.fieldName }}</span>
                <span v-if="c.tableName !== rootTable" class="text-[9px] text-outline">[{{ c.tableName }}#{{ c.recordId }}]</span>
              </div>
              <div class="flex items-center gap-1.5 text-[9px] text-outline">
                <span class="px-1.5 py-0.5 rounded border font-bold" :class="sourceBadge(c.source)">{{ sourceText(c.source) }}</span>
                <span v-if="c.label">{{ c.label }}</span>
                <span class="font-mono">{{ fmtTime(c.opTime) }}</span>
              </div>
            </div>
            <div class="ml-4 pl-4 border-l-2 border-outline-variant/25">
              <BeforeAfter :before="beforeVal(c)" :after="afterVal(c)" :changeType="c.changeType" :masked="c.masked" :deleted="c.fieldName === 'deleted'" />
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
    // 以操作人分区：operatorId 优先，其次操作人名，系统兜底；组内保持 id/时间升序
    const map = new Map();
    for (const e of annotated) {
      const key = e.operatorId != null ? `id:${e.operatorId}` : `name:${e.operator || '系统'}`;
      if (!map.has(key)) map.set(key, { key, operator: e.operator || '系统', operatorId: e.operatorId, changes: [] });
      map.get(key).changes.push(e);
    }
    // 分区按各自首条变更的时间升序排列，保留流水时间感
    const groups = [...map.values()];
    groups.sort((a, b) => (a.changes[0]?.id ?? 0) - (b.changes[0]?.id ?? 0));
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
