import client from './client';

export const versionApi = {
  /** 单据版本历史列表 */
  listVersions(moduleId, recordId) {
    return client.get(`/document/${moduleId}/${recordId}/versions`);
  },

  /** 版本详情 (引擎查询业务版本行，按角色脱敏 + patch) */
  getVersion(moduleId, recordId, versionNo, role) {
    return client.get(`/document/${moduleId}/${recordId}/versions/${versionNo}`, {
      headers: role ? { 'X-Role': role } : {},
    });
  },

  /** 还原历史版本 (前向操作，生成新版本) */
  restoreVersion(moduleId, recordId, versionNo, operator) {
    return client.post(`/document/${moduleId}/${recordId}/versions/${versionNo}/restore`, { operator });
  }
};
