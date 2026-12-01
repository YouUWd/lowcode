<template>
  <!-- 单据版本历史：每次审批通过生成新版本，可查看快照并还原历史版本 -->
  <div class="bg-surface rounded-2xl shadow-[0px_4px_24px_rgba(25,28,29,0.04)] border border-outline-variant/30 overflow-hidden">
    <div class="px-5 py-4 border-b border-outline-variant/30 flex items-center justify-between gap-2">
      <h4 class="text-sm font-bold text-on-surface flex items-center gap-2 font-headline">
        <History class="w-4 h-4 text-primary" />
        版本历史
      </h4>
      <button @click="load" class="flex items-center gap-1 text-[11px] font-semibold text-on-surface-variant hover:text-primary transition-colors cursor-pointer">
        <RefreshCw class="w-3 h-3" /> 刷新
      </button>
    </div>

    <div class="p-5">
      <div v-if="loading" class="py-8 flex flex-col items-center justify-center gap-2 text-on-surface-variant">
        <RotateCw class="w-5 h-5 text-primary animate-spin" />
        <span class="text-xs">加载版本历史...</span>
      </div>

      <div v-else-if="!recordId" class="py-6 text-center space-y-2">
        <Inbox class="w-7 h-7 text-outline mx-auto" />
        <p class="text-xs text-on-surface-variant font-medium">保存单据并审批通过后生成版本</p>
      </div>

      <div v-else-if="versions.length === 0" class="py-6 text-center space-y-2">
        <Inbox class="w-7 h-7 text-outline mx-auto" />
        <p class="text-xs text-on-surface-variant font-medium">暂无版本，审批通过后自动生成</p>
      </div>

      <div v-else class="relative border-l-2 border-outline-variant/30 pl-5 ml-2 space-y-4 py-1">
        <div v-for="(v, idx) in versions" :key="v.id" class="relative">
          <span class="absolute -left-[27px] top-1 w-3.5 h-3.5 rounded-full border-2 bg-surface"
                :class="idx === 0 ? 'border-primary' : 'border-outline-variant'"></span>
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-bold text-on-surface flex items-center gap-1.5">
              v{{ v.versionNo }}
              <span v-if="idx === 0" class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-primary/10 text-primary border border-primary/20">当前</span>
              <span class="px-1.5 py-0.5 rounded text-[9px] font-bold border"
                    :class="v.source === 'RESTORE' ? 'bg-amber-50 text-amber-700 border-amber-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200'">
                {{ v.source === 'RESTORE' ? '还原' : '审批' }}
              </span>
            </span>
            <div class="flex items-center gap-2">
              <button @click="openSnapshot(v)" class="text-[10px] font-semibold text-on-surface-variant hover:text-primary transition-colors cursor-pointer">查看</button>
              <button v-if="idx !== 0" @click="restore(v)" :disabled="restoring === v.versionNo"
                      class="text-[10px] font-bold text-primary hover:text-primary/80 transition-colors cursor-pointer disabled:opacity-50">
                {{ restoring === v.versionNo ? '还原中' : '还原' }}
              </button>
            </div>
          </div>
          <p class="text-[10px] text-on-surface-variant mt-1 leading-relaxed break-all">{{ v.changeSummary || '—' }}</p>
          <p class="text-[9px] text-outline mt-0.5">{{ operatorLabel(v.operator) }} · {{ fmtTime(v.createdAt) }}</p>
        </div>
      </div>
    </div>

    <!-- 快照查看弹窗 -->
    <Teleport to="body">
      <div v-if="viewing" @click="viewing = null" class="fixed inset-0 bg-slate-900/30 backdrop-blur-[3px] z-[9998]"></div>
      <div v-if="viewing" class="fixed inset-0 z-[9999] flex items-center justify-center p-6 pointer-events-none">
        <div class="bg-surface rounded-2xl border border-outline-variant/30 shadow-xl w-full max-w-lg max-h-[80vh] overflow-hidden flex flex-col pointer-events-auto">
          <div class="px-5 py-4 border-b border-outline-variant/30 flex items-center justify-between">
            <h3 class="text-sm font-bold text-on-surface flex items-center gap-2">
              <FileClock class="w-4 h-4 text-primary" /> 版本 v{{ viewing.versionNo }} 快照
            </h3>
            <button @click="viewing = null" class="p-1.5 rounded-lg hover:bg-surface-container text-on-surface-variant cursor-pointer">
              <X class="w-4 h-4" />
            </button>
          </div>
          <div class="p-5 overflow-auto space-y-4">
            <div class="text-[11px] text-on-surface-variant bg-surface-container-low border border-outline-variant/20 rounded-lg px-3 py-2">
              {{ viewing.changeSummary || '—' }}
            </div>
            <!-- 主表快照 -->
            <div>
              <h5 class="text-[10px] font-extrabold uppercase tracking-wider text-primary mb-2">主表数据</h5>
              <div class="border border-outline-variant/30 rounded-xl overflow-hidden">
                <table class="w-full text-left text-[11px]">
                  <tbody class="divide-y divide-outline-variant/20">
                    <tr v-for="f in mainSnapshotFields" :key="f.columnName">
                      <td class="px-3 py-1.5 font-semibold text-on-surface-variant bg-surface-container-low w-[40%]">{{ f.label }}</td>
                      <td class="px-3 py-1.5 text-on-surface break-all">{{ fmtVal(viewing.snapshot?.[mainTable]?.[f.columnName]) }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
            <!-- 子表/关联概览 -->
            <div v-if="subSummary.length" class="space-y-1">
              <h5 class="text-[10px] font-extrabold uppercase tracking-wider text-secondary mb-1">子表 / 关联</h5>
              <div v-for="s in subSummary" :key="s.name" class="text-[10px] text-on-surface-variant flex justify-between">
                <span>{{ s.label }}</span><span class="font-mono">{{ s.count }} 行</span>
              </div>
            </div>
          </div>
          <div class="px-5 py-3 border-t border-outline-variant/30 flex justify-end gap-2">
            <button @click="viewing = null" class="px-4 py-1.5 text-xs font-semibold text-on-surface-variant hover:bg-surface-container rounded-lg cursor-pointer">关闭</button>
            <button @click="restore(viewing)" class="px-4 py-1.5 text-xs font-bold bg-primary text-on-primary rounded-lg hover:bg-primary/90 cursor-pointer">还原此版本</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted } from 'vue';
