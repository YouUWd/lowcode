<template>
  <!-- 单据版本历史：版本即业务表版本行，审批完结/还原生成新版本，可查看(复用动态表单)并还原 -->
  <div class="bg-surface rounded-2xl shadow-[0px_4px_24px_rgba(25,28,29,0.04)] border border-outline-variant/30 overflow-hidden">
    <div class="px-5 py-4 border-b border-outline-variant/30 flex items-center justify-between gap-2">
      <h4 class="text-sm font-bold text-on-surface flex items-center gap-2 font-headline">
        <History class="w-4 h-4 text-primary" />
        版本历史
      </h4>
      <button @click="load" class="flex items-center gap-1 text-[11px] font-semibold text-on-surface-variant hover:text-primary transition-colors cursor-pointer">
        <RefreshCw class="w-3 h-3" /> 刷新
      </button>
    </div>

    <div class="p-5">
      <div v-if="loading" class="py-8 flex flex-col items-center justify-center gap-2 text-on-surface-variant">
        <RotateCw class="w-5 h-5 text-primary animate-spin" />
        <span class="text-xs">加载版本历史...</span>
      </div>

      <div v-else-if="!recordId" class="py-6 text-center space-y-2">
        <Inbox class="w-7 h-7 text-outline mx-auto" />
        <p class="text-xs text-on-surface-variant font-medium">保存单据后生成版本记录</p>
      </div>

      <div v-else-if="versions.length === 0" class="py-6 text-center space-y-2">
        <Inbox class="w-7 h-7 text-outline mx-auto" />
        <p class="text-xs text-on-surface-variant font-medium">暂无版本记录</p>
      </div>

      <div v-else class="relative border-l-2 border-outline-variant/30 pl-5 ml-2 space-y-4 py-1">
        <div v-for="v in versions" :key="v.id" class="relative">
          <span class="absolute -left-[27px] top-1 w-3.5 h-3.5 rounded-full border-2 bg-surface"
                :class="v.isCurrent ? 'border-primary' : 'border-outline-variant'"></span>
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-bold text-on-surface flex items-center gap-1.5 flex-wrap">
              v{{ v.versionNo }}
              <span v-if="v.isCurrent" class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-primary/10 text-primary border border-primary/20">当前</span>
              <span class="px-1.5 py-0.5 rounded text-[9px] font-bold border" :class="statusBadgeClass(v.status)">{{ formatStatus(v.status) }}</span>
              <span v-if="v.source === 'RESTORE'" class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-50 text-amber-700 border border-amber-200">还原</span>
            </span>
            <div class="flex items-center gap-2">
              <button @click="openVersion(v)" class="text-[10px] font-semibold text-on-surface-variant hover:text-primary transition-colors cursor-pointer">查看</button>
              <button v-if="canRestore(v)" @click="restore(v)" :disabled="restoring === v.versionNo"
                      class="text-[10px] font-bold text-primary hover:text-primary/80 transition-colors cursor-pointer disabled:opacity-50">
                {{ restoring === v.versionNo ? '还原中' : '还原' }}
              </button>
            </div>
          </div>
          <p class="text-[10px] text-on-surface-variant mt-1 leading-relaxed break-all">{{ v.changeSummary || '—' }}</p>
          <p class="text-[9px] text-outline mt-0.5">{{ operatorLabel(v.operator) }} · {{ fmtTime(v.createdAt) }}</p>
        </div>
      </div>
    </div>

    <!-- 版本详情弹窗：复用 DynamicForm 只读渲染 (引擎查询业务版本行，按角色脱敏) -->
    <Teleport to="body">
      <div v-if="viewing" @click="viewing = null" class="fixed inset-0 bg-slate-900/30 backdrop-blur-[3px] z-[9998]"></div>
      <div v-if="viewing" class="fixed inset-0 z-[9999] flex items-start justify-center p-4 sm:p-6 overflow-auto pointer-events-none">
        <div class="w-full max-w-3xl my-4 pointer-events-auto">
          <div v-if="viewing.changeSummary" class="mb-3 text-[11px] text-on-surface-variant bg-surface border border-outline-variant/30 rounded-xl px-4 py-2.5 shadow-sm">
            <span class="font-bold text-on-surface">v{{ viewing.versionNo }} 变更摘要：</span>{{ viewing.changeSummary }}
          </div>
          <DynamicForm
            :module-id="moduleId"
            :record-id="recordId"
            :version="viewing.versionNo"
            :active-role="role"
            readonly
            @cancel="viewing = null"
          />
          <div class="mt-3 flex justify-end">
            <button v-if="canRestore(viewing)" @click="restore(viewing)" :disabled="restoring === viewing.versionNo"
                    class="px-5 py-2 text-xs font-bold bg-primary text-on-primary rounded-xl hover:bg-primary/90 cursor-pointer disabled:opacity-50 shadow-sm">
              {{ restoring === viewing.versionNo ? '还原中...' : '还原此版本' }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup>
import { ref, watch, onMounted } from 'vue';
import { History, RefreshCw, RotateCw, Inbox } from 'lucide-vue-next';
import { versionApi } from '../../api/version';
import { appState } from '../../store/app';
import { getUserLabel, getRoleLabel } from '../../config/identity';
import DynamicForm from '../lowcode/DynamicForm.vue';

const props = defineProps({
  moduleId: { type: String, required: true },
  recordId: { type: [String, Number], default: null },
  role: { type: String, default: 'viewer' }
});
const emit = defineEmits(['restored']);

const loading = ref(false);
const versions = ref([]);
const viewing = ref(null);
const restoring = ref(null);

// 生命周期数值状态 → 文案 (0 草稿 / (0,99) 审批步骤 / 99 完结归档 / -99 取消归档)
const formatStatus = (s) => {
  const n = Number(s);
  if (n === 0) return '草稿';
  if (n === 99) return '审批完结';
  if (n === -99) return '取消';
  if (n > 0 && n < 99) return `审批中·步骤${n}`;
  return '—';
};
const statusBadgeClass = (s) => {
  const n = Number(s);
  if (n === 99) return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  if (n === -99) return 'bg-rose-50 text-rose-700 border-rose-200';
  if (n > 0 && n < 99) return 'bg-amber-50 text-amber-700 border-amber-200';
  return 'bg-slate-100 text-slate-600 border-slate-200';
};
// 仅非当前、且已定稿 (草稿 0 / 完结 99) 的版本可还原；在途/取消版本不可还原
const canRestore = (v) => !v.isCurrent && (Number(v.status) === 0 || Number(v.status) === 99);

const load = async () => {
  if (!props.moduleId) return;
  loading.value = true;
  try {
    if (props.recordId !== null && props.recordId !== undefined) {
      versions.value = await versionApi.listVersions(props.moduleId, props.recordId) || [];
    } else {
      versions.value = [];
    }
  } catch (e) {
    console.warn('[VersionHistory] 加载失败:', e);
    versions.value = [];
  } finally {
    loading.value = false;
  }
};

// 查看版本：直接打开复用 DynamicForm (其内部按 version 走引擎查询并脱敏)
const openVersion = (v) => { viewing.value = v; };

const restore = async (v) => {
  if (!window.confirm(`确认还原到版本 v${v.versionNo}？将以此生成一个新版本（当前数据会被覆盖）。`)) return;
  restoring.value = v.versionNo;
  try {
    const operator = appState.simulationMode === 'user' ? appState.currentWorkflowUser : appState.currentWorkflowRole;
    const res = await versionApi.restoreVersion(props.moduleId, props.recordId, v.versionNo, operator);
    viewing.value = null;
    alert(`已还原 v${v.versionNo}，生成新版本 v${res.versionNo}。`);
    await load();
    emit('restored');
  } catch (e) {
    alert(e.response?.data?.message || e.message);
  } finally {
    restoring.value = null;
  }
};

const operatorLabel = (op) => { if (!op) return '—'; return getUserLabel(op) !== op ? getUserLabel(op) : getRoleLabel(op); };
const fmtTime = (t) => t ? String(t).replace('T', ' ').substring(0, 19) : '';

watch(() => [props.moduleId, props.recordId], () => { viewing.value = null; load(); });
watch(() => appState.refreshTrigger, load);
onMounted(load);
</script>
