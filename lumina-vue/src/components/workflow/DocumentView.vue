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
            <VersionSwitcher :versions="versions" :moduleId="moduleId" v-model="selectedVersionNo" />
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
      <div v-if="recordId != null" class="border-t border-outline-variant/20">
        <ApprovalStepper :nodes="approvalPath.nodes" />
        <div v-if="approvalPath.notice" class="px-6 pb-3 text-center text-xs text-outline">{{ approvalPath.notice }} <button v-if="approvalError || configError" type="button" class="underline text-primary" @click="reloadApproval">重试</button></div>
      </div>
    </div>

    <div v-if="syncError || syncPending.length" class="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900 space-y-2">
      <div v-if="syncError" class="flex items-center gap-2 flex-wrap">
        <span>{{ syncError }}</span>
        <button type="button" :disabled="syncLoading" @click="loadSync" :class="actionClass('outline')">重试检查</button>
      </div>
      <template v-else>
        <div>该单据有待恢复的审批同步，请勿重复操作。</div>
        <div v-for="job in syncPending" :key="job.businessNo + job.kind" class="flex items-center gap-2 flex-wrap">
          <span>{{ job.businessNo }} · {{ syncKind(job.kind) }}</span>
          <button v-if="activeRole === 'admin'" type="button" :disabled="syncBusy" @click="retrySync(job.businessNo)" :class="actionClass('outline')">{{ syncBusy ? '恢复中…' : '重试同步' }}</button>
          <span v-else>请联系管理员恢复。</span>
        </div>
      </template>
    </div>
    <div v-if="!syncBlocked && submission && (!submission.allowed || submission.willClaim) && recordId != null" class="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900">{{ submission.reason }}</div>

    <!-- ===== 单据内容 (权限驱动编辑 / 分页签) ===== -->
    <div class="bg-surface rounded-2xl border border-outline-variant/30 shadow-sm p-6" :inert="handling">
      <div v-if="viewingHistory" class="mb-4 px-4 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-700 flex items-center gap-2">
        <Lock class="w-3.5 h-3.5 shrink-0" />
        <span>正在查看历史版本 v{{ selectedVersionNo }}（只读）。</span>
        <button
          type="button"
          @click="selectedVersionNo = currentVersionNo"
          class="ml-auto px-2.5 py-1 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-800 font-bold transition-colors cursor-pointer shrink-0"
        >回到当前版本 v{{ currentVersionNo }}</button>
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
        @save-success="onSaved"
        @submit-approval="onSubmitApproval"
        @save-change-draft="onSaveChangeDraft"
        @cancel="$emit('back')"
      />
    </div>

    <!-- ===== 底部操作栏：小尺寸统一按钮 (utils/ui.js) + 内联事由输入 + 内联提示，全程不弹窗 =====
         保存 / 提交审批 为两个独立动作；通过/驳回先保存未保存的编辑，再推进审批。 -->
    <div class="sticky bottom-4 z-20 space-y-2">
      <!-- 内联事由/理由输入 (替代 window.prompt)：提交审批、驳回共用 -->
      <div
        v-if="pending"
        class="bg-surface/95 backdrop-blur rounded-xl border border-outline-variant/40 shadow-sm px-4 py-2 flex items-center gap-2 flex-wrap"
      >
        <span class="text-xs font-semibold text-on-surface flex items-center gap-1.5 shrink-0">
          <component :is="pending.kind === 'submit' ? Send : X" class="w-3.5 h-3.5 text-primary" />
          {{ pending.title }}
        </span>
        <select v-if="pending.kind === 'reject'" v-model.number="rejectTarget" aria-label="退回目标" :class="INLINE_INPUT">
          <option v-for="item in rejectTargets" :key="item.id" :value="item.id">{{ item.name }}</option>
        </select>
        <input
          ref="reasonInput"
          v-model="reasonText"
          type="text"
          :placeholder="pending.placeholder"
          :class="INLINE_INPUT + ' flex-1 min-w-[220px]'"
          @keyup.enter="confirmPending"
          @keyup.esc="cancelPending"
        />
        <button type="button" @click="confirmPending" :disabled="pendingBusy || handling || formRef?.submitting" :class="actionClass(pending.kind === 'submit' ? 'primary' : 'danger')">
          <component :is="pending.kind === 'submit' ? Send : X" class="w-3.5 h-3.5" />
          {{ pendingBusy ? '处理中…' : pending.confirmLabel }}
        </button>
        <button type="button" @click="cancelPending" :disabled="pendingBusy" :class="actionClass('ghost')">取消</button>
      </div>

      <!-- 内联提示 (替代 alert)：保存/提交/审批结果与校验错误 -->
      <InlineNotice />

      <div class="bg-surface/95 backdrop-blur rounded-xl border border-outline-variant/40 shadow-sm px-4 py-2 flex items-center gap-2 flex-wrap">
        <span v-if="bottomHint" class="text-[11px] text-outline mr-auto flex items-center gap-1.5">
          <Link class="w-3.5 h-3.5 shrink-0" /> {{ bottomHint }}
        </span>
        <span v-else class="mr-auto"></span>

        <!-- 数据动作 (来自 DynamicForm，权限/状态驱动)：保存 与 提交审批 相互独立 -->
        <template v-if="!viewingHistory">
          <button
            v-for="act in dataActions" :key="act.key"
            type="button"
            @click="act.onClick"
            :disabled="act.disabled || drafting || handling || syncBlocked || (act.key === 'submitApproval' && !submission?.allowed)"
            :title="act.key === 'submitApproval' && !submission?.allowed ? (submission?.reason || '无法确认创建人，暂不能提交') : (act.title || '')"
            :class="actionClass(act.variant)"
          >
            <component :is="iconFor(act.icon)" v-if="act.icon" class="w-3.5 h-3.5" />
            {{ act.label }}
          </button>
        </template>

        <!-- 通过 / 驳回：先保存未保存的可写修改，再推进节点 -->
        <button v-if="canResubmit" type="button" :disabled="handling || formRef?.submitting || pendingBusy" @click="resubmit" :class="actionClass('primary')">重新提交</button>
        <template v-if="canAct">
          <span class="w-px h-5 bg-outline-variant/40 mx-0.5"></span>
          <button
            type="button"
            @click="onPass"
            :disabled="handling || formRef?.submitting || pendingBusy"
            :class="actionClass('success')"
            title="先保存未保存的表单修改，再通过当前审批节点"
          >
            <Check class="w-3.5 h-3.5" /> {{ handling ? '处理中…' : '通过' }}
          </button>
          <button
            type="button"
            @click="onReject"
            :disabled="handling || formRef?.submitting || pendingBusy"
            :class="actionClass('danger')"
            title="先保存未保存的表单修改，再驳回到所选步骤"
          >
            <X class="w-3.5 h-3.5" /> 驳回
          </button>
        </template>

        <!-- 日志抽屉入口 (已保存单据才有日志) -->
        <button
          v-if="recordId != null"
          type="button"
          @click="logOpen = true"
          :class="actionClass('outline')"
        >
          <ScrollText class="w-3.5 h-3.5" /> 日志
        </button>
      </div>
    </div>

    <!-- ===== 日志抽屉：操作流水 / 审批节点 / 审批日志 ===== -->
    <DocumentLogDrawer
      v-model="logOpen"
      :moduleId="moduleId"
      :recordId="recordId"
      :version="selectedVersionNo"
      :role="activeRole"
      :docTitle="moduleTitle"
      :docNumber="docNumber"
    />
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted, nextTick, provide } from 'vue';
import {
  ArrowLeft, Calendar, UserCheck, FileText, Lock, Link,
  Check, X, ScrollText, Save, Send, Copy,
} from 'lucide-vue-next';
import DynamicForm from '../lowcode/DynamicForm.vue';
import InlineNotice from '../common/InlineNotice.vue';
import { actionClass, INLINE_INPUT } from '../../utils/ui';
import { notifySuccess, notifyError, clearNotice } from '../../store/notice';
import ApprovalStepper from './ApprovalStepper.vue';
import { buildApprovalPath } from '../../utils/approvalPath';
import DocumentLogDrawer from './DocumentLogDrawer.vue';
import VersionSwitcher from './VersionSwitcher.vue';
import { dataEngineApi } from '../../api/dataEngine';
import { workflowApi } from '../../api/workflow';
import { versionApi } from '../../api/version';
import { appState, workflowUserToRoleMap } from '../../store/app';
import { getRoleLabel, getUserLabel } from '../../config/identity';
import { useDocStatus } from '../../composables/useDocStatus';
import { docStatusBadgeClass } from '../../utils/docStatus';
import { createDocumentDetailReads } from '../../utils/documentDetailReads';

