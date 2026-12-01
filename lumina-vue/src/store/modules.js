import { reactive } from 'vue';
import { modulesApi } from '../api/modules';
import { setLoading } from './app';

/**
 * 模块列表共享状态。
 * 模块结构设计 (主表/从表/关联/字段) 由配置页直接调用 dataEngineApi.getModuleMeta，
 * 旧的 entities/mappings 配置缓存链路已随旧引擎移除。
 */
export const modulesState = reactive({
  list: [],
  activeModule: null
});

export const setActiveModule = (module) => {
  modulesState.activeModule = module;
};

export const fetchModules = async () => {
  try {
    setLoading(true);
    const modules = await modulesApi.getAll() || [];
    modulesState.list = modules.map(m => ({
      ...m,
      active: !!m.active
    }));
  } catch (e) {
    console.error('[Store:Modules] Fetch failed:', e);
  } finally {
    setLoading(false);
  }
};

export const addModule = async (moduleData) => {
  try {
    setLoading(true);
    const payload = {
      ...moduleData,
      primaryEntity: { name: moduleData.entity, desc: moduleData.desc || '主表' },
      count: 0,
      active: true
    };
    const data = await modulesApi.create(payload);

    if (data) {
      const finalModule = { ...moduleData, ...data, active: !!(data.active ?? true) };
      modulesState.list.unshift(finalModule);
      return true;
    }
  } catch (e) {
    console.error('[Store:Modules] Add failed:', e);
  } finally {
    setLoading(false);
  }
  return false;
};

export const deleteModule = async (moduleId) => {
  if (!confirm('确定要删除该模块吗？此操作不可逆。')) return false;
  try {
    setLoading(true);
    await modulesApi.delete(moduleId);
    modulesState.list = modulesState.list.filter(m => m.id !== moduleId);
    if (modulesState.activeModule?.id === moduleId) {
      modulesState.activeModule = null;
    }
    return true;
  } catch (e) {
    console.error('[Store:Modules] Delete failed:', e);
    return false;
  } finally {
    setLoading(false);
  }
};
