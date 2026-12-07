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
import { ref, computed, watch } from 'vue';
import { auditApi } from '../../api/audit';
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
let requestGeneration = 0;
watch(() => [props.modelValue, props.moduleId, props.recordId], async () => {
  const generation = ++requestGeneration;
  unresolvedCount.value = 0;
  if (!props.modelValue || !props.moduleId || props.recordId == null) return;
  try {
    const result = await auditApi.getUnresolvedCount(props.moduleId, props.recordId);
    if (generation === requestGeneration) unresolvedCount.value = Number(result?.count || 0);
  } catch (e) { if (generation === requestGeneration) console.warn('[DocumentLogDrawer] 历史日志检查失败:', e); }
}, { immediate: true });
</script>

<style scoped>
.drawer-enter-active, .drawer-leave-active { transition: opacity 0.2s ease; }
.drawer-enter-from, .drawer-leave-to { opacity: 0; }
</style>