const props = defineProps({
  moduleId: { type: String, required: true },
  recordId: { type: [String, Number], default: null },
  activeRole: { type: String, default: 'viewer' },
});
const emit = defineEmits(['back', 'save-success', 'changed']);

// 文档级只读快照。动作前、上下文变化或历史版本切换时立即失效；同步检查不缓存。
const selectedVersionNo = ref(null);
const detailContext = () => [props.moduleId, props.recordId, props.activeRole, appState.currentUserRole,
  appState.currentUser, appState.currentWorkflowUser, appState.currentWorkflowRole, appState.simulationMode, appState.refreshTrigger];
const detailReads = createDocumentDetailReads(detailContext, dataEngineApi, workflowApi);
watch(detailContext, detailReads.invalidate, { flush: 'sync' });
provide('documentDetailReads', detailReads);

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
const chainPreview = ref([]);
const configError = ref(false);
const approvalError = ref(false);
const noInstanceKnown = ref(false);
let approvalGeneration = 0;
const handling = ref(false);
const syncPending = ref([]);
const syncLoading = ref(false);
const syncError = ref('');
const submission = ref(null);
const syncBusy = ref(false);
const syncBlocked = computed(() => syncLoading.value || syncError.value || syncPending.value.length > 0);
const syncKind = kind => ({ start: '提交同步', transition: '审批状态同步', edit: '审批编辑同步' }[kind] || '业务同步');
let syncGeneration = 0;
const loadSync = async () => {
  const generation = ++syncGeneration;
  syncPending.value = []; syncError.value = ''; submission.value = null;
  if (!props.moduleId || props.recordId == null) { syncLoading.value = false; return; }
  syncLoading.value = true;
  try {
    const result = await workflowApi.getRecordSyncState(props.moduleId, props.recordId, appState.currentUser || '');
    if (generation === syncGeneration) {
      if (!Array.isArray(result?.pending) || typeof result?.submission?.allowed !== 'boolean') throw new Error('incompatible');
      syncPending.value = result.pending; submission.value = result.submission;
    }
  } catch (error) {
    if (generation === syncGeneration) {
      const status = error.response?.status;
      syncError.value = status === 404 || error.message === 'incompatible'
        ? '后端同步接口不存在或版本不匹配，请联系管理员检查后端版本；为保护数据，暂时禁止操作。'
        : status ? `审批同步状态检查失败（HTTP ${status}），请重试或联系管理员；为保护数据，暂时禁止操作。`
        : '无法连接审批服务，请检查网络或后端服务后重试；为保护数据，暂时禁止操作。';
    }
  } finally { if (generation === syncGeneration) syncLoading.value = false; }
};
const retrySync = async businessNo => {
  syncBusy.value = true;
  try {
    detailReads.invalidate();
    await workflowApi.retrySync(businessNo, props.activeRole);
    detailReads.invalidate();
    formKey.value++;
    await loadAll();
    appState.refreshTrigger++;
    notifySuccess('业务同步已恢复。');
  } catch (error) {
    detailReads.invalidate();
    appState.refreshTrigger++; // 失败也可能已在服务端部分提交，丢弃旧日志
    await loadSync();
    notifyError(error.response?.data?.message || error.message);
  } finally { syncBusy.value = false; }
};

