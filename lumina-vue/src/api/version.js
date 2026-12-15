import client from './client';

export const versionApi = {
  /** 单据版本历史列表 */
  listVersions(moduleId, recordId, role = 'viewer') {
    return client.get(`/document/${moduleId}/${recordId}/versions`, { headers: { 'X-Role': role } });
  },

  /** 版本详情 (引擎查询业务版本行，按角色脱敏 + patch) */
  getVersion(moduleId, recordId, versionNo, role) {
    return client.get(`/document/${moduleId}/${recordId}/versions/${versionNo}`, {
      headers: role ? { 'X-Role': role } : {},
    });
  },

  /**
   * 保存变更草稿 (冻结单据的变更副本 → status=0 草稿新版本)，不发起审批。
   * 与「提交审批」拆分：先保存草稿，再单独提交。
   */
  saveChangeDraft(moduleId, recordId, payload, operator, role) {
    return client.post(`/document/${moduleId}/${recordId}/change-draft`, { payload, operator }, {
      headers: role ? { 'X-Role': role } : {},
    });
  },

  /** 还原历史版本 (前向操作，生成新版本) */
  restoreVersion(moduleId, recordId, versionNo, operator) {
    return client.post(`/document/${moduleId}/${recordId}/versions/${versionNo}/restore`, { operator });
  }
};
