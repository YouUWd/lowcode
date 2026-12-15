import { createScopedReadCache } from './scopedReadCache.js';

// 只服务当前详情视图；角色、身份、单据或刷新变化必须使整个快照失效。
// 流程实例是单据级数据：初次确定版本时可共享，之后切换版本由调用方显式失效。
export function createDocumentDetailReads(context, dataApi, workflowApi) {
  const cache = createScopedReadCache(context);
  const get = (name, args, load) => cache.get(name, args, load);
  return {
    getModuleMeta: (...args) => get('meta', args, () => dataApi.getModuleMeta(...args)),
    getRelationOptions: (...args) => get('relationOptions', args, () => dataApi.getRelationOptions(...args)),
    getReferenceOptions: (...args) => get('referenceOptions', args, () => dataApi.getReferenceOptions(...args)),
    query: (...args) => get('query', args, () => dataApi.query(...args)),
    getInstances: (...args) => get('instances', args, () => workflowApi.getInstances(...args)),
    invalidate: cache.clear,
  };
}
