import { ref, computed, watch, toValue } from 'vue';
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
  const approvalBusinessNo = ref(null);
  const pendingTasks = ref([]);
  let metaModuleId = null;
  let mainTableName = '';

  const ensureMainTable = async (moduleId) => {
    if (metaModuleId === moduleId && mainTableName) return mainTableName;
    const meta = await dataEngineApi.getModuleMeta(moduleId);
    mainTableName = meta?.mainTable?.tableName || '';
    metaModuleId = moduleId;
    return mainTableName;
  };

  const load = async () => {
    approvalBusinessNo.value = null;
    pendingTasks.value = [];
    const moduleId = toValue(moduleIdSource);
    const recordId = toValue(recordIdSource);
    if (!moduleId || recordId === null || recordId === undefined) return;
    try {
      const entity = await ensureMainTable(moduleId);
      if (!entity) return;
      const instances = await workflowApi.getInstances({
        moduleId, targetEntity: entity, targetRecordId: String(recordId),
      }) || [];
      const inflight = instances.find(i => Number(i.macroStatus) === 1);
      if (!inflight) return;
      const tasks = await workflowApi.getTasks(inflight.businessNo) || [];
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
      console.warn('[useApprovalEdit] 加载审批上下文失败:', e);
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
    { immediate: true }
  );

  const returnedToSubmitter = computed(() => pendingTasks.value.some(t => Number(t.nodeId) === 0));
  return { approvalEditable, approvalRole, approvalBusinessNo, currentNodeName, returnedToSubmitter, reloadApproval: load };
}
