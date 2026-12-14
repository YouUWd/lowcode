import client from './client';

/**
 * 模块注册与物理表绑定 API。
 * 模块结构设计统一走 dataEngineApi.getModuleMeta (/module/:id/meta)；
 * 旧的 getById/entities/mappings 字段映射链路已随旧引擎移除。
 */
export const modulesApi = {
  /**
   * 获取所有模块
   */
  getAll() {
    return client.get('/modules');
  },

  /**
   * 创建新模块
   */
  create(data) {
    return client.post('/modules', data);
  },

  /**
   * 更新模块
   */
  update(id, data) {
    return client.put(`/modules/${id}`, data);
  },

  /**
   * 删除模块
   */
  delete(id) {
    return client.delete(`/modules/${id}`);
  },

  /**
   * 推断两张表之间的关联关系
   */
  inferRelation(source, target) {
    return client.get('/modules/relations/infer', { params: { source, target } });
  },

  /**
   * 同步所有关联实体 (保留主表，整体替换其余绑定)
   */
  syncEntities(moduleId, entities) {
    return client.put(`/modules/${moduleId}/entities`, { entities });
  },

  /**
   * 添加关联实体绑定
   */
  addEntity(moduleId, entityData) {
    return client.post(`/modules/${moduleId}/entities`, entityData);
  },

  /**
   * 删除关联实体绑定 (entityId 即 table_meta_id)
   */
  deleteEntity(moduleId, entityId) {
    return client.delete(`/modules/${moduleId}/entities/${entityId}`);
  }
};
