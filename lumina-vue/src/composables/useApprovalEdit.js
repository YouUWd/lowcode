import { ref, computed, watch, toValue, inject } from 'vue';
import { workflowApi } from '../api/workflow';
import { dataEngineApi } from '../api/dataEngine';
import { appState, workflowUserToRoleMap } from '../store/app';

/**
 * 审批中编辑上下文（参考 Order 审批链设计）。
 *
 * 判定「当前审批节点的相关人员」：加载该单据的在途流程实例 (macroStatus=1) 与待办任务，
 * 若当前工作流身份 (角色/人员模拟) 可办理某个待办任务，则允许其在有编辑权限时编辑在途表单，
 * 编辑保存更新提案，待下一节点确认。办理判定与 RecordApprovalPanel.canHandle 一致。
 *
 * @param moduleIdSource ref | getter | string
 * @param recordIdSource ref | getter | number|string
 */
export function useApprovalEdit(moduleIdSource, recordIdSource) {
  const detailReads = inject('documentDetailReads', dataEngineApi);
  const approvalBusinessNo = ref(null);
  const pendingTasks = ref([]);
  let generation = 0;

  const load = async () => {
    const current = ++generation;
    approvalBusinessNo.value = null;
    pendingTasks.value = [];
    const moduleId = toValue(moduleIdSource);
    const recordId = toValue(recordIdSource);
    if (!moduleId || recordId === null || recordId === undefined) return;
    try {
      const meta = await detailReads.getModuleMeta(moduleId);
      if (current !== generation) return;
      const entity = meta?.mainTable?.tableName;
      if (!entity) return;
      const instances = await (detailReads.getInstances || workflowApi.getInstances)({
        moduleId, targetEntity: entity, targetRecordId: String(recordId),
      });
      if (current !== generation) return;
      if (!Array.isArray(instances)) throw new Error('流程实例响应无效');
      const active = instances.filter(i => Number(i.macroStatus) === 1);
      if (active.length !== 1 || !active[0].businessNo) return;
      const inflight = active[0];
      // 此接口校验待办对应可信审批链，不可用全景中的原始任务替代。
      const tasks = await workflowApi.getTasks(inflight.businessNo);
      if (current !== generation) return;
      if (!Array.isArray(tasks)) throw new Error('待办响应无效');
      pendingTasks.value = tasks
        .filter(t => t.status === 'PENDING')
        .map(t => ({
          id: t.id,
          assignee: t.assignee,
          assigneeType: t.assignee_type || t.assigneeType,
          nodeId: t.node_id ?? t.nodeId,
          nodeName: t.nodeConfig?.node_name || '',
        }));
      approvalBusinessNo.value = inflight.businessNo;
    } catch (e) {
      if (current === generation) console.warn('[useApprovalEdit] 加载审批上下文失败:', e);
    }
  };

  // 办理权限：管理员放行 + 指派对象精确匹配 (与审批面板一致)
  const canHandleTask = (task) => {
    if (Number(task.nodeId) === 0) return task.assigneeType === 'user' && appState.currentWorkflowUser === task.assignee && appState.currentUser === task.assignee;
    if (appState.simulationMode === 'role' && appState.currentWorkflowRole === 'admin') return true;
    if (appState.simulationMode === 'user' && workflowUserToRoleMap[appState.currentWorkflowUser] === 'admin') return true;
    if (task.assigneeType === 'role') return appState.currentWorkflowRole === task.assignee;
    if (task.assigneeType === 'user') return appState.currentWorkflowUser === task.assignee;
    return false;
  };

  /** 当前工作流身份是否为当前审批节点相关人员 (可办理待办任务)。 */
  const approvalEditable = computed(() => pendingTasks.value.some(canHandleTask));
  /** 审批中编辑时用于字段权限的有效角色 = 当前工作流角色 (审批角色已授予编辑权限)。 */
  const approvalRole = computed(() => appState.currentWorkflowRole);
  /** 当前可办理节点名 (用于表单提示，如「订单主管审批」)。 */
  const currentNodeName = computed(() =>
    pendingTasks.value.find(canHandleTask)?.nodeName || pendingTasks.value[0]?.nodeName || ''
  );

  watch(
    [
      () => toValue(moduleIdSource), () => toValue(recordIdSource),
      () => appState.refreshTrigger,
      () => appState.currentWorkflowRole, () => appState.currentWorkflowUser, () => appState.currentUser, () => appState.simulationMode,
    ],
    load,
    { immediate: true, flush: 'sync' }
  );

  const returnedToSubmitter = computed(() => pendingTasks.value.some(t => Number(t.nodeId) === 0));
  return { approvalEditable, approvalRole, approvalBusinessNo, currentNodeName, returnedToSubmitter, reloadApproval: load };
}