// 路由/鉴权身份 (工作流模拟器)：决定能否办理审批任务
const operator = computed(() =>
  appState.simulationMode === 'user' ? appState.currentWorkflowUser : appState.currentWorkflowRole
);
// 审计/展示操作人 (数据中心当前人员)：保存/提交/审批统一记为该身份，不混用工作流模拟器
const auditOperator = computed(() => appState.currentUser);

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
const selectedVersion = computed(() => versions.value.find(v => Number(v.versionNo) === Number(selectedVersionNo.value)) || null);
const approvalPath = computed(() => buildApprovalPath({ version: selectedVersion.value, panorama: panorama.value, configNodes: chainPreview.value, syncBlocked: !!syncBlocked.value, noInstanceKnown: noInstanceKnown.value, configError: configError.value, loadError: approvalError.value, loading: loadingApproval.value }));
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
  if (panorama.value?.returnedToSubmitter) return '等待提交';
  if (s === 99 && syncBlocked.value) return '审批同步待确认';
  if (s === 99 && Number(selectedVersion.value?.status) !== 99) return '审批同步待确认';
  if (s === 99) return '审批完结';
  if (s === -99) return '取消';
  if (activeNode.value) return `${activeNode.value.name}中`;
  if (Number(selectedVersion.value?.status) === 99 && syncBlocked.value) return '审批同步待确认';
  if (!selectedVersion.value || (Number(selectedVersion.value.status) === 99 && !panorama.value)) return '流程状态未知';
  return formatStatus(selectedVersion.value?.status ?? mainRow.value.status ?? 0);
});
const headerBadgeClass = computed(() => {
  const s = macroStatus.value;
  if (s === 99 && (syncBlocked.value || Number(selectedVersion.value?.status) !== 99)) return docStatusBadgeClass(1);
  if (s === 99 || s === -99) return docStatusBadgeClass(s);
  if (activeNode.value || (Number(selectedVersion.value?.status) === 99 && (syncBlocked.value || !panorama.value))) return docStatusBadgeClass(1);
  return docStatusBadgeClass(selectedVersion.value?.status ?? mainRow.value.status ?? 0);
});

