import { setView } from './app';
import { setActiveModule } from './modules';
import { fetchWorkflowInstances } from './workflow';

/**
 * Coordination Action: updateView
 * Orchestrates navigation and data fetching across multiple domain stores.
 *
 * 说明：模块结构由配置页自行调用 dataEngineApi.getModuleMeta 加载，
 * 字段权限页自行调用 permissionsApi.getGlobalPermissions 加载；
 * 这里只做视图状态与跨页共享数据 (当前模块 / 流程实例) 的协调。
 */
export const updateView = async (view, module = null) => {
  setView(view);

  if (view === 'workflow-list') {
    await fetchWorkflowInstances();
  }

  if (module && module.id) {
    setActiveModule(module);
  }
};
