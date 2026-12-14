import client from './client';

/**
 * 身份名录 API (用户注册表 sys_user + 角色 role)。
 * 前端名录由接口加载，替代硬编码模拟身份。
 */
export const identityApi = {
  /** 用户名录 */
  getUsers() {
    return client.get('/identity/users');
  },

  /** 角色名录 */
  getRoles() {
    return client.get('/identity/roles');
  },

  /** 完整名录 (用户 + 角色) */
  getDirectory() {
    return client.get('/identity/directory');
  }
};
