import client from './client';

export const auditApi = {
  getDocumentLogs(moduleId, recordId, role, version = null) {
    return client.get(`/document/${moduleId}/${recordId}/logs`, {
      headers: { 'X-Role': role || 'viewer' },
      params: version != null ? { version } : {},
    });
  },
  getUnresolvedCount(moduleId, recordId) {
    return client.get(`/audit/${moduleId}/${recordId}/unresolved-count`);
  },
  getBaseline(moduleId, recordId, role, version = null) {
    return client.get(`/audit/${moduleId}/${recordId}/baseline`, {
      headers: role ? { 'X-Role': role } : {},
      params: version != null ? { version } : {},
    });
  },
  /** 字段级完整审计日志 (按变更先后)，按角色脱敏 */
  getLog(moduleId, recordId, role, version = null) {
    return client.get(`/audit/${moduleId}/${recordId}/log`, {
      headers: role ? { 'X-Role': role } : {},
      params: version != null ? { version } : {},
    });
  },

  /** 基于 status 的汇总日志 (statusHistory + 按 ref_id 聚合批次) */
  getStatusSummary(moduleId, recordId, role, version = null) {
    return client.get(`/audit/${moduleId}/${recordId}/status-summary`, {
      headers: role ? { 'X-Role': role } : {},
      params: version != null ? { version } : {},
    });
  },
};
