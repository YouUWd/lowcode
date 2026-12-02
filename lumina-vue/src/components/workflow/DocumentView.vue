<template>
  <div class="space-y-4 animate-in fade-in duration-300">
    <!-- ===== 顶部头部：返回 + 编号 + 版本下拉 / 居中标题 + 状态徽章 / 右侧 meta ===== -->
    <div class="bg-surface rounded-2xl border border-outline-variant/30 shadow-sm">
      <div class="px-6 pt-5 pb-4 grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
        <!-- 左：返回 + 编号 + 版本 -->
        <div class="flex flex-col gap-3">
          <button
            @click="$emit('back')"
            class="flex items-center gap-1.5 text-sm font-semibold text-on-surface-variant hover:text-primary transition-colors cursor-pointer group w-fit"
          >
            <ArrowLeft class="w-4 h-4 group-hover:-translate-x-0.5 transition-transform" />
            返回列表
          </button>
          <div class="flex items-center gap-2 flex-wrap">
            <span class="px-2.5 py-1 rounded-lg bg-surface-container-low border border-outline-variant/30 text-xs font-bold font-mono text-on-surface">
              {{ docNumber }}
            </span>
            <div v-if="versions.length" class="relative">
              <select
                v-model="selectedVersionNo"
                class="appearance-none pl-3 pr-8 py-1 rounded-lg bg-surface-container-lowest border border-outline-variant/50 text-xs font-bold text-on-surface focus:outline-none focus:border-primary cursor-pointer"
              >
                <option v-for="v in versions" :key="v.versionNo" :value="v.versionNo">
                  v{{ v.versionNo }}{{ v.isCurrent ? '（当前）' : '' }} · {{ formatStatus(v.status) }}
                </option>
              </select>
              <ChevronDown class="w-3.5 h-3.5 absolute right-2 top-1/2 -translate-y-1/2 text-outline pointer-events-none" />
            </div>
          </div>
        </div>
        <!-- 中：标题 + 状态徽章 -->
        <div class="flex flex-col items-center gap-2 text-center">
          <h2 class="text-lg font-extrabold text-on-surface font-headline">{{ moduleTitle }}</h2>
          <span class="px-3 py-1 rounded-full border text-xs font-bold" :class="headerBadgeClass">
            {{ headerStatusLabel }}
          </span>
        </div>
        <!-- 右：meta -->
        <div class="flex flex-col gap-1.5 text-xs lg:items-end">
          <div v-if="registerTime" class="flex items-center gap-1.5 text-on-surface-variant">
            <Calendar class="w-3.5 h-3.5 text-outline" />
            <span class="text-outline">登记时间</span>
            <span class="font-mono font-semibold text-on-surface">{{ registerTime }}</span>
          </div>
          <div v-if="activeApproverText" class="flex items-center gap-1.5 text-on-surface-variant">
            <UserCheck class="w-3.5 h-3.5 text-outline" />
            <span class="text-outline">当前审批人</span>
            <span class="font-semibold text-on-surface">{{ activeApproverText }}</span>
          </div>
          <div v-if="panorama?.reason" class="flex items-center gap-1.5 text-on-surface-variant max-w-full">
            <FileText class="w-3.5 h-3.5 text-outline shrink-0" />
            <span class="text-outline shrink-0">事由</span>
            <span class="font-semibold text-on-surface truncate">{{ panorama.reason }}</span>
          </div>
        </div>
      </div>

      <!-- ===== 审批节点状态 stepper ===== -->
      <div v-if="panorama?.nodes?.length" class="border-t border-outline-variant/20">
        <ApprovalStepper :nodes="panorama.nodes" />
      </div>
      <div v-else-if="!loadingApproval && recordId" class="border-t border-outline-variant/20 px-6 py-3 text-center text-xs text-outline">
        该单据暂无审批流程，可在下方填写后「提交变更审批」发起。
      </div>
    </div>

    <!-- ===== 单据内容 (权限驱动编辑 / 分页签) ===== -->
    <div class="bg-surface rounded-2xl border border-outline-variant/30 shadow-sm p-6">
      <div v-if="viewingHistory" class="mb-4 px-4 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-700 flex items-center gap-2">
        <Lock class="w-3.5 h-3.5" />
        正在查看历史版本 v{{ selectedVersionNo }}（只读）。切换回当前版本可继续编辑或审批。
      </div>
      <DynamicForm
        ref="formRef"
        :key="formKey"
        embedded
        :moduleId="moduleId"
        :recordId="recordId"
        :activeRole="activeRole"
        :version="viewingHistory ? selectedVersionNo : null"
        :readonly="viewingHistory"
        @save-success="$emit('save-success')"
        @submit-approval="onSubmitApproval"
        @cancel="$emit('back')"
      />
    </div>

    <!-- ===== 底部操作栏：数据保存动作 + 通过/驳回 (仅改 status) + 日志 ===== -->
    <div class="sticky bottom-4 z-20">
      <div class="bg-surface/95 backdrop-blur rounded-2xl border border-outline-variant/40 shadow-lg px-5 py-3.5 flex items-center gap-3 flex-wrap">
        <span v-if="bottomHint" class="text-[11px] text-outline mr-auto flex items-center gap-1.5">
          <Link class="w-3.5 h-3.5" /> {{ bottomHint }}
        </span>
        <span v-else class="mr-auto"></span>

        <!-- 数据保存动作 (来自 DynamicForm，权限/状态驱动) -->
        <template v-if="!viewingHistory">
          <button
            v-for="act in dataActions" :key="act.key"
            type="button"
            @click="act.onClick"
            :disabled="act.disabled"
            class="px-5 py-2.5 text-sm font-bold rounded-xl transition-all active:scale-[0.98] flex items-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            :class="actionClass(act.variant)"
          >
            <component :is="iconFor(act.icon)" v-if="act.icon" class="w-4 h-4" />
            {{ act.label }}
          </button>
        </template>

        <!-- 通过 / 驳回：仅推进审批节点 (修改 status)，与业务数据变更无关 -->
        <template v-if="canAct">
          <button
            type="button"
            @click="onPass"
            :disabled="handling"
            class="px-6 py-2.5 bg-emerald-500 text-white text-sm font-bold rounded-xl hover:bg-emerald-600 shadow-md active:scale-[0.98] transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
            title="通过当前审批节点（仅推进流程状态，不修改业务数据）"
          >
            <Check class="w-4 h-4" /> {{ handling ? '处理中…' : '通过' }}
          </button>
          <button
            type="button"
            @click="onReject"
            :disabled="handling"
            class="px-6 py-2.5 bg-rose-500 text-white text-sm font-bold rounded-xl hover:bg-rose-600 shadow-md active:scale-[0.98] transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
            title="驳回当前审批节点（仅修改流程状态，不修改业务数据）"
          >
            <X class="w-4 h-4" /> 驳回
          </button>
        </template>

        <!-- 日志抽屉入口 (已保存单据才有日志) -->
        <button
          v-if="recordId != null"
          type="button"
          @click="logOpen = true"
          class="px-5 py-2.5 border border-outline-variant/50 text-on-surface-variant text-sm font-bold rounded-xl hover:bg-surface-container active:scale-[0.98] transition-all flex items-center gap-2 cursor-pointer"
        >
          <ScrollText class="w-4 h-4" /> 日志
        </button>
      </div>
    </div>

    <!-- ===== 日志抽屉：变更对比 / 版本历史 / 操作日志 ===== -->
    <DocumentLogDrawer
      v-model="logOpen"
      :moduleId="moduleId"
      :recordId="recordId"
      :role="activeRole"
      :businessNo="selectedBizNo"
      @restored="onRestored"
    />
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted } from 'vue';
import {
  ArrowLeft, ChevronDown, Calendar, UserCheck, FileText, Lock, Link,
  Check, X, ScrollText, Save, Send, Copy,
} from 'lucide-vue-next';
import DynamicForm from '../lowcode/DynamicForm.vue';
import ApprovalStepper from './ApprovalStepper.vue';
import DocumentLogDrawer from './DocumentLogDrawer.vue';
import { dataEngineApi } from '../../api/dataEngine';
import { workflowApi } from '../../api/workflow';
import { versionApi } from '../../api/version';
import { appState, workflowUserToRoleMap } from '../../store/app';
import { getRoleLabel, getUserLabel } from '../../config/identity';
import { useDocStatus } from '../../composables/useDocStatus';
import { docStatusBadgeClass } from '../../utils/docStatus';