// ---------- 底部动作 ----------
const dataActions = computed(() => formRef.value?.bottomActions || []);
const bottomHint = computed(() => {
  if (viewingHistory.value) return `历史版本 v${selectedVersionNo.value} 只读`;
  return formRef.value?.statusHint || '';
});
const iconFor = (name) => ({ Save, Send, Copy }[name] || Save);

// ---------- 内联确认 (替代 window.prompt 弹窗)：提交审批事由 / 驳回理由 ----------
const pending = ref(null);      // { kind: 'submit'|'reject', title, placeholder, confirmLabel, data }
const reasonText = ref('');
const rejectTarget = ref(0);
const pendingBusy = ref(false);
const drafting = ref(false);    // 保存变更草稿进行中
const reasonInput = ref(null);

const askReason = (kind, opts) => {
  clearNotice();
  pending.value = { kind, ...opts };
  reasonText.value = opts.defaultText || '';
  nextTick(() => reasonInput.value?.focus());
};
const cancelPending = () => { pending.value = null; reasonText.value = ''; };
const confirmPending = async () => {
  const p = pending.value;
  if (!p || pendingBusy.value || handling.value || formRef.value?.submitting) return;
  pendingBusy.value = true;
  try {
    if (p.kind === 'submit') await startProcess(p.data, reasonText.value.trim() || p.defaultText);
    else if (!await handleTask(p.data.task, 'REJECT', reasonText.value.trim() || p.defaultText, rejectTarget.value)) return;
    cancelPending();
  } finally {
    pendingBusy.value = false;
  }
};