import { History, RefreshCw, RotateCw, Inbox, FileClock, X } from 'lucide-vue-next';
import { versionApi } from '../../api/version';
import { dataEngineApi } from '../../api/dataEngine';
import { appState } from '../../store/app';
import { getUserLabel, getRoleLabel } from '../../config/identity';

const props = defineProps({
  moduleId: { type: String, required: true },
  recordId: { type: [String, Number], default: null }
});
const emit = defineEmits(['restored']);

const loading = ref(false);
const versions = ref([]);
const viewing = ref(null);
const restoring = ref(null);
const meta = ref(null);

const mainTable = computed(() => meta.value?.mainTable?.tableName || '');
const mainSnapshotFields = computed(() =>
  (meta.value?.mainTable?.fields || []).filter(f => f.columnName !== 'id')
);
const subSummary = computed(() => {
  if (!viewing.value?.snapshot) return [];
  const snap = viewing.value.snapshot;
  const subs = (meta.value?.subTables || []).map(s => ({
    name: s.tableName, label: s.tableNameLabel || s.tableName, count: (snap[s.tableName] || []).length
  }));
  const rels = (meta.value?.relations || []).map(r => ({
    name: r.rightTable, label: r.rightTableLabel || r.rightTable, count: (snap[r.rightTable] || []).length
  }));
  return [...subs, ...rels];
});

const load = async () => {
  if (!props.moduleId) return;
  loading.value = true;
  try {
    if (!meta.value) meta.value = await dataEngineApi.getModuleMeta(props.moduleId);
    if (props.recordId !== null && props.recordId !== undefined) {
      versions.value = await versionApi.listVersions(props.moduleId, props.recordId) || [];
    } else {
      versions.value = [];
    }
  } catch (e) {
    console.warn('[VersionHistory] 加载失败:', e);
    versions.value = [];
  } finally {
    loading.value = false;
  }
};

const openSnapshot = async (v) => {
  try {
    viewing.value = await versionApi.getVersion(props.moduleId, props.recordId, v.versionNo);
  } catch (e) {
    alert(e.response?.data?.message || e.message);
  }
};

const restore = async (v) => {
  if (!window.confirm(`确认还原到版本 v${v.versionNo}？将以此生成一个新版本（当前数据会被覆盖）。`)) return;
  restoring.value = v.versionNo;
  try {
    const operator = appState.simulationMode === 'user' ? appState.currentWorkflowUser : appState.currentWorkflowRole;
    const res = await versionApi.restoreVersion(props.moduleId, props.recordId, v.versionNo, operator);
    viewing.value = null;
    alert(`已还原 v${v.versionNo}，生成新版本 v${res.versionNo}。`);
    await load();
    emit('restored');
  } catch (e) {
    alert(e.response?.data?.message || e.message);
  } finally {
    restoring.value = null;
  }
};

const operatorLabel = (op) => getUserLabel(op) !== op ? getUserLabel(op) : getRoleLabel(op);
const fmtVal = (v) => (v === null || v === undefined || v === '' ? '—' : v);
const fmtTime = (t) => t ? String(t).replace('T', ' ').substring(0, 19) : '';

watch(() => [props.moduleId, props.recordId], () => { meta.value = null; load(); });
watch(() => appState.refreshTrigger, load);
onMounted(load);
</script>