const props = defineProps({
  moduleId: { type: String, required: true },
  recordId: { type: [String, Number], default: null },
  activeRole: { type: String, default: 'viewer' },
});
const emit = defineEmits(['back', 'save-success', 'changed']);

const { formatStatus } = useDocStatus(() => props.moduleId);

const formRef = ref(null);
const formKey = ref(0);
const logOpen = ref(false);

const meta = ref(null);
const mainRow = ref({});
const mainTableName = ref('');
const instances = ref([]);
const selectedBizNo = ref('');
const panorama = ref(null);
const loadingApproval = ref(false);
const versions = ref([]);
const selectedVersionNo = ref(null);
const handling = ref(false);

const operator = computed(() =>
  appState.simulationMode === 'user' ? appState.currentWorkflowUser : appState.currentWorkflowRole
);

// ---------- 头部 ----------
const moduleTitle = computed(() => `${meta.value?.name || mainTableName.value || '单据'}登记单`);
const docNumber = computed(() => {
  const fields = meta.value?.mainTable?.fields || [];
  const noField = fields.find(f => /(_no|_code|_number|^no$|^code$|^number$)/i.test(f.columnName));
  const v = noField ? mainRow.value[noField.columnName] : null;
  return (v !== null && v !== undefined && v !== '') ? v : `#${props.recordId ?? '新建'}`;
});
const registerTime = computed(() =>
  mainRow.value.created_at || mainRow.value.create_time || mainRow.value.createdAt || panorama.value?.createdAt || ''
);
const currentVersionNo = computed(() => versions.value.find(v => v.isCurrent)?.versionNo ?? null);
const viewingHistory = computed(() =>
  selectedVersionNo.value !== null && currentVersionNo.value !== null && Number(selectedVersionNo.value) !== Number(currentVersionNo.value)
);
const activeNode = computed(() => (panorama.value?.nodes || []).find(n => n.status === 'ACTIVE') || null);
const activeApproverText = computed(() => {
  const n = activeNode.value;
  if (!n) return '';
  if ((n.approverType || 'role') === 'user') return (n.users || []).map(getUserLabel).join('、') || '未指派';
  return (n.roles || []).map(getRoleLabel).join('、') || '未指派';
});
const macroStatus = computed(() => panorama.value?.macroStatus ?? null);
const headerStatusLabel = computed(() => {
  const s = macroStatus.value;
  if (s === 99) return '审批完结';
  if (s === -99) return '取消';
  if (activeNode.value) return `${activeNode.value.name}中`;
  // 无实例：回退主表 status 文案
  return formatStatus(mainRow.value.status ?? 0);
});
const headerBadgeClass = computed(() => {
  const s = macroStatus.value;
  if (s === 99 || s === -99) return docStatusBadgeClass(s);
  if (activeNode.value) return docStatusBadgeClass(1);
  return docStatusBadgeClass(mainRow.value.status ?? 0);
});

