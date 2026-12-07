import client from './client';

export const workflowApi = {
  getRecordSyncState(moduleId, recordId, userId) {
    return client.get(`/workflow/sync-record/${moduleId}/${recordId}`, { params: { userId } });
  },
  retrySync(businessNo, role) {
    return client.post(`/workflow/sync/${businessNo}/retry`, {}, { headers: { 'X-Role': role } });
  },
  /**
   * 获取流程实例列表 (可按 moduleId/targetEntity/targetRecordId 过滤到具体单据)
   */
  getInstances(params) {
    return client.get('/workflow/instances', { params });
  },

  /**
   * 获取流程全景视图（详情）
   */
  getPanorama(businessNo) {
    return client.get(`/workflow/panorama/${businessNo}`);
  },

  /**
   * 获取单据当前活跃任务
   */
  getTasks(businessNo) {
    return client.get(`/workflow/tasks/${businessNo}`);
  },

  /**
   * 单据级审批节点日志 (跨实例汇总 sys_approval_log：发起/通过/驳回/编辑)
   */
  getRecordLog(moduleId, recordId) {
    return client.get(`/workflow/record-log/${moduleId}/${recordId}`);
  },

  /**
   * 变更内容对比 (修改前→修改后)，按角色脱敏
   */
  getChanges(businessNo, roleCode) {
    return client.get(`/workflow/changes/${businessNo}`, {
      headers: { 'X-Role': roleCode }
    });
  },

  /**
   * 发起审批流程
   */
  startProcess(payload) {
    return client.post('/workflow/start', payload);
  },

  /**
   * 处理节点任务 (同意/驳回)
   */
  handleTask(businessNo, data) {
    return client.post(`/workflow/handle/${businessNo}`, data);
  },

  resubmit(businessNo, data) { return client.post(`/workflow/resubmit/${businessNo}`, data); },

  /**
   * 审批中编辑：当前审批节点相关人员 (有编辑权限) 修改在途表单，待下一节点确认 (不推进节点)
   */
  updateProposal(businessNo, payload, userId, comment, operator) {
    return client.post(`/workflow/proposal/${businessNo}`, { payload, userId, comment, operator });
  },

  /**
   * 模拟数据变更触发回退 (可指定目标分支 branchId)
   */
  mockDataChange(businessNo, branchId) {
    return client.post(`/workflow/mock-data-change/${businessNo}`, branchId ? { branchId } : {});
  },

  /**
   * 读取模块审批链配置 (设计器加载)
   */
  getConfig(moduleId) {
    return client.get(`/workflow/config/${moduleId}`);
  },

  /**
   * 保存模块审批链配置 (设计器发布)
   */
  saveConfig(moduleId, nodes) {
    return client.put(`/workflow/config/${moduleId}`, { nodes });
  }
};
