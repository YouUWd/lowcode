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
            :key="formKey"
            class="xl:col-span-2"
            :moduleId="selectedModuleId"
            :recordId="editingRecordId"
            :activeRole="appState.currentUserRole"
            @save-success="handleSaveSuccess"
            @submit-approval="handleSubmitApproval"
            @cancel="backToList"
          />
          <div class="space-y-6">
            <RecordApprovalPanel
              :moduleId="selectedModuleId"
              :recordId="editingRecordId"
              :activeRole="appState.currentUserRole"
            />
            <VersionHistory
              :moduleId="selectedModuleId"
              :recordId="editingRecordId"
              :role="appState.currentUserRole"
              @restored="handleRestored"
            />
          </div>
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
import VersionHistory from '../../components/workflow/VersionHistory.vue';
import { modulesState, fetchModules } from '../../store/modules';
import { appState } from '../../store/app';
import { workflowApi } from '../../api/workflow';

// 默认模块不再写死：加载模块列表后自动选中第一个模块 (当前种子数据即 Order)
const selectedModuleId = ref('');
const viewMode = ref('list'); // 'list' | 'form'
const editingRecordId = ref(null);
const formKey = ref(0);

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

// 提交变更审批：以当前工作流身份发起 UPDATE 流程。
// 冻结单据「变更」(isChange)：后端 beginChange 复刻当前版本 + 应用提案 → 立即生成新版本行 (审批中)。
const handleSubmitApproval = async ({ mainTable, recordId, payload, isChange }) => {
  const reason = window.prompt(
    isChange ? '请输入变更事由（将基于当前版本生成新单据并提交审批）：' : '请输入变更事由（提交后进入审批，通过后才写入业务表）：',
    '业务数据变更申请'
  );
  if (reason === null) return; // 取消
  const submitterId = appState.simulationMode === 'user'
    ? appState.currentWorkflowUser
    : appState.currentWorkflowRole;
  try {
    await workflowApi.startProcess({
      moduleId: selectedModuleId.value,
      targetEntity: mainTable,
      targetRecordId: String(recordId),
      actionType: 'UPDATE',
      reason: reason || '业务数据变更申请',
      payload,
      submitterId
    });
    alert(isChange
      ? '已基于当前版本生成新单据（新版本）并提交审批，原归档版本保持不变。'
      : '变更已提交审批，审批通过后将自动写入业务表。');
    formKey.value++;          // 重挂载表单：加载新生成的在途版本并退出变更模式
    appState.refreshTrigger++; // 刷新右侧审批面板与版本历史，展示新实例与变更对比
  } catch (e) {
    alert(e.response?.data?.message || e.message);
  }
};

// 还原历史版本后：强制表单重载展示还原后的数据，并刷新审批面板
const handleRestored = () => {
  formKey.value++;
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