// ---------- 底部动作 ----------
const dataActions = computed(() => formRef.value?.bottomActions || []);
const bottomHint = computed(() => {
  if (viewingHistory.value) return `历史版本 v${selectedVersionNo.value} 只读`;
  return formRef.value?.statusHint || '';
});
const iconFor = (name) => ({ Save, Send, Copy }[name] || Save);
const actionClass = (variant) => ({
  primary: 'bg-primary text-on-primary hover:bg-primary/95 shadow-md',
  outline: 'border border-primary/40 text-primary hover:bg-primary/5',
  ghost: 'text-on-surface-variant hover:bg-surface-container',
}[variant] || 'bg-primary text-on-primary hover:bg-primary/95 shadow-md');

// ---------- 办理权限 (与审批中心一致：管理员放行 + 指派对象精确匹配) ----------
const canHandle = (task) => {
  if (appState.simulationMode === 'role' && appState.currentWorkflowRole === 'admin') return true;
  if (appState.simulationMode === 'user' && workflowUserToRoleMap[appState.currentWorkflowUser] === 'admin') return true;
  if (task.assigneeType === 'role') return appState.currentWorkflowRole === task.assignee;
  if (task.assigneeType === 'user') return appState.currentWorkflowUser === task.assignee;
  return false;
};
const handleableTasks = computed(() =>
  (panorama.value?.tasks || []).filter(t => t.status === 'PENDING' && canHandle(t))
);
const canAct = computed(() => !viewingHistory.value && handleableTasks.value.length > 0);

const onPass = async () => {
  const task = handleableTasks.value[0];
  if (!task) return;
  await handleTask(task, 'PASS', '同意');
};
const onReject = async () => {
  const task = handleableTasks.value[0];
  if (!task) return;
  const reason = window.prompt('请输入驳回理由（仅修改审批状态，不改动业务数据）：', '不同意');
  if (reason === null) return;
  await handleTask(task, 'REJECT', reason || '不同意');
};
const handleTask = async (task, action, comment) => {
  handling.value = true;
  try {
    await workflowApi.handleTask(selectedBizNo.value, {
      taskId: task.id, action, comment, userId: operator.value,
    });
    await loadApproval();
    await loadVersions();
    formKey.value++;            // 重挂载表单：status 变化后重新计算锁定/可编辑
    appState.refreshTrigger++;  // 刷新日志抽屉
    emit('changed');
  } catch (e) {
    alert(e.response?.data?.message || e.message);
  } finally {
    handling.value = false;
  }
};

