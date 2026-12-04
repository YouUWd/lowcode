<template>
  <!-- 需求②：审批节点日志 (sys_approval_log，跨实例汇总发起/通过/驳回；不含审批过程中的编辑动作) -->
  <div class="space-y-5">
    <div v-if="loading" class="py-8 flex flex-col items-center gap-2 text-on-surface-variant">
      <RotateCw class="w-5 h-5 text-primary animate-spin" />
      <span class="text-xs">加载审批节点日志...</span>
    </div>
    <div v-else-if="!flows.length" class="py-8 text-center text-xs text-outline">暂无审批节点日志</div>
    <div v-for="(flow, fi) in flows" :key="flow.businessNo" class="space-y-3">
      <!-- 实例 (版本流程) 头 -->
      <div class="flex items-center gap-2 flex-wrap">
        <GitBranch class="w-3.5 h-3.5 text-primary" />
        <span class="text-xs font-bold text-on-surface font-mono">{{ flow.businessNo }}</span>
        <span class="px-1.5 py-0.5 rounded border text-[9px] font-bold" :class="badgeClass(flow.macroStatus)">{{ formatStatus(flow.macroStatus) }}</span>
        <span v-if="flows.length > 1" class="text-[10px] text-outline">流程 {{ fi + 1 }}</span>
      </div>
      <div class="relative border-l-2 border-outline-variant/30 pl-5 ml-2 space-y-4">
        <div v-for="e in flow.entries" :key="e.id" class="relative">
          <span class="absolute -left-[27px] top-0.5 w-3.5 h-3.5 rounded-full border-2 bg-surface" :class="actionDot(e.action)"></span>
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <span class="text-xs font-bold text-on-surface flex items-center gap-1.5">
              <span class="px-1.5 py-0.5 rounded text-[9px] font-bold border" :class="actionBadge(e.action)">{{ actionText(e.action) }}</span>
              {{ e.nodeName || '发起流程' }}
              <span v-if="e.isSystem" class="px-1.5 py-0.5 rounded bg-surface-container-high text-outline text-[9px] font-bold">系统</span>
            </span>
            <span class="text-[10px] text-outline font-mono">{{ fmtTime(e.time) }}</span>
          </div>
          <div class="text-[10px] text-on-surface-variant mt-0.5 flex items-center gap-1">
            <User class="w-3 h-3" />{{ operatorLabel(e.operator) }}
          </div>
          <div v-if="e.comment" class="mt-1 text-[11px] text-on-surface-variant bg-surface-container-low border border-outline-variant/20 rounded-lg px-2.5 py-1.5">
            {{ e.comment }}
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, watch, onMounted } from 'vue';
import { RotateCw, User, GitBranch } from 'lucide-vue-next';
import { workflowApi } from '../../api/workflow';
import { appState } from '../../store/app';
import { getRoleLabel, getUserLabel } from '../../config/identity';
import { useDocStatus } from '../../composables/useDocStatus';

const props = defineProps({
  moduleId: { type: String, required: true },
  recordId: { type: [String, Number], default: null },
  role: { type: String, default: 'viewer' },
});

const { formatStatus, badgeClass } = useDocStatus(() => props.moduleId);

const loading = ref(false);
const flows = ref([]);

const load = async () => {
  if (!props.moduleId || props.recordId === null || props.recordId === undefined) { flows.value = []; return; }
  loading.value = true;
  try {
    const rows = await workflowApi.getRecordLog(props.moduleId, props.recordId);
    // 仅展示正式审批操作 (发起/通过/驳回)，过滤审批过程中的编辑动作 (edit)——编辑明细见「操作流水/审批日志」
    const list = (Array.isArray(rows) ? rows : []).filter(e => e.action !== 'edit');
    const map = new Map();
    for (const e of list) {
      if (!map.has(e.businessNo)) map.set(e.businessNo, { businessNo: e.businessNo, macroStatus: e.macroStatus, entries: [] });
      map.get(e.businessNo).entries.push(e);
    }
    flows.value = [...map.values()].filter(f => f.entries.length);
  } catch (e) {
    console.warn('[ApprovalNodeLog] 加载失败:', e);
    flows.value = [];
  } finally {
    loading.value = false;
  }
};

const operatorLabel = (code) => {
  if (!code) return '系统';
  const u = getUserLabel(code);
  return u !== code ? u : getRoleLabel(code);
};
const actionText = (a) => ({ submit: '发起提交', pass: '通过', reject: '驳回', edit: '审批中编辑' }[a] || a);
const actionBadge = (a) => ({
  submit: 'bg-primary/10 text-primary border-primary/30',
  pass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  reject: 'bg-rose-50 text-rose-700 border-rose-200',
  edit: 'bg-amber-50 text-amber-700 border-amber-200',
}[a] || 'bg-surface-container-low text-outline border-outline-variant/30');
const actionDot = (a) => ({ submit: 'border-primary', pass: 'border-emerald-500', reject: 'border-rose-400', edit: 'border-amber-400' }[a] || 'border-outline-variant');
const fmtTime = (t) => {
  if (!t) return '';
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return String(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

watch(() => [props.moduleId, props.recordId], load);
watch(() => appState.refreshTrigger, load);
onMounted(load);
defineExpose({ reload: load });
</script>