// ---------- 办理权限 (与审批中心一致：管理员放行 + 指派对象精确匹配) ----------
const canHandle = (task) => {
  if (Number(task.nodeId) === 0) return task.assigneeType === 'user' && appState.currentWorkflowUser === task.assignee && appState.currentUser === task.assignee;
  if (appState.simulationMode === 'role' && appState.currentWorkflowRole === 'admin') return true;
  if (appState.simulationMode === 'user' && workflowUserToRoleMap[appState.currentWorkflowUser] === 'admin') return true;
  if (task.assigneeType === 'role') return appState.currentWorkflowRole === task.assignee;
  if (task.assigneeType === 'user') return appState.currentWorkflowUser === task.assignee;
  return false;
};
const handleableTasks = computed(() =>
  (panorama.value?.tasks || []).filter(t => t.status === 'PENDING' && canHandle(t))
);
// 历史实例可能留有旧版未作废的待办；实例结束后不得显示办理按钮。
const submitterTask = computed(() => handleableTasks.value.find(t => Number(t.nodeId) === 0));
const approvalTasks = computed(() => handleableTasks.value.filter(t => Number(t.nodeId) !== 0));
const canResubmit = computed(() => Number(macroStatus.value) === 1 && !syncBlocked.value && !viewingHistory.value && !!submitterTask.value);
const canAct = computed(() => Number(macroStatus.value) === 1 && !syncBlocked.value && !viewingHistory.value && approvalTasks.value.length > 0);
const rejectTargets = computed(() => {
  const nodes = panorama.value?.nodes || [];
  const index = nodes.findIndex(n => n.id === approvalTasks.value[0]?.nodeId);
  const visited = new Set((panorama.value?.tasks || []).map(t => Number(t.nodeId)));
  return [{ id: 0, name: '等待提交（创建人）' }, ...nodes.slice(0, Math.max(0, index)).filter(n => visited.has(Number(n.id))).map(n => ({ id: n.id, name: n.name }))];
});
const resubmit = async () => {
  if (!submitterTask.value || !formRef.value) return;
  handling.value = true;
  try {
    if (!await formRef.value.saveApprovalEdit()) return;
    detailReads.invalidate();
    await workflowApi.resubmit(selectedBizNo.value, { taskId: submitterTask.value.id, userId: operator.value, operator: auditOperator.value });
    detailReads.invalidate();
    await loadAll(); formKey.value++; appState.refreshTrigger++; notifySuccess('已重新提交，流程从第一步开始审批。'); emit('changed');
  } catch (e) { detailReads.invalidate(); appState.refreshTrigger++; await loadSync(); notifyError(e.response?.data?.message || e.message); }
  finally { handling.value = false; }
};

const onPass = async () => {
  const task = approvalTasks.value[0];
  if (!task) return;
  clearNotice();
  await handleTask(task, 'PASS', '同意');
};
// 驳回理由改为底部内联输入 (不弹窗)
const onReject = () => {
  const task = approvalTasks.value[0];
  if (!task) return;
  rejectTarget.value = rejectTargets.value[rejectTargets.value.length - 1]?.id ?? 0;
  askReason('reject', {
    title: '驳回理由', placeholder: '请填写退回理由',
    confirmLabel: '确认驳回', defaultText: '不同意', data: { task },
  });
};
const handleTask = async (task, action, comment, targetNodeId) => {
  if (handling.value || syncBlocked.value || viewingHistory.value || !selectedBizNo.value || !formRef.value || formRef.value.submitting) return false;
  const businessNo = selectedBizNo.value;
  const userId = operator.value;
  const auditUser = auditOperator.value;
  const versionNo = selectedVersionNo.value;
  const recordId = props.recordId;
  const moduleId = props.moduleId;
  let saved = false;
  handling.value = true;
  try {
    const prepared = await formRef.value.prepareApprovalAction(businessNo);
    if (!prepared.ok) { await loadSync(); return false; }
    saved = prepared.saved;
    if (operator.value !== userId || auditOperator.value !== auditUser || selectedVersionNo.value !== versionNo || props.recordId !== recordId || props.moduleId !== moduleId || viewingHistory.value) {
      throw new Error('操作身份或单据版本已变化，请核对后重新操作。');
    }
    detailReads.invalidate();
    await workflowApi.handleTask(businessNo, {
      taskId: task.id, action, comment, targetNodeId, userId, operator: auditUser,
    });
    detailReads.invalidate();
    await loadApproval();
    await loadVersions();
    formKey.value++;            // 重挂载表单：status 变化后重新计算锁定/可编辑
    appState.refreshTrigger++;  // 刷新日志抽屉
    notifySuccess(action === 'PASS' ? '已通过当前审批节点。' : '已退回，等待前序步骤处理。');
    emit('changed');
    return true;
  } catch (e) {
    detailReads.invalidate();
    appState.refreshTrigger++;
    await loadSync();
    const detail = e.response?.data?.message || e.message;
    notifyError(saved ? `表单修改已保存；审批结果请核对：${detail}` : detail);
    return false;
  } finally {
    handling.value = false;
  }
};

