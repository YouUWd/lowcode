<template>
  <!-- 单据内嵌审批面板：与数据中心单据同页展示审批链，业务不再脱钩 -->
  <div class="bg-surface rounded-2xl shadow-[0px_4px_24px_rgba(25,28,29,0.04)] border border-outline-variant/30 overflow-hidden">
    <!-- Header -->
    <div class="px-5 py-4 border-b border-outline-variant/30 flex items-center justify-between gap-2">
      <h4 class="text-sm font-bold text-on-surface flex items-center gap-2 font-headline">
        <Workflow class="w-4 h-4 text-primary" />
        审批流程
      </h4>
      <span v-if="macroStatus !== null" class="px-2 py-0.5 rounded-md text-[10px] font-bold border" :class="macroStatusClass">
        {{ macroStatusLabel }}
      </span>
    </div>

    <div class="p-5 space-y-5">
      <!-- Loading -->
      <div v-if="loading" class="py-10 flex flex-col items-center justify-center gap-3 text-on-surface-variant">
        <RotateCw class="w-5 h-5 text-primary animate-spin" />
        <span class="text-xs">加载审批链...</span>
      </div>

      <!-- 新建单据：尚未保存 -->
      <div v-else-if="!recordId" class="py-8 text-center space-y-2">
        <Inbox class="w-8 h-8 text-outline mx-auto" />
        <p class="text-xs text-on-surface-variant font-medium">保存单据后即可发起审批</p>
      </div>

      <!-- 暂无审批实例：可就地发起 -->
      <div v-else-if="instances.length === 0" class="space-y-4">
        <div class="py-4 text-center space-y-2">
          <Inbox class="w-8 h-8 text-outline mx-auto" />
          <p class="text-xs text-on-surface-variant font-medium">该单据暂无审批流程</p>
        </div>
        <div class="space-y-3 border-t border-outline-variant/20 pt-4">
          <div class="space-y-1.5">
            <label class="text-xs font-bold text-on-surface-variant">动作类型</label>
            <select v-model="startForm.actionType" class="w-full text-xs rounded-lg border border-outline-variant/40 bg-surface-container-lowest py-2 px-3 focus:ring-1 focus:ring-primary focus:border-primary outline-none cursor-pointer">
              <option value="UPDATE">UPDATE (修改业务数据)</option>
              <option value="DELETE">DELETE (删除业务数据)</option>
              <option value="CUSTOM">CUSTOM (自定义业务动作)</option>
            </select>
          </div>
          <div class="space-y-1.5">
            <label class="text-xs font-bold text-on-surface-variant">申请事由</label>
            <textarea v-model="startForm.reason" rows="2" placeholder="请输入申请事由..." class="w-full text-xs rounded-lg border border-outline-variant/40 bg-surface-container-lowest py-2 px-3 focus:ring-1 focus:ring-primary focus:border-primary outline-none resize-none"></textarea>
          </div>
          <button @click="startProcess" :disabled="starting"
                  class="w-full flex items-center justify-center gap-1.5 bg-primary text-on-primary text-xs font-bold py-2.5 rounded-lg hover:bg-primary/90 active:scale-[0.98] transition-all disabled:opacity-50 cursor-pointer">
            <Send class="w-3.5 h-3.5" />
            {{ starting ? '发起中...' : '发起审批' }}
          </button>
          <p class="text-[10px] text-outline text-center">以当前工作流身份 {{ operatorLabel }} 提交</p>
        </div>
      </div>

      <!-- 已有实例：审批链时间线 + 就地办理 -->
      <template v-else>
        <!-- 多实例切换 -->
        <div v-if="instances.length > 1" class="space-y-1.5">
          <label class="text-[10px] font-bold text-on-surface-variant uppercase tracking-wider">审批记录 ({{ instances.length }})</label>
          <select v-model="selectedBizNo" class="w-full text-[11px] font-mono rounded-lg border border-outline-variant/40 bg-surface-container-lowest py-1.5 px-2.5 focus:ring-1 focus:ring-primary focus:border-primary outline-none cursor-pointer">
            <option v-for="inst in instances" :key="inst.businessNo" :value="inst.businessNo">
              {{ inst.businessNo }} · {{ macroText(inst.macroStatus) }}
            </option>
          </select>
        </div>
        <div v-else class="text-[10px] font-mono text-outline truncate">{{ selectedBizNo }}</div>

        <!-- 申请事由 -->
        <div v-if="panorama?.reason" class="text-[11px] text-on-surface-variant bg-surface-container-low border border-outline-variant/20 rounded-lg px-3 py-2">
          <span class="font-bold">事由：</span>{{ panorama.reason }}
        </div>

        <!-- 变更内容对比 (修改前→修改后) -->
        <div class="border-t border-outline-variant/20 pt-4">
          <ChangeDiff :businessNo="selectedBizNo" :role="activeRole" />
        </div>

        <!-- 审批链时间线 -->
        <div v-if="panorama" class="relative border-l-2 border-outline-variant/30 pl-5 ml-2 space-y-5 py-1">
          <div v-for="node in panorama.nodes" :key="node.id" class="relative">
            <!-- 状态圆点 -->
            <span class="absolute -left-[27px] top-0.5 w-3.5 h-3.5 rounded-full border-2 bg-surface" :class="nodeDotClass(node.status)"></span>

            <div class="flex items-center justify-between gap-2">
              <span class="text-xs font-bold text-on-surface flex items-center gap-1.5">
                <GitBranch v-if="node.type === 'parallel_group'" class="w-3 h-3 text-secondary" />
                {{ node.name }}
              </span>
              <span class="px-1.5 py-0.5 rounded text-[9px] font-bold border" :class="nodeStatusClass(node.status)">{{ nodeStatusText(node.status) }}</span>
            </div>
            <div class="text-[10px] text-on-surface-variant mt-1">
              {{ node.type === 'parallel_group' ? '并行审批' : '普通审批' }}
              <template v-if="node.type !== 'parallel_group'">
                · {{ approverText(node) }} · {{ node.approveMode === 'AND' ? '会签' : '或签' }}
              </template>
            </div>

            <!-- 普通节点待办任务 -->
            <div v-for="task in pendingTasks(node.id, null)" :key="task.id" class="mt-2 space-y-2 bg-surface-container-low border border-outline-variant/25 rounded-lg p-3">
              <div class="text-[10px] font-bold text-on-surface-variant">待办 · {{ assigneeLabel(task) }}</div>
              <template v-if="canHandle(task)">
                <textarea v-model="comments[task.id]" rows="2" placeholder="审批意见（可选）" class="w-full text-[11px] rounded-lg border border-outline-variant/40 bg-surface-container-lowest py-1.5 px-2.5 focus:ring-1 focus:ring-primary focus:border-primary outline-none resize-none"></textarea>
                <div class="flex gap-2">
                  <button @click="handleTask(task, 'PASS')" :disabled="handlingId === task.id"
                          class="flex-1 flex items-center justify-center gap-1 bg-emerald-500 text-white text-[11px] font-bold py-1.5 rounded-lg hover:bg-emerald-600 active:scale-[0.98] transition-all disabled:opacity-50 cursor-pointer">
                    <CheckCircle2 class="w-3 h-3" /> 同意
                  </button>
                  <button @click="handleTask(task, 'REJECT')" :disabled="handlingId === task.id"
                          class="flex-1 flex items-center justify-center gap-1 bg-rose-500 text-white text-[11px] font-bold py-1.5 rounded-lg hover:bg-rose-600 active:scale-[0.98] transition-all disabled:opacity-50 cursor-pointer">
                    <XCircle class="w-3 h-3" /> 驳回
                  </button>
                </div>
              </template>
              <div v-else class="text-[10px] text-outline">当前身份无办理权限</div>
            </div>

            <!-- 并行分支 -->
            <div v-if="node.type === 'parallel_group' && node.branches?.length" class="mt-2 space-y-2">
              <div v-for="b in node.branches" :key="b.branch_id" class="border border-outline-variant/25 rounded-lg p-3 bg-surface-container-low/50">
                <div class="text-[10px] font-bold text-on-surface flex items-center justify-between gap-2">
                  <span>{{ b.name || b.branch_id }}</span>
                  <span class="text-[9px] text-on-surface-variant font-medium">{{ b.approveMode === 'AND' ? '会签' : '或签' }}</span>
                </div>
                <div class="text-[10px] text-on-surface-variant mt-0.5">{{ approverText(b) }}</div>
                <div v-for="task in pendingTasks(node.id, b.branch_id)" :key="task.id" class="mt-2 space-y-2">
                  <div class="text-[10px] font-bold text-on-surface-variant">待办 · {{ assigneeLabel(task) }}</div>
                  <template v-if="canHandle(task)">
                    <textarea v-model="comments[task.id]" rows="2" placeholder="审批意见（可选）" class="w-full text-[11px] rounded-lg border border-outline-variant/40 bg-surface-container-lowest py-1.5 px-2.5 focus:ring-1 focus:ring-primary focus:border-primary outline-none resize-none"></textarea>
                    <div class="flex gap-2">
                      <button @click="handleTask(task, 'PASS')" :disabled="handlingId === task.id"
                              class="flex-1 flex items-center justify-center gap-1 bg-emerald-500 text-white text-[11px] font-bold py-1.5 rounded-lg hover:bg-emerald-600 active:scale-[0.98] transition-all disabled:opacity-50 cursor-pointer">
                        <CheckCircle2 class="w-3 h-3" /> 同意
                      </button>
                      <button @click="handleTask(task, 'REJECT')" :disabled="handlingId === task.id"
                              class="flex-1 flex items-center justify-center gap-1 bg-rose-500 text-white text-[11px] font-bold py-1.5 rounded-lg hover:bg-rose-600 active:scale-[0.98] transition-all disabled:opacity-50 cursor-pointer">
                        <XCircle class="w-3 h-3" /> 驳回
                      </button>
                    </div>
                  </template>
                  <div v-else class="text-[10px] text-outline">当前身份无办理权限</div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- Footer -->
        <div class="flex items-center justify-between pt-3 border-t border-outline-variant/20">
          <button @click="loadAll" class="flex items-center gap-1 text-[11px] font-semibold text-on-surface-variant hover:text-primary transition-colors cursor-pointer">
            <RefreshCw class="w-3 h-3" /> 刷新
          </button>
          <button @click="goFullDetail" class="flex items-center gap-1 text-[11px] font-bold text-primary hover:text-primary/80 transition-colors cursor-pointer">
            查看完整流程 <ArrowUpRight class="w-3 h-3" />
          </button>
        </div>
      </template>
    </div>
  </div>
