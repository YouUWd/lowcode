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
      <div v-if="flows.length > 1" class="text-[10px] text-outline">流程 {{ fi + 1 }}</div>
      <div class="relative border-l-2 border-outline-variant/30 pl-5 ml-2 space-y-4">
        <ApprovalTimelineEntry v-for="e in flow.entries" :key="e.id"
          :action="e.action" :node-name="e.nodeName" :operator="e.operator" :time="e.time" :comment="e.comment" :is-system="e.isSystem" operator-inline />
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, watch, onMounted, inject } from 'vue';
import { RotateCw } from 'lucide-vue-next';
import ApprovalTimelineEntry from './ApprovalTimelineEntry.vue';
import { workflowApi } from '../../api/workflow';
import { auditApi } from '../../api/audit';
import { appState } from '../../store/app';

const sharedReads = inject('documentLogReads', null);

const props = defineProps({
  moduleId: { type: String, required: true },
  recordId: { type: [String, Number], default: null },
  version: { type: [String, Number], default: null },
  role: { type: String, default: 'viewer' },
});

const loading = ref(false);
const flows = ref([]);
let loadGeneration = 0;

const load = async () => {
  const generation = ++loadGeneration;
  if (!props.moduleId || props.recordId === null || props.recordId === undefined) { flows.value = []; return; }
  loading.value = true;
  try {
    const [rows, versionAudit] = await Promise.all([
      (sharedReads?.workflow || workflowApi).getRecordLog(props.moduleId, props.recordId),
      (sharedReads?.audit || auditApi).getLog(props.moduleId, props.recordId, props.role, props.version),
    ]);
    if (generation !== loadGeneration) return;
    const versionFlows = new Set((Array.isArray(versionAudit) ? versionAudit : [])
      .filter(e => e.source === 'submit' && e.refId).map(e => String(e.refId)));
    // 仅展示正式审批操作 (发起/通过/驳回)，过滤审批过程中的编辑动作 (edit)——编辑明细见「操作流水/审批日志」
    const list = (Array.isArray(rows) ? rows : []).filter(e => e.action !== 'edit' && versionFlows.has(String(e.businessNo)));
    const map = new Map();
    for (const e of list) {
      if (!map.has(e.businessNo)) map.set(e.businessNo, { businessNo: e.businessNo, entries: [] });
      map.get(e.businessNo).entries.push(e);
    }
    flows.value = [...map.values()].filter(f => f.entries.length);
  } catch (e) {
    if (generation !== loadGeneration) return;
    console.warn('[ApprovalNodeLog] 加载失败:', e);
    flows.value = [];
  } finally {
    if (generation === loadGeneration) loading.value = false;
  }
};

watch(() => [props.moduleId, props.recordId, props.role, props.version], load);
watch(() => appState.refreshTrigger, load);
onMounted(load);
defineExpose({ reload: load });
</script>