// ---------- 数据加载 ----------
const loadMeta = async () => {
  meta.value = await detailReads.getModuleMeta(props.moduleId);
  mainTableName.value = meta.value?.mainTable?.tableName || '';
};
let headerGeneration = 0;
const loadHeaderRow = async () => {
  const generation = ++headerGeneration;
  if (props.recordId === null || props.recordId === undefined) { mainRow.value = {}; return; }
  try {
    const payload = { id: props.recordId, with: [
      ...(meta.value?.subTables || []).map(s => ({ tableName: s.tableName })),
      ...(meta.value?.relations || []).map(r => ({ tableName: r.rightTable })),
      ...(meta.value?.joinTables || []).map(j => ({ tableName: j.tableName })),
    ] };
    if (viewingHistory.value) payload.version = Number(selectedVersionNo.value);
    const detail = await detailReads.query(props.moduleId, payload, props.activeRole);
    if (generation === headerGeneration) mainRow.value = detail?.[mainTableName.value] || {};
  } catch (e) { if (generation === headerGeneration) mainRow.value = {}; }
};
const loadApproval = async () => {
  const generation = ++approvalGeneration;
  if (!props.moduleId || !mainTableName.value || props.recordId === null || props.recordId === undefined) {
    instances.value = []; selectedBizNo.value = ''; panorama.value = null; return;
  }
  loadingApproval.value = true;
  approvalError.value = false;
  noInstanceKnown.value = false;
  selectedBizNo.value = '';
  panorama.value = null;
  try {
    const found = await detailReads.getInstances({ moduleId: props.moduleId, targetEntity: mainTableName.value, targetRecordId: String(props.recordId) });
    if (!Array.isArray(found)) throw new Error('流程实例响应无效');
    if (generation !== approvalGeneration) return;
    instances.value = found;
    const version = selectedVersion.value;
    let biz = version?.businessNo && found.some(i => i.businessNo === version.businessNo) ? version.businessNo : '';
    // 旧数据没有 submit 证据时，仅当前在途工作版本与唯一在途实例可可靠对应。
    if (!biz && version?.isCurrent && !version?.businessNo && !version?.businessNoAmbiguous) {
      const active = found.filter(i => Number(i.macroStatus) === 1);
      if (active.length === 1 && ((Number(version.status) > 0 && Number(version.status) < 99) || (Number(version.status) === 0 && active[0].returnedToSubmitter))) biz = active[0].businessNo;
    }
    selectedBizNo.value = biz;
    noInstanceKnown.value = !biz && version?.isCurrent && !version?.businessNo && !version?.businessNoAmbiguous && !found.some(i => Number(i.macroStatus) === 1);
    const result = biz ? await workflowApi.getPanorama(biz) : null;
    if (generation === approvalGeneration) {
      if (biz && !result) throw new Error('流程不存在');
      panorama.value = result;
    }
  } catch (e) {
    if (generation === approvalGeneration) { console.warn('[DocumentView] 加载审批链失败:', e); approvalError.value = true; selectedBizNo.value = ''; panorama.value = null; }
  } finally { if (generation === approvalGeneration) loadingApproval.value = false; }
};
const loadVersions = async () => {
  if (props.recordId === null || props.recordId === undefined) { versions.value = []; selectedVersionNo.value = null; return; }
  try {
    versions.value = await versionApi.listVersions(props.moduleId, props.recordId, props.activeRole) || [];
    const cur = versions.value.find(v => v.isCurrent)?.versionNo ?? versions.value[0]?.versionNo ?? null;
    if (selectedVersionNo.value === null || !versions.value.some(v => Number(v.versionNo) === Number(selectedVersionNo.value))) {
      selectedVersionNo.value = cur;
    }
  } catch (e) { versions.value = []; }
};
const loadConfig = async () => {
  try { const v = await workflowApi.getConfig(props.moduleId); chainPreview.value = v?.nodes || []; configError.value = false; }
  catch { chainPreview.value = []; configError.value = true; }
};
const reloadApproval = async () => { detailReads.invalidate(); await Promise.all([loadConfig(), loadApproval()]); };
const loadAll = async () => {
  await loadMeta();
  await Promise.all([loadHeaderRow(), loadVersions(), loadSync(), loadConfig()]);
  await loadApproval();
};

