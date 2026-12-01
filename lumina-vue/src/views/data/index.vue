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

      <!-- Record Mode: 单据信息与审批链同页展示 (业务不脱钩)，整体与列表页同风格通栏卡片 -->
      <div v-else class="space-y-4">
        <button 
          @click="backToList"
          class="flex items-center gap-1.5 text-sm font-semibold text-on-surface-variant hover:text-primary transition-colors cursor-pointer group"
        >
          <ArrowLeft class="w-4 h-4 group-hover:-translate-x-0.5 transition-transform" />
          返回列表
        </button>
        <div class="grid grid-cols-1 xl:grid-cols-3 gap-6 items-start">
          <DynamicForm 
            class="xl:col-span-2"
            :moduleId="selectedModuleId"
            :recordId="editingRecordId"
            :activeRole="appState.currentUserRole"
            @save-success="handleSaveSuccess"
            @cancel="backToList"
          />
          <RecordApprovalPanel
            :moduleId="selectedModuleId"
            :recordId="editingRecordId"
            :activeRole="appState.currentUserRole"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue';
import { Database, ArrowLeft } from 'lucide-vue-next';
import DynamicTable from '../../components/lowcode/DynamicTable.vue';
import DynamicForm from '../../components/lowcode/DynamicForm.vue';
import RecordApprovalPanel from '../../components/workflow/RecordApprovalPanel.vue';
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

const handleSaveSuccess = () => {
  backToList();
};

const handleDeleteSuccess = () => {
  editingRecordId.value = null;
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
