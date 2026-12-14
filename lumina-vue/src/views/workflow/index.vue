<template>
  <div class="flex flex-col h-full w-full overflow-hidden bg-white">
    <!-- Instance List View -->
    <div class="p-8 flex-1 overflow-y-auto w-full animate-in fade-in duration-500 text-on-surface">
      <div class="bg-white rounded-xl shadow-[0px_4px_24px_rgba(25,28,29,0.04)] overflow-hidden border border-slate-200">
        <!-- Compact Toolbar Row (Aligned with /data) -->
        <div class="flex items-center justify-between px-6 py-3.5 border-b border-slate-200 bg-white">
          <div class="text-sm font-bold text-slate-800 flex items-center gap-2">
            <Workflow class="w-4 h-4 text-primary" />
            待办审批流程
          </div>
          <button 
            @click="openStartDialog" 
            class="px-3 py-1.5 bg-primary text-on-primary text-xs font-semibold rounded-lg shadow-sm hover:bg-primary/95 active:scale-95 transition-all flex items-center gap-1.5 cursor-pointer"
          >
            <Plus class="w-4 h-4" />
            发起新申请
          </button>
        </div>

        <table class="w-full text-left border-collapse">
          <thead>
            <tr class="bg-slate-50 text-xs font-extrabold text-slate-600 uppercase tracking-widest border-b border-slate-200">
              <th class="px-6 py-4 w-[25%] border-r border-slate-200">
                <div class="flex items-center gap-2">
                  <Hash class="w-4 h-4 text-slate-400" />
                  业务单号
                </div>
              </th>
              <th class="px-6 py-4 border-r border-slate-200">
                <div class="flex items-center gap-2">
                  <Database class="w-4 h-4 text-slate-400" />
                  目标表
                </div>
              </th>
              <th class="px-6 py-4 w-[20%] border-r border-slate-200">
                <div class="flex items-center gap-2">
                  <Activity class="w-4 h-4 text-slate-400" />
                  宏观状态
                </div>
              </th>
              <th class="px-6 py-4 text-center w-[150px] min-w-[150px] whitespace-nowrap">
                操作
              </th>
            </tr>
          </thead>
          <tbody class="text-sm">
            <tr v-for="biz in list" :key="biz.businessNo" class="hover:bg-slate-50/50 transition-colors border-b border-slate-200 last:border-b-0">
              <td class="px-6 py-4 border-r border-slate-200">{{ biz.businessNo }}</td>
              <td class="px-6 py-4 border-r border-slate-200">{{ biz.targetEntity }}</td>
              <td class="px-6 py-4 border-r border-slate-200">
                <span v-if="biz.returnedToSubmitter" class="px-2.5 py-1 text-xs font-medium rounded bg-amber-50 text-amber-700">等待提交</span>
                <span v-else-if="biz.macroStatus === 1" class="px-2.5 py-1 text-xs font-medium rounded bg-blue-50 text-blue-600">审批中</span>
                <span v-else-if="biz.macroStatus === 99" class="px-2.5 py-1 text-xs font-medium rounded bg-emerald-50 text-emerald-600">已生效</span>
                <span v-else class="px-2.5 py-1 text-xs font-medium rounded bg-rose-50 text-rose-600">已作废</span>
              </td>
              <td class="px-6 py-4 text-center whitespace-nowrap">
                <div class="flex justify-center items-center gap-3 text-xs font-medium whitespace-nowrap">
                  <button @click="goToDetail(biz.businessNo)" class="text-primary hover:text-primary/80 transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap" title="办理审批">
                    <ClipboardCheck class="w-3.5 h-3.5" />
                    办理
                  </button>
                </div>
              </td>
            </tr>
            <tr v-if="list.length === 0">
              <td colspan="4" class="p-10 text-center text-on-surface-variant opacity-50 italic">暂无流程实例，请点击右上角发起</td>
            </tr>
          </tbody>
        </table>
        
        <!-- Footer (实例接口当前返回全量列表，不做假分页) -->
        <div class="px-5 py-4 bg-white flex items-center justify-between border-t border-slate-200 rounded-b-xl">
          <div class="text-sm text-slate-500">
            共 {{ list.length }} 条记录
          </div>
          <button @click="fetchList" class="text-xs text-slate-500 hover:text-primary transition-colors flex items-center gap-1 cursor-pointer">
            <RefreshCw class="w-3.5 h-3.5" />
            刷新
          </button>
        </div>
      </div>
    </div>

    <!-- 发起申请对话框：模块/目标记录/动作均由元数据与实时数据驱动 -->
    <Teleport to="body">
      <div v-if="showStartDialog" @click.self="showStartDialog = false" class="fixed inset-0 bg-slate-900/30 backdrop-blur-[2px] z-[9998] flex items-center justify-center p-4">
        <div class="bg-white rounded-2xl shadow-xl border border-slate-200 w-full max-w-lg p-6 space-y-5 animate-in fade-in duration-200">
          <div class="flex items-center justify-between border-b border-slate-100 pb-3">
            <h3 class="text-sm font-bold text-slate-800 flex items-center gap-2">
              <Send class="w-4 h-4 text-primary" />
              发起业务审批申请
            </h3>
            <button @click="showStartDialog = false" class="p-1 rounded hover:bg-slate-100 text-slate-400 hover:text-slate-700 cursor-pointer">
              <X class="w-4 h-4" />
            </button>
          </div>

          <div class="space-y-4">
            <div class="space-y-1.5">
              <label class="text-xs font-bold text-slate-600">业务模块</label>
              <select v-model="startForm.moduleId" @change="loadTargetRecords" class="w-full text-sm rounded-lg border border-slate-200 bg-white py-2 px-3 focus:ring-1 focus:ring-primary focus:border-primary outline-none cursor-pointer">
                <option v-for="mod in modulesList" :key="mod.id" :value="mod.id">{{ mod.name }} ({{ mod.id }})</option>
              </select>
            </div>

            <div class="space-y-1.5">
              <label class="text-xs font-bold text-slate-600">
                目标记录
                <span v-if="targetMeta?.mainTable" class="text-slate-400 font-medium">({{ targetMeta.mainTable.tableNameLabel || targetMeta.mainTable.tableName }})</span>
              </label>
              <div v-if="loadingRecords" class="text-xs text-slate-400 flex items-center gap-1.5 py-2">
                <RefreshCw class="w-3.5 h-3.5 animate-spin" /> 加载业务记录中...
              </div>
              <select v-else v-model="startForm.recordId" class="w-full text-sm rounded-lg border border-slate-200 bg-white py-2 px-3 focus:ring-1 focus:ring-primary focus:border-primary outline-none cursor-pointer">
                <option value="" disabled>请选择目标记录</option>
                <option v-for="rec in targetRecords" :key="rec.id" :value="rec.id">{{ rec.label }}</option>
              </select>
              <p v-if="!loadingRecords && targetRecords.length === 0" class="text-[11px] text-amber-600">该模块暂无可选业务记录，或当前身份无可读字段。</p>
            </div>

            <div class="space-y-1.5">
              <label class="text-xs font-bold text-slate-600">动作类型</label>
              <select v-model="startForm.actionType" class="w-full text-sm rounded-lg border border-slate-200 bg-white py-2 px-3 focus:ring-1 focus:ring-primary focus:border-primary outline-none cursor-pointer">
                <option value="UPDATE">UPDATE (修改业务数据)</option>
                <option value="DELETE">DELETE (删除业务数据)</option>
                <option value="CUSTOM">CUSTOM (自定义业务动作)</option>
              </select>
            </div>

            <div class="space-y-1.5">
              <label class="text-xs font-bold text-slate-600">申请事由</label>
              <textarea v-model="startForm.reason" rows="2" placeholder="请简要说明本次申请的业务背景..." class="w-full text-sm rounded-lg border border-slate-200 bg-white py-2 px-3 focus:ring-1 focus:ring-primary focus:border-primary outline-none resize-none"></textarea>
            </div>
          </div>

          <div class="flex justify-end gap-2 border-t border-slate-100 pt-4">
            <button @click="showStartDialog = false" class="px-4 py-2 text-xs font-semibold text-slate-500 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer">取消</button>
            <button 
              @click="submitStart" 
              :disabled="submitting || !startForm.moduleId || !startForm.recordId"
              class="px-5 py-2 bg-primary text-on-primary text-xs font-bold rounded-lg hover:bg-primary/95 active:scale-95 transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Send class="w-3.5 h-3.5" />
              {{ submitting ? '提交中...' : '提交申请' }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup>
import { ref, reactive, onMounted, watch } from 'vue';
import { useRouter } from 'vue-router';
import { fetchWorkflowInstances } from '../../store/workflow';
import { workflowApi } from '../../api/workflow';
import { dataEngineApi } from '../../api/dataEngine';
import { appState, workflowUserToRoleMap } from '../../store/app';
import { modulesState, fetchModules } from '../../store/modules';
import { Workflow, Plus, ClipboardCheck, Hash, Database, Activity, RefreshCw, Send, X } from 'lucide-vue-next';

const router = useRouter();
const list = ref([]);

const fetchList = async () => {
  const data = await fetchWorkflowInstances();
  list.value = data || [];
};

watch(() => appState.refreshTrigger, () => {
  fetchList();
});

watch(() => appState.currentView, (newVal) => {
  if (newVal === 'workflow-list') {
    fetchList();
  }
});

watch([() => appState.currentWorkflowRole, () => appState.currentWorkflowUser, () => appState.simulationMode], () => {
  fetchList();
});

// ---------- 发起申请 (元数据驱动，替代写死的 Order/记录1 演示载荷) ----------
const showStartDialog = ref(false);
const submitting = ref(false);
const modulesList = ref([]);
const targetMeta = ref(null);
const targetRecords = ref([]);
const loadingRecords = ref(false);

const startForm = reactive({
  moduleId: '',
  recordId: '',
  actionType: 'UPDATE',
  reason: ''
});

// 当前模拟身份对应的数据角色 (流程角色在 SQL 中已授予只读权限，可查阅目标记录)
const pickerRole = () => {
  const role = appState.simulationMode === 'user'
    ? workflowUserToRoleMap[appState.currentWorkflowUser]
    : appState.currentWorkflowRole;
  return role || 'admin';
};

const openStartDialog = async () => {
  showStartDialog.value = true;
  await fetchModules();
  modulesList.value = modulesState.list || [];
  if (!startForm.moduleId || !modulesList.value.some(m => m.id === startForm.moduleId)) {
    startForm.moduleId = modulesList.value[0]?.id || '';
  }
  if (startForm.moduleId) {
    await loadTargetRecords();
  }
};

const loadTargetRecords = async () => {
  targetRecords.value = [];
  startForm.recordId = '';
  targetMeta.value = null;
  if (!startForm.moduleId) return;

  loadingRecords.value = true;
  try {
    const meta = await dataEngineApi.getModuleMeta(startForm.moduleId);
    targetMeta.value = meta;
    if (!meta?.mainTable) return;

    const res = await dataEngineApi.query(startForm.moduleId, { page: 1, size: 50, filters: [] }, pickerRole());
    const rows = res?.rows || [];
    const mainName = meta.mainTable.tableName;

    // 展示列优先取必填 STRING 字段 (Order 模块即 order_no)，否则取第一个可读 STRING 字段
    const stringFields = meta.mainTable.fields.filter(f => f.dataType === 'STRING');
    const displayField = stringFields.find(f => f.required) || stringFields[0];

    targetRecords.value = rows.map(row => {
      const mainObj = row[mainName] || {};
      const displayVal = displayField ? mainObj[displayField.columnName] : null;
      const suffix = displayVal && displayVal !== '***' ? ` · ${displayVal}` : '';
      return { id: mainObj.id, label: `#${mainObj.id}${suffix}`, main: mainObj };
    }).filter(r => r.id !== undefined && r.id !== null);
  } catch (e) {
    console.warn('加载目标记录失败:', e);
  } finally {
    loadingRecords.value = false;
  }
};

const submitStart = async () => {
  const record = targetRecords.value.find(r => r.id === startForm.recordId);
  if (!record || !targetMeta.value?.mainTable) return;

  const submitterId = appState.currentUser;

  // 载荷携带目标记录快照 (剔除脱敏值)，供审批通过后业务回写使用
  const payload = {};
  Object.entries(record.main || {}).forEach(([k, v]) => {
    if (v !== '***') payload[k] = v;
  });

  submitting.value = true;
  try {
    await workflowApi.startProcess({
      moduleId: startForm.moduleId,
      targetEntity: targetMeta.value.mainTable.tableName,
      targetRecordId: String(record.id),
      actionType: startForm.actionType,
      reason: startForm.reason || '业务数据变更申请',
      payload,
      submitterId
    });
    showStartDialog.value = false;
    startForm.reason = '';
    fetchList();
  } catch (e) {
    alert(e.response?.data?.message || e.message);
  } finally {
    submitting.value = false;
  }
};

const goToDetail = (bizNo) => {
  router.push(`/workflow/detail?bizNo=${bizNo}`);
};

onMounted(() => {
  fetchList();
});
</script>

<style scoped>
</style>