// 提交变更审批：以当前工作流身份发起 UPDATE 流程 (与列表页原契约一致)。
// 冻结单据「变更」(isChange)：后端 beginChange 复刻当前版本 + 应用提案 → 立即生成新版本行 (审批中)。
// 点击「提交审批」→ 底部内联填写事由 (不弹窗)，确认后才真正发起流程。
const onSubmitApproval = ({ mainTable, recordId, payload, isChange }) => {
  if (syncBlocked.value || !submission.value?.allowed) { notifyError(submission.value?.reason || '无法确认创建人，暂不能提交'); return; }
  askReason('submit', {
    title: '变更事由',
    placeholder: isChange ? '填写变更事由（基于当前版本生成新版本并提交审批）' : '填写变更事由（提交后进入审批，通过后才写入业务表）',
    confirmLabel: '确认提交',
    defaultText: '业务数据变更申请',
    data: { mainTable, recordId, payload, isChange },
  });
};

const startProcess = async ({ mainTable, recordId, payload, isChange }, reason) => {
  try {
    detailReads.invalidate();
    await workflowApi.startProcess({
      moduleId: props.moduleId,
      targetEntity: mainTable,
      targetRecordId: String(recordId),
      actionType: 'UPDATE',
      reason,
      payload,
      submitterId: auditOperator.value,   // 提交人 = 数据中心当前人员 (审计统一)
    });
    detailReads.invalidate();
    selectedVersionNo.value = null;
    formKey.value++;            // 重挂载表单：加载新生成的在途版本并退出变更模式
    await loadAll();
    appState.refreshTrigger++;
    notifySuccess(isChange
      ? '已生成新版本并提交审批，原归档版本保持不变。'
      : '已提交审批，审批通过后将自动写入业务表。');
    emit('changed');
  } catch (e) {
    detailReads.invalidate();
    appState.refreshTrigger++;
    await loadSync();
    notifyError(e.response?.data?.message || e.message);
  }
};

// 「保存草稿」(变更副本)：只落库为草稿新版本，不发起审批；保存后可继续编辑或再点「提交审批」。
const onSaveChangeDraft = async ({ recordId, payload }) => {
  drafting.value = true;
  try {
    detailReads.invalidate();
    const res = await versionApi.saveChangeDraft(props.moduleId, recordId, payload, auditOperator.value, props.activeRole);
    detailReads.invalidate();
    selectedVersionNo.value = null;
    formKey.value++;
    await loadAll();
    appState.refreshTrigger++;
    notifySuccess(`已保存为等待提交 v${res?.versionNo ?? ''}，可继续编辑或提交审批。`);
    emit('changed');
  } catch (e) {
    detailReads.invalidate();
    appState.refreshTrigger++;
    notifyError(e.response?.data?.message || e.message);
  } finally {
    drafting.value = false;
  }
};

// 普通保存：留在当前单据 (便于接着「提交审批」)，仅刷新头部/版本/审批上下文。
const onSaved = async (id) => {
  emit('save-success', id);
  // 新建：父层切换到新单据 id，由 recordId watcher 统一重载
  if (id !== null && id !== undefined && String(id) !== String(props.recordId)) return;
  // 已有单据保存：表单已原地回读，这里只刷新头部/版本/审批上下文，不重挂载表单 (保存仅更新内容)
  appState.refreshTrigger++;
};

watch(() => [props.moduleId, props.recordId], () => {
  ++approvalGeneration; panorama.value = null; selectedBizNo.value = ''; noInstanceKnown.value = false;
  selectedVersionNo.value = null;
  mainTableName.value = '';
  formKey.value++;
  loadAll();
});
watch(() => appState.currentUser, () => { loadSync(); });
watch(() => appState.refreshTrigger, async () => {
  await loadHeaderRow();
  await loadVersions();
  await loadApproval();
  await loadSync();
});
// 版本切换需重挂载表单 (DynamicForm 仅在加载时读取 version)；跳过初始 null→当前版本 的首次赋值，避免重复挂载。
watch(selectedVersionNo, (nv, ov) => { if (ov !== null && nv !== ov) { detailReads.invalidate(); formKey.value++; loadHeaderRow(); loadApproval(); } }, { flush: 'sync' });

onMounted(loadAll);
</script>