// ---------- 数据加载 ----------
const loadMeta = async () => {
  meta.value = await dataEngineApi.getModuleMeta(props.moduleId);
  mainTableName.value = meta.value?.mainTable?.tableName || '';
};
const loadHeaderRow = async () => {
  if (props.recordId === null || props.recordId === undefined) { mainRow.value = {}; return; }
  try {
    const detail = await dataEngineApi.query(props.moduleId, { id: props.recordId }, props.activeRole);
    mainRow.value = detail?.[mainTableName.value] || {};
  } catch (e) { mainRow.value = {}; }
};
const loadApproval = async () => {
  if (!props.moduleId || !mainTableName.value || props.recordId === null || props.recordId === undefined) {
    instances.value = []; selectedBizNo.value = ''; panorama.value = null; return;
  }
  loadingApproval.value = true;
  try {
    instances.value = await workflowApi.getInstances({
      moduleId: props.moduleId, targetEntity: mainTableName.value, targetRecordId: String(props.recordId),
    }) || [];
    selectedBizNo.value = instances.value[0]?.businessNo || '';
    panorama.value = selectedBizNo.value ? await workflowApi.getPanorama(selectedBizNo.value) : null;
  } catch (e) {
    console.warn('[DocumentView] 加载审批链失败:', e);
    panorama.value = null;
  } finally {
    loadingApproval.value = false;
  }
};
const loadVersions = async () => {
  if (props.recordId === null || props.recordId === undefined) { versions.value = []; selectedVersionNo.value = null; return; }
  try {
    versions.value = await versionApi.listVersions(props.moduleId, props.recordId) || [];
    const cur = versions.value.find(v => v.isCurrent)?.versionNo ?? versions.value[0]?.versionNo ?? null;
    if (selectedVersionNo.value === null || !versions.value.some(v => Number(v.versionNo) === Number(selectedVersionNo.value))) {
      selectedVersionNo.value = cur;
    }
  } catch (e) { versions.value = []; }
};
const loadAll = async () => {
  await loadMeta();
  await Promise.all([loadHeaderRow(), loadApproval(), loadVersions()]);
};

// 提交变更审批：以当前工作流身份发起 UPDATE 流程 (与列表页原契约一致)。
// 冻结单据「变更」(isChange)：后端 beginChange 复刻当前版本 + 应用提案 → 立即生成新版本行 (审批中)。
const onSubmitApproval = async ({ mainTable, recordId, payload, isChange }) => {
  const reason = window.prompt(
    isChange ? '请输入变更事由（将基于当前版本生成新单据并提交审批）：' : '请输入变更事由（提交后进入审批，通过后才写入业务表）：',
    '业务数据变更申请'
  );
  if (reason === null) return;
  try {
    await workflowApi.startProcess({
      moduleId: props.moduleId,
      targetEntity: mainTable,
      targetRecordId: String(recordId),
      actionType: 'UPDATE',
      reason: reason || '业务数据变更申请',
      payload,
      submitterId: operator.value,
    });
    alert(isChange
      ? '已基于当前版本生成新单据（新版本）并提交审批，原归档版本保持不变。'
      : '变更已提交审批，审批通过后将自动写入业务表。');
    selectedVersionNo.value = null;
    formKey.value++;            // 重挂载表单：加载新生成的在途版本并退出变更模式
    await loadAll();
    appState.refreshTrigger++;
    emit('changed');
  } catch (e) {
    alert(e.response?.data?.message || e.message);
  }
};

const onRestored = () => {
  formKey.value++;
  appState.refreshTrigger++;
  loadAll();
  emit('changed');
};

watch(() => [props.moduleId, props.recordId], () => {
  selectedVersionNo.value = null;
  mainTableName.value = '';
  formKey.value++;
  loadAll();
});
watch(() => appState.refreshTrigger, async () => {
  await loadHeaderRow();
  await loadApproval();
  await loadVersions();
});
// 版本切换需重挂载表单 (DynamicForm 仅在加载时读取 version)；跳过初始 null→当前版本 的首次赋值，避免重复挂载。
watch(selectedVersionNo, (nv, ov) => { if (ov !== null && nv !== ov) formKey.value++; });

onMounted(loadAll);
</script>
