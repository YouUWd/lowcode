<template>
  <Teleport to="body">
    <Transition name="drawer">
      <div v-if="modelValue" class="fixed inset-0 z-50 flex justify-end">
        <!-- 背板 -->
        <div class="absolute inset-0 bg-black/30 backdrop-blur-[1px]" @click="$emit('update:modelValue', false)"></div>
        <!-- 抽屉 -->
        <div class="relative w-full max-w-xl h-full bg-surface shadow-2xl border-l border-outline-variant/30 flex flex-col animate-in slide-in-from-right duration-200">
          <div class="px-5 py-4 border-b border-outline-variant/30 flex items-center justify-between gap-3">
            <div class="flex items-center gap-2 flex-wrap min-w-0">
              <h3 class="text-sm font-bold text-on-surface flex items-center gap-2 font-headline shrink-0">
                <ScrollText class="w-4 h-4 text-primary" /> 单据日志
              </h3>
              <span v-if="resolvedTitle" class="text-xs font-semibold text-on-surface-variant truncate">{{ resolvedTitle }}</span>
              <span v-if="resolvedDocNo" class="px-2 py-0.5 rounded-md bg-surface-container-low border border-outline-variant/40 text-[11px] font-bold font-mono text-on-surface shrink-0">
                {{ resolvedDocNo }}
              </span>
            </div>
            <button @click="$emit('update:modelValue', false)" class="p-1.5 rounded-lg text-on-surface-variant hover:bg-surface-container transition-colors cursor-pointer shrink-0">
              <X class="w-4 h-4" />
            </button>
          </div>
          <!-- 分页签：① 操作流水 ② 审批节点 ③ 审批日志 (版本切换在单据左上角) -->
          <div class="px-5 pt-3 flex items-center gap-1 border-b border-outline-variant/20 overflow-x-auto">
            <button
              v-for="t in tabs" :key="t.key"
              @click="activeTab = t.key"
              class="px-3 py-2 text-xs font-bold rounded-t-lg transition-colors cursor-pointer border-b-2 -mb-px whitespace-nowrap"
              :class="activeTab === t.key ? 'text-primary border-primary' : 'text-on-surface-variant border-transparent hover:text-on-surface'"
            >{{ t.label }}</button>
          </div>
          <div class="flex-1 overflow-y-auto p-5">
            <div v-if="unresolvedError" class="mb-3 p-2 rounded-lg bg-amber-50 text-amber-800 text-xs">无法检查历史日志归属，请重试。</div>
            <div v-if="unresolvedCount" class="mb-3 p-2 rounded-lg bg-amber-50 text-amber-800 text-xs">有 {{ unresolvedCount }} 条历史日志无法确定所属版本，已保留但未显示，请核查后处理。</div>
            <AuditLog v-if="activeTab === 'ledger'" :moduleId="moduleId" :recordId="recordId" :version="version" :role="role" />
            <ApprovalNodeLog v-else-if="activeTab === 'node'" :moduleId="moduleId" :recordId="recordId" :version="version" :role="role" />
            <NodeChangeSummary v-else :moduleId="moduleId" :recordId="recordId" :version="version" :role="role" />
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup>
import { ref, computed, watch, provide, inject } from 'vue';
import { auditApi } from '../../api/audit';
import { workflowApi } from '../../api/workflow';
import { versionApi } from '../../api/version';
import { dataEngineApi } from '../../api/dataEngine';
import { appState } from '../../store/app';
import { createScopedReadCache } from '../../utils/scopedReadCache';
import { loadDocumentLogBundle } from '../../utils/documentLogBundle';
import { ScrollText, X } from 'lucide-vue-next';
import AuditLog from './AuditLog.vue';
import ApprovalNodeLog from './ApprovalNodeLog.vue';
import NodeChangeSummary from './NodeChangeSummary.vue';

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  moduleId: { type: String, required: true },
  recordId: { type: [String, Number], default: null },
  version: { type: [String, Number], default: null },
  role: { type: String, default: 'viewer' },
  docTitle: { type: String, default: '' },
  docNumber: { type: String, default: '' },
});
defineEmits(['update:modelValue']);