</template>

<script setup>
import { ref, reactive, computed, watch, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import {
  Workflow, RotateCw, RefreshCw, Inbox, Send, GitBranch,
  CheckCircle2, XCircle, ArrowUpRight
} from 'lucide-vue-next';
import { workflowApi } from '../../api/workflow';
import { dataEngineApi } from '../../api/dataEngine';
import { appState, workflowUserToRoleMap } from '../../store/app';
import { getRoleLabel, getUserLabel } from '../../config/identity';
import ChangeDiff from './ChangeDiff.vue';
import { docStatusBadgeClass } from '../../utils/docStatus';

const props = defineProps({
  moduleId: { type: String, required: true },
  recordId: { type: [String, Number], default: null },
  activeRole: { type: String, default: 'viewer' }
});
const emit = defineEmits(['changed']);
const router = useRouter();

const loading = ref(false);
const instances = ref([]);
const selectedBizNo = ref('');
const panorama = ref(null);
const mainTableName = ref('');
const starting = ref(false);
const handlingId = ref(null);
const comments = reactive({});
const startForm = reactive({ actionType: 'UPDATE', reason: '' });

// 当前工作流操作者 (与审批中心一致：人员模式取人员，角色模式取角色)
const operator = computed(() =>
  appState.simulationMode === 'user' ? appState.currentWorkflowUser : appState.currentWorkflowRole
);
const operatorLabel = computed(() =>
  appState.simulationMode === 'user' ? getUserLabel(operator.value) : getRoleLabel(operator.value)
);

const macroStatus = computed(() => panorama.value?.macroStatus ?? null);
// 终态文案与单据生命周期规范一致（99 审批完结 / -99 取消）；在途回退「审批中」（实例列表无节点上下文）。
const macroText = (s) => s === 99 ? '审批完结' : (s === -99 ? '取消' : '审批中');
// 当前活跃节点名（panorama 中 status=ACTIVE 的节点），用于在途宏观状态的链感知文案。
const activeNodeName = computed(() =>
  (panorama.value?.nodes || []).find(n => n.status === 'ACTIVE')?.name || null
);
// 主徽章：在途显示当前审批链节点名（如「订单主管审批中」），与列表/版本历史/表单统一。
const macroStatusLabel = computed(() => {
  const s = macroStatus.value;
  if (s === 99 || s === -99) return macroText(s);
  return activeNodeName.value ? `${activeNodeName.value}中` : '审批中';
});
// 徽章配色复用共享规范（macro_status 1/99/-99 → progress/finalized/cancelled）。
const macroStatusClass = computed(() => docStatusBadgeClass(macroStatus.value));

const nodeStatusText = (s) => ({ ACTIVE: '审批中', PASSED: '已通过', INVALIDATED: '已作废', PENDING: '待处理' }[s] || s);
const nodeStatusClass = (s) => ({
  ACTIVE: 'bg-amber-50 text-amber-700 border-amber-200',
  PASSED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  INVALIDATED: 'bg-slate-100 text-slate-500 border-slate-200',
  PENDING: 'bg-surface-container-low text-on-surface-variant border-outline-variant/30'
}[s] || 'bg-surface-container-low text-on-surface-variant border-outline-variant/30');
const nodeDotClass = (s) => ({
  ACTIVE: 'border-amber-400',
  PASSED: 'border-emerald-500',
  INVALIDATED: 'border-slate-300',
  PENDING: 'border-outline-variant'
}[s] || 'border-outline-variant');

const approverText = (g) => {
  if ((g.approverType || 'role') === 'user') {
    return (g.users || []).map(getUserLabel).join('、') || '未指派';
  }
  return (g.roles || []).map(getRoleLabel).join('、') || '未指派';
};
const assigneeLabel = (task) =>
  task.assigneeType === 'user' ? getUserLabel(task.assignee) : getRoleLabel(task.assignee);

const pendingTasks = (nodeId, branchId) =>
  (panorama.value?.tasks || []).filter(t =>
    t.status === 'PENDING' && t.nodeId === nodeId &&
    (branchId ? t.branchId === branchId : !t.branchId)
  );

// 办理权限：与审批中心 Detail 判定一致 (管理员按角色归属放行 + 指派对象精确匹配)
const canHandle = (task) => {
  if (appState.simulationMode === 'role' && appState.currentWorkflowRole === 'admin') return true;
  if (appState.simulationMode === 'user' && workflowUserToRoleMap[appState.currentWorkflowUser] === 'admin') return true;
  if (task.assigneeType === 'role') return appState.currentWorkflowRole === task.assignee;
  if (task.assigneeType === 'user') return appState.currentWorkflowUser === task.assignee;
  return false;
};

const loadPanorama = async () => {
  if (!selectedBizNo.value) { panorama.value = null; return; }
  panorama.value = await workflowApi.getPanorama(selectedBizNo.value);
};

const loadAll = async () => {
  if (!props.moduleId) return;
  loading.value = true;
  try {
    if (!mainTableName.value) {
      const meta = await dataEngineApi.getModuleMeta(props.moduleId);
      mainTableName.value = meta?.mainTable?.tableName || '';
    }
    if (props.recordId !== null && props.recordId !== undefined && mainTableName.value) {
      instances.value = await workflowApi.getInstances({
        moduleId: props.moduleId,
        targetEntity: mainTableName.value,
        targetRecordId: String(props.recordId)
      }) || [];
      selectedBizNo.value = instances.value[0]?.businessNo || '';
      await loadPanorama();
    } else {
      instances.value = [];
      selectedBizNo.value = '';
      panorama.value = null;
    }
  } catch (e) {
    console.warn('[RecordApprovalPanel] 加载审批链失败:', e);
  } finally {
    loading.value = false;
  }
};

const startProcess = async () => {
  if (!mainTableName.value) return;
  starting.value = true;
  try {
    // 目标记录快照 (剔除脱敏值)，与审批中心发起载荷一致
    const detail = await dataEngineApi.query(props.moduleId, { id: props.recordId }, props.activeRole);
    const mainRow = detail?.[mainTableName.value] || {};
    const payload = {};
    Object.entries(mainRow).forEach(([k, v]) => { if (v !== '***') payload[k] = v; });

    await workflowApi.startProcess({
      moduleId: props.moduleId,
      targetEntity: mainTableName.value,
      targetRecordId: String(props.recordId),
      actionType: startForm.actionType,
      reason: startForm.reason || '业务数据变更申请',
      payload,
      submitterId: appState.currentUser
    });
    startForm.reason = '';
    await loadAll();
    emit('changed');
  } catch (e) {
    alert(e.response?.data?.message || e.message);
  } finally {
    starting.value = false;
  }
};

const handleTask = async (task, action) => {
  handlingId.value = task.id;
  try {
    await workflowApi.handleTask(selectedBizNo.value, {
      taskId: task.id,
      action,
      comment: comments[task.id] || (action === 'PASS' ? '同意' : '驳回'),
      userId: operator.value
    });
    delete comments[task.id];
    await loadAll();
    emit('changed');
  } catch (e) {
    alert(e.response?.data?.message || e.message);
  } finally {
    handlingId.value = null;
  }
};

const goFullDetail = () => {
  if (selectedBizNo.value) router.push(`/workflow/detail?bizNo=${selectedBizNo.value}`);
};

watch(() => [props.moduleId, props.recordId], () => { mainTableName.value = ''; loadAll(); });
watch(selectedBizNo, loadPanorama);
// 身份切换 (数据角色/工作流身份) 后刷新权限判定与名录
watch(() => appState.refreshTrigger, loadAll);

onMounted(loadAll);
</script>
