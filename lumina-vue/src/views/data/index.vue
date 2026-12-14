<template>
  <div class="p-8 space-y-6 w-full font-inter animate-in fade-in duration-300">
    <!-- Dynamic Content Area -->
    <div>
      <!-- List Mode -->
      <DynamicTable 
        v-if="viewMode === 'list' && selectedModuleId"
        :moduleId="selectedModuleId" 
        :modulesList="modulesList"
        :activeRole="appState.currentUserRole"
        @update:moduleId="selectedModuleId = $event"
        @create="handleCreate"
        @edit="handleEdit"
        @delete-success="handleDeleteSuccess"
      />

      <!-- Module Loading / Empty State -->
      <div v-else-if="!selectedModuleId" class="bg-surface rounded-2xl border border-outline-variant/30 p-16 text-center text-on-surface-variant text-sm">
        {{ modulesList.length === 0 ? '正在加载模块列表，或暂无可用模块...' : '请选择模块' }}
      </div>

      <!-- Record Mode: 单据审批视图 (顶部审批节点 stepper + 分页签内容 + 底部通过/驳回/日志) -->
      <DocumentView
        v-else
        :moduleId="selectedModuleId"
        :recordId="editingRecordId"
        :activeRole="appState.currentUserRole"
        @back="backToList"
        @save-success="handleSaveSuccess"
        @changed="handleChanged"
      />
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue';
import DynamicTable from '../../components/lowcode/DynamicTable.vue';
import DocumentView from '../../components/workflow/DocumentView.vue';
import { modulesState, fetchModules } from '../../store/modules';
import { appState } from '../../store/app';

// 默认模块不再写死：加载模块列表后自动选中第一个模块 (当前种子数据即 Order)
const selectedModuleId = ref('');
const viewMode = ref('list'); // 'list' | 'form'
const editingRecordId = ref(null);

const modulesList = ref([]);

const loadModules = async () => {
  await fetchModules();
  modulesList.value = modulesState.list || [];
  const exists = modulesList.value.some(m => m.id === selectedModuleId.value);
  if (!exists) {
    selectedModuleId.value = modulesList.value[0]?.id || '';
  }
};

const handleCreate = () => {
  editingRecordId.value = null;
  viewMode.value = 'form';
};

const handleEdit = (id) => {
  editingRecordId.value = id;
  viewMode.value = 'form';
};

// 保存后停留在单据页 (保存与提交审批已拆分为两个动作)：
// 新建时切换到新单据 id，使「提交审批」立即可用；编辑时仅由单据视图自身刷新。
const handleSaveSuccess = (id) => {
  if (id !== null && id !== undefined) editingRecordId.value = id;
};

const handleDeleteSuccess = () => {
  editingRecordId.value = null;
};

// 单据视图内部已处理提交审批/通过/驳回/还原；此处仅刷新全局触发器 (列表返回时重挂载取最新数据)。
const handleChanged = () => {
  appState.refreshTrigger++;
};

const backToList = () => {
  viewMode.value = 'list';
  editingRecordId.value = null;
};

onMounted(() => {
  loadModules();
});
</script>

<style scoped>
</style>