const resolvedTitle = computed(() => props.docTitle || props.moduleId);
const resolvedDocNo = computed(() => props.docNumber || (props.recordId != null ? `#${props.recordId}` : ''));

const tabs = [
  { key: 'ledger', label: '操作流水' },
  { key: 'node', label: '审批节点' },
  { key: 'nodechange', label: '审批日志' },
];
const activeTab = ref('ledger');
const unresolvedCount = ref(0);
const unresolvedError = ref(false);
// 抽屉范围缓存，仅共享只读调用；版本/角色/身份/数据刷新或开关变化即失效。
const logContext = () => [props.modelValue, props.moduleId, props.recordId, props.version, props.role,
  appState.currentUserRole, appState.currentUser, appState.currentWorkflowUser, appState.currentWorkflowRole, appState.simulationMode, appState.refreshTrigger];
const cache = createScopedReadCache(logContext);
const detailReads = inject('documentDetailReads', dataEngineApi);
const memo = (prefix, api, names) => Object.fromEntries(names.map(name => [name, (...args) => cache.get(`${prefix}.${name}`, args, () => api[name](...args))]));
// One role- and version-scoped request supplies the log tabs and their display lookups.
const bundle = (moduleId, recordId, role, version) => cache.get('document.logs', [moduleId, recordId, role, version],
  () => loadDocumentLogBundle({ audit: auditApi, data: detailReads, workflow: workflowApi }, moduleId, recordId, role, version));
const currentBundle = () => bundle(props.moduleId, props.recordId, props.role, props.version);
const optionalValue = (entry) => {
  if (!entry?.ok) throw new Error('日志辅助信息不可用');
  return entry.value;
};
provide('documentLogReads', {
  audit: {
    getLog: async (...args) => (await bundle(...args)).log,
    getBaseline: async (...args) => (await bundle(...args)).baseline,
  },
  workflow: {
    getRecordLog: async (moduleId, recordId) => {
      if (moduleId !== props.moduleId || String(recordId) !== String(props.recordId)) return workflowApi.getRecordLog(moduleId, recordId);
      return optionalValue((await currentBundle()).recordLog);
    },
    getInstances: (...args) => cache.get('workflow.getInstances', args, () => (detailReads.getInstances || workflowApi.getInstances)(...args)),
  },
  version: memo('version', versionApi, ['listVersions']),
  data: {
    getModuleMeta: (...args) => cache.get('data.getModuleMeta', args, () => detailReads.getModuleMeta(...args)),
    getRelationOptions: async (moduleId, table, role) => {
      if (moduleId !== props.moduleId || role !== props.role) return detailReads.getRelationOptions(moduleId, table, role);
      return optionalValue((await currentBundle()).relations?.[table]);
    },
    getReferenceOptions: async (moduleId, table, role) => {
      if (moduleId !== props.moduleId || role !== props.role) return detailReads.getReferenceOptions(moduleId, table, role);
      return optionalValue((await currentBundle()).references?.[table]);
    },
  },
});
// 任何上下文变更立即失效，包含快速切换后又切回原值的情况。
watch(logContext, () => cache.clear(), { flush: 'sync' });
watch(() => props.modelValue, open => { if (!open) detailReads.invalidate?.(); }, { flush: 'sync' });
let requestGeneration = 0;
watch(() => [props.modelValue, props.moduleId, props.recordId, props.role, props.version, appState.refreshTrigger], async () => {
  const generation = ++requestGeneration;
  unresolvedCount.value = 0;
  unresolvedError.value = false;
  if (!props.modelValue || !props.moduleId || props.recordId == null) return;
  try {
    const result = await currentBundle();
    if (generation === requestGeneration) { unresolvedCount.value = Number(result.unresolved?.count || 0); unresolvedError.value = !!result.unresolvedError; }
  } catch (e) { if (generation === requestGeneration) { unresolvedError.value = true; console.warn('[DocumentLogDrawer] 历史日志检查失败:', e); } }
}, { immediate: true });
</script>

<style scoped>
.drawer-enter-active, .drawer-leave-active { transition: opacity 0.2s ease; }
.drawer-enter-from, .drawer-leave-to { opacity: 0; }
</style>
