<template>
  <!-- 变更内容对比：审批人查看「修改前 → 修改后」，按角色脱敏，漂移预警 -->
  <div class="space-y-3">
    <div class="flex items-center justify-between gap-2">
      <h5 class="text-xs font-extrabold uppercase tracking-wider text-on-surface flex items-center gap-1.5">
        <FileDiff class="w-3.5 h-3.5 text-primary" />
        变更内容
      </h5>
      <span v-if="!loading && changeSet" class="px-2 py-0.5 rounded-md text-[10px] font-bold border"
            :class="changeSet.changedCount > 0 ? 'bg-primary/10 text-primary border-primary/20' : 'bg-surface-container-low text-on-surface-variant border-outline-variant/30'">
        {{ changeSet.changedCount > 0 ? `${changeSet.changedCount} 项字段变更` : '无字段变更' }}
      </span>
    </div>

    <div v-if="loading" class="py-6 flex items-center justify-center gap-2 text-on-surface-variant">
      <RotateCw class="w-4 h-4 text-primary animate-spin" />
      <span class="text-[11px]">加载变更对比...</span>
    </div>

    <template v-else-if="changeSet">
      <div class="text-[11px] text-on-surface-variant bg-surface-container-low border border-outline-variant/30 rounded-lg px-3 py-2" :title="changeSet.targetEntity">
        所属单据：{{ changeSet.moduleName || changeSet.moduleId }} · {{ changeSet.targetEntityLabel || changeSet.targetEntity }}
        <span v-if="changeSet.targetDocNo"> · {{ changeSet.targetDocNo }}</span>
        <span v-if="changeSet.targetRecordId != null"> (#{{ changeSet.targetRecordId }})</span>
      </div>
      <p v-if="references.size" class="text-[10px] text-outline">关联名称按当前资料显示，非历史名称快照。</p>
      <!-- 漂移预警：审批期间业务数据已变化 -->
      <div v-if="changeSet.driftFields?.length" class="flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
        <AlertTriangle class="w-3.5 h-3.5 text-amber-600 mt-0.5 shrink-0" />
        <p class="text-[10px] text-amber-800 font-medium leading-relaxed">
          审批期间业务数据已变更（{{ driftLabels }}），与提交提案不一致，建议触发靶向回退重新确认。
        </p>
      </div>

      <!-- 无基线提示 (旧实例) -->
      <div v-if="!changeSet.hasBaseline" class="text-[10px] text-outline bg-surface-container-low border border-outline-variant/20 rounded-lg px-3 py-2">
        该流程未留存修改前基线，仅展示提案内容。
      </div>

      <!-- 对比表 -->
      <div class="border border-outline-variant/30 rounded-xl overflow-hidden">
        <table class="w-full text-left border-collapse text-[11px]">
          <thead>
            <tr class="bg-surface-container-low text-on-surface-variant border-b border-outline-variant/35 font-bold">
              <th class="px-3 py-2 font-semibold whitespace-nowrap w-[28%]">字段</th>
              <th class="px-3 py-2 font-semibold whitespace-nowrap">修改前</th>
              <th class="px-3 py-2 font-semibold whitespace-nowrap">修改后</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-outline-variant/20">
            <tr v-for="f in sortedFields" :key="f.columnName"
                :class="f.changed ? 'bg-primary/[0.04]' : ''">
              <td class="px-3 py-2 align-top">
                <span class="font-semibold text-on-surface">{{ f.label }}</span>
                <span v-if="f.changed" class="ml-1 inline-block w-1.5 h-1.5 rounded-full bg-primary align-middle"></span>
                <span v-if="f.masked" class="ml-1 text-[9px] text-outline">脱敏</span>
              </td>
              <td class="px-3 py-2 align-top break-all">
                <span :class="f.changed ? 'text-rose-600 line-through decoration-rose-300' : 'text-on-surface-variant'">
                  {{ fmtField(f, f.before) }}
                </span>
              </td>
              <td class="px-3 py-2 align-top break-all">
                <span :class="f.changed ? 'text-emerald-700 font-bold' : 'text-on-surface-variant'">
                  {{ fmtField(f, f.after) }}
                </span>
              </td>
            </tr>
            <tr v-if="sortedFields.length === 0">
              <td colspan="3" class="px-3 py-6 text-center text-outline text-[11px]">暂无可对比字段</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <div v-else class="text-[11px] text-outline py-4 text-center">暂无变更数据</div>
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted } from 'vue';
import { FileDiff, RotateCw, AlertTriangle } from 'lucide-vue-next';
import { workflowApi } from '../../api/workflow';
import { appState } from '../../store/app';
import { dataEngineApi } from '../../api/dataEngine';
import { buildReferenceIndex, loadReferenceNames, referenceOf, referenceValueText } from '../../utils/referenceLog';

const props = defineProps({
  businessNo: { type: String, default: '' },
  role: { type: String, default: 'viewer' }
});

const loading = ref(false);
const changeSet = ref(null);
const references = ref(new Map());
let loadGeneration = 0;

const load = async () => {
  const generation = ++loadGeneration;
  changeSet.value = null;
  references.value = new Map();
  if (!props.businessNo) { loading.value = false; return; }
  loading.value = true;
  try {
    const result = await workflowApi.getChanges(props.businessNo, props.role);
    let refIndex = new Map();
    if (result?.moduleId) {
      try {
        const meta = await dataEngineApi.getModuleMeta(result.moduleId);
        refIndex = buildReferenceIndex(meta);
        await loadReferenceNames(refIndex, table => dataEngineApi.getReferenceOptions(result.moduleId, table, props.role));
      } catch (e) {
        console.warn('[ChangeDiff] 关联元数据加载失败:', e);
      }
    }
    if (generation !== loadGeneration) return;
    references.value = refIndex;
    changeSet.value = result;
  } catch (e) {
    if (generation !== loadGeneration) return;
    console.warn('[ChangeDiff] 加载变更对比失败:', e);
    changeSet.value = null;
  } finally {
    if (generation === loadGeneration) loading.value = false;
  }
};

// 变更字段优先展示，其次提案字段，最后其余
const sortedFields = computed(() => {
  const fields = [...(changeSet.value?.fields || [])];
  return fields.sort((a, b) => (b.changed - a.changed) || (b.proposed - a.proposed));
});

const driftLabels = computed(() => {
  const drift = new Set(changeSet.value?.driftFields || []);
  return (changeSet.value?.fields || [])
    .filter(f => drift.has(f.columnName))
    .map(f => f.label)
    .join('、');
});

const fmtField = (field, value) => {
  const ref = referenceOf(references.value, { tableName: changeSet.value?.targetEntity, fieldName: field.columnName });
  const text = ref ? referenceValueText(ref, value, field.masked) : value;
  return text === null || text === undefined || text === '' ? '—' : text;
};

watch(() => [props.businessNo, props.role], load);
// 审批中编辑保存后 (refreshTrigger++) 提案已更新，刷新对比 (businessNo 不变也重载)
watch(() => appState.refreshTrigger, load);
onMounted(load);

defineExpose({ reload: load });
</script>
