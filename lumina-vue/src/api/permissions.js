import client from './client';

/**
 * 字段权限 API (位掩码列级权限)
 * 旧的 /permissions/module/* 权限节点链路 (sys_permission_config) 已随旧引擎移除。
 */
export const permissionsApi = {
  /**
   * 获取全局物理字段权限配置
   * GET /api/admin/permission/global/:roleCode
   */
  getGlobalPermissions(roleCode) {
    return client.get(`/admin/permission/global/${roleCode}`);
  },

  /**
   * 批量更新全局物理字段权限配置
   * POST /api/admin/permission/field/batch
   */
  updateGlobalPermissions(roleCode, tables) {
    return client.post(`/admin/permission/field/batch`, { roleCode, tables });
  }
};
