import { reactive } from 'vue';
import { workflowApi } from '../api/workflow';
import { setLoading } from './app';

export const workflowState = reactive({
  instances: [],
  currentDetail: null,
  activeTasks: []
});

// 审批链配置缓存（按模块）：供单据状态规范化显示在途节点名（如「订单主管审批中」）。
// byModule[moduleId] = 按链顺序的节点数组 [{ id, name, type, ... }]（getModuleConfig 返回结构）。
export const chainConfigState = reactive({ byModule: {} });
const chainPending = {};

/** 加载并缓存模块审批链节点（去重并发）；force=true 强制刷新（设计器发布后）。 */
export const ensureChainNodes = (moduleId, force = false) => {
  if (!moduleId) return Promise.resolve([]);
  if (!force && chainConfigState.byModule[moduleId]) {
    return Promise.resolve(chainConfigState.byModule[moduleId]);
  }
  if (!chainPending[moduleId]) {
    chainPending[moduleId] = workflowApi.getConfig(moduleId)
      .then(cfg => { chainConfigState.byModule[moduleId] = cfg?.nodes || []; })
      .catch(e => {
        console.warn('[Store:Workflow] 审批链配置加载失败:', e);
        chainConfigState.byModule[moduleId] = [];
      })
      .finally(() => { delete chainPending[moduleId]; });
  }
  return chainPending[moduleId];
};

/** 失效缓存（审批链配置变更后调用，下次读取重新拉取）。 */
export const invalidateChainNodes = (moduleId) => {
  if (moduleId) delete chainConfigState.byModule[moduleId];
};

export const fetchWorkflowInstances = async () => {
  try {
    setLoading(true);
    const data = await workflowApi.getInstances();
    workflowState.instances = data;
    return data;
  } catch (e) {
    console.error('[Store:Workflow] Fetch instances failed:', e);
  } finally {
    setLoading(false);
  }
};

export const fetchWorkflowDetail = async (businessNo) => {
  try {
    const data = await workflowApi.getPanorama(businessNo);
    workflowState.currentDetail = data;
    
    // Refresh active tasks
    workflowState.activeTasks = (data.tasks || []).filter(t => t.status === 'PENDING').map(t => {
      const node = data.nodes.find(n => n.id == t.nodeId);
      return { 
        ...t, 
        nodeConfig: node ? { node_name: node.name, node_type: node.type, role_target: node.role } : { node_name: Number(t.nodeId) === 0 ? '等待提交（创建人）' : '未知' }
      };
    });
    
    return data;
  } catch (e) {
    console.error(`[Store:Workflow] Fetch detail failed for ${businessNo}:`, e);
  }
};

export const submitWorkflowTask = async (businessNo, taskId, action, comment, userId, targetNodeId) => {
  try {
    await workflowApi.handleTask(businessNo, { taskId, action, comment, userId, targetNodeId });
    await fetchWorkflowDetail(businessNo);
    return true;
  } catch (e) {
    console.error('[Store:Workflow] Task handling failed:', e);
    return false;
  }
};
