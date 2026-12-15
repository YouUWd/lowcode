<template>
  <div class="bg-surface rounded-2xl p-8 shadow-[0px_4px_24px_rgba(25,28,29,0.04)] border border-outline-variant/30 w-full">
    <!-- Form Header (嵌入模式由外层渲染头部) -->
    <div v-if="!embedded" class="border-b border-outline-variant/35 pb-5 mb-6 flex items-center justify-between">
      <h3 class="text-lg font-bold text-on-surface flex items-center gap-2 font-headline">
        <FileText class="text-primary w-5 h-5" />
        <span>{{ readonly ? '查看' : (changeMode ? '变更' : (approvalEditMode ? '审批编辑' : (isEditMode ? '编辑' : '新建'))) }}{{ metaData.name || '数据' }}</span>
        <span v-if="readonly && version !== null" class="px-2 py-0.5 rounded-md text-[11px] font-bold bg-primary/10 text-primary border border-primary/20">版本 v{{ version }}</span>
        <span v-if="changeMode" class="px-2 py-0.5 rounded-md text-[11px] font-bold bg-primary/10 text-primary border border-primary/20">变更副本 · 生成新版本</span>
        <span v-else-if="approvalEditMode" class="px-2 py-0.5 rounded-md text-[11px] font-bold bg-amber-50 text-amber-700 border border-amber-200">{{ docStatusLabel }} · 可编辑</span>
        <span v-else-if="isFrozen" class="px-2 py-0.5 rounded-md text-[11px] font-bold bg-slate-100 text-slate-600 border border-slate-200">{{ docStatusLabel }} · 已归档冻结</span>
      </h3>
      <button type="button" @click="$emit('cancel')" :class="actionClass('outline')">
        {{ formLocked ? '关闭' : '取消' }}
      </button>
    </div>

    <!-- Form Body -->
    <div v-if="loadingMeta" class="py-12 text-center text-on-surface-variant flex flex-col items-center justify-center gap-3">
      <RotateCw class="w-6 h-6 text-primary animate-spin" />
      <span class="text-xs">加载元数据结构中...</span>
    </div>
    
    <form v-else @submit.prevent="handleSubmit" class="space-y-8">
      <!-- 冻结只读提示：引导点击「变更」复刻当前版本 -->
      <div v-if="isFrozen && !changeMode" class="flex items-start gap-2.5 bg-surface-container-low border border-outline-variant/40 rounded-xl px-4 py-3">
        <Lock class="w-4 h-4 text-outline mt-0.5 shrink-0" />
        <p class="text-xs text-on-surface-variant leading-relaxed">
          该单据已归档冻结（{{ docStatusLabel }}），数据只读、不可直接修改。点击下方「变更」复刻当前版本
          <span class="font-bold">v{{ currentVersionNo }}</span> 的数据，编辑保存后将生成新单据（新版本）。
        </p>
      </div>
      <!-- 变更副本提示：基于当前版本复刻，保存生成新版本 -->
      <div v-if="changeMode" class="flex items-start gap-2.5 bg-primary/5 border border-primary/25 rounded-xl px-4 py-3">
        <Copy class="w-4 h-4 text-primary mt-0.5 shrink-0" />
        <p class="text-xs text-on-surface-variant leading-relaxed">
          正在基于当前版本 <span class="font-bold text-primary">v{{ currentVersionNo }}</span> 创建变更副本。编辑后保存将生成新版本并提交审批，原归档版本保持不变。
        </p>
      </div>
      <!-- 审批中编辑提示：当前审批节点相关人员可编辑，保存待下一节点确认 -->
      <div v-if="approvalEditMode" class="flex items-start gap-2.5 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">
        <Link class="w-4 h-4 text-amber-600 mt-0.5 shrink-0" />
        <p class="text-xs text-on-surface-variant leading-relaxed">
          单据处于 <span class="font-bold text-amber-700">{{ currentNodeName || docStatusLabel }}</span>。您是当前审批节点的相关人员且有编辑权限，
          可直接修改表单；点击「保存」仅保存、不推进节点。<template v-if="embedded">点击「通过」或「驳回」时，未保存的修改会先保存。</template>
        </p>
      </div>

      <!-- 1. Main Table Fields Group -->
      <div class="space-y-4">
        <h4 class="text-xs font-extrabold uppercase tracking-wider text-primary border-l-2 border-primary pl-2">
          主表信息 ({{ metaData.mainTable?.tableNameLabel || metaData.mainTable?.tableName }})
        </h4>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div v-for="field in mainTableFields" :key="field.columnName" class="space-y-1.5">
            <div class="flex justify-between items-center">
              <label class="text-sm font-semibold text-on-surface-variant flex items-center gap-1">
                <span>{{ field.label }}</span>
                <span v-if="field.required" class="text-error font-bold">*</span>
              </label>
              <span v-if="!isFieldWritable(metaData.mainTable.tableName, field.columnName)" class="text-[10px] text-outline bg-surface-container-high px-1.5 py-0.5 rounded">只读</span>
            </div>
            
            <!-- 由元数据指定的 N:1/1:1 参考字段：显示名称，值为实际关联键 -->
            <template v-if="referenceFor(field.columnName)">
              <select
                :value="formData[metaData.mainTable.tableName][field.columnName] ?? ''"
                :disabled="!isFieldWritable(metaData.mainTable.tableName, field.columnName) || formData[metaData.mainTable.tableName][field.columnName] === '***'"
                @focus="ensureReferenceOptions(referenceFor(field.columnName), field.columnName)"
                @pointerdown="ensureReferenceOptions(referenceFor(field.columnName), field.columnName)"
                @change="onReferenceChange(referenceFor(field.columnName), $event)"
                class="w-full px-3.5 py-2 bg-surface-container-lowest border border-outline-variant/60 rounded-xl text-sm focus:outline-none focus:border-primary disabled:opacity-50"
              >
                <option value="">请选择{{ referenceFor(field.columnName).tableNameLabel || field.label }}</option>
                <option v-if="referenceMissing(referenceFor(field.columnName))" :value="formData[metaData.mainTable.tableName][field.columnName]" disabled>{{ selectedReferenceText(referenceFor(field.columnName)) }}</option>
                <option v-for="option in referenceOptions[referenceFor(field.columnName).tableName] || []" :key="option[referenceFor(field.columnName).targetField]" :value="option[referenceFor(field.columnName).targetField]">{{ option[referenceFor(field.columnName).displayField] }}</option>
              </select>
              <p v-if="referenceLoading[referenceFor(field.columnName).tableName]" class="text-xs text-outline">正在加载关联选项…</p>
              <p v-if="referenceErrors[referenceFor(field.columnName).tableName]" class="text-xs text-error">关联选项加载失败，请再次点击或聚焦重试。</p>
            </template>
            <!-- String Input -->
            <input 
              v-else-if="field.dataType === 'STRING' && !isLongTextField(field.columnName)"
              v-model="formData[metaData.mainTable?.tableName][field.columnName]"
              type="text"
              class="w-full px-3.5 py-2 bg-surface-container-lowest border border-outline-variant/60 rounded-xl text-sm focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary transition-shadow disabled:opacity-50 disabled:bg-surface-container-high"
              :disabled="!isFieldWritable(metaData.mainTable.tableName, field.columnName)"
              :placeholder="`请输入${field.label}`"
            />
            
            <!-- Textarea for long text (remark / description / comment / note) -->
            <textarea
              v-else-if="field.dataType === 'STRING' && isLongTextField(field.columnName)"
              v-model="formData[metaData.mainTable?.tableName][field.columnName]"
              rows="3"
              class="w-full px-3.5 py-2 bg-surface-container-lowest border border-outline-variant/60 rounded-xl text-sm focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary transition-shadow disabled:opacity-50 disabled:bg-surface-container-high resize-none"
              :disabled="!isFieldWritable(metaData.mainTable.tableName, field.columnName)"
              :placeholder="`请输入${field.label}...`"
            ></textarea>

            <!-- Number/Decimal Input -->
            <input 
              v-else-if="field.dataType === 'NUMBER' || field.dataType === 'DECIMAL'"
              v-model.number="formData[metaData.mainTable?.tableName][field.columnName]"
              type="number"
              step="any"
              class="w-full px-3.5 py-2 bg-surface-container-lowest border border-outline-variant/60 rounded-xl text-sm focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary transition-shadow disabled:opacity-50 disabled:bg-surface-container-high font-mono"
              :disabled="!isFieldWritable(metaData.mainTable.tableName, field.columnName)"
              :placeholder="`请输入${field.label}`"
            />

            <!-- Datetime Input -->
            <input 
              v-else-if="field.dataType === 'DATETIME'"
              v-model="formData[metaData.mainTable?.tableName][field.columnName]"
              type="datetime-local"
              class="w-full px-3.5 py-2 bg-surface-container-lowest border border-outline-variant/60 rounded-xl text-sm focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary transition-shadow disabled:opacity-50 disabled:bg-surface-container-high font-mono"
              :disabled="!isFieldWritable(metaData.mainTable.tableName, field.columnName)"
            />
          </div>
        </div>
      </div>

      <!-- 2. JOIN Tables Group (Readonly columns reference) -->
      <div v-if="metaData.joinTables?.length > 0" class="space-y-4">
        <h4 class="text-xs font-extrabold uppercase tracking-wider text-secondary border-l-2 border-secondary pl-2">
          关联参考信息 (1:1 / N:1)
        </h4>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-5 p-4 rounded-xl bg-surface-container-low border border-outline-variant/20">
          <!-- We show the fields of JOIN table, bound with joint key. Since it's N:1, they are reference columns -->
          <!-- In typical dynamic save, reference JOIN fields are readonly in this form because we only save references -->
          <div v-for="t in metaData.joinTables" :key="t.tableName" class="col-span-1 md:col-span-2 grid grid-cols-1 md:grid-cols-2 gap-4">
            <div v-for="field in t.fields.filter(f => f.columnName !== 'logical_id')" :key="field.columnName" class="space-y-1">
              <label class="text-xs font-bold text-on-surface-variant flex items-center gap-1.5">
                <Link class="w-3.5 h-3.5 text-secondary" />
                <span>{{ t.tableNameLabel || t.tableName }} - {{ field.label }}</span>
              </label>
              <div class="px-3.5 py-2 bg-surface-container-high/60 border border-outline-variant/30 rounded-xl text-sm text-outline select-none font-mono">
                {{ referenceValue(t, field) }}
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 3. SUB Tables Group (1:N One-to-Many cascade items; N:M 中间表不在此编辑) -->
      <div v-for="sub in editableSubTables" :key="sub.tableName" class="space-y-4">
        <div class="flex items-center justify-between">
          <h4 class="text-xs font-extrabold uppercase tracking-wider text-primary border-l-2 border-primary pl-2">
            {{ sub.tableNameLabel || sub.tableName }} 明细列表 (1:N 一对多子表)
          </h4>
          <button 
            v-if="!formLocked"
            type="button" 
            @click="addSubRow(sub.tableName)"
            class="px-3 py-1 bg-primary/10 text-primary text-xs font-bold rounded-lg hover:bg-primary/15 transition-colors flex items-center gap-1 cursor-pointer"
          >
            <Plus class="w-3.5 h-3.5" />
            <span>添加明细行</span>
          </button>
        </div>
        
        <div class="border border-outline-variant/35 rounded-xl overflow-hidden shadow-sm">
          <table class="w-full text-left border-collapse">
            <thead>
              <tr class="bg-surface-container-low text-xs font-bold text-on-surface-variant border-b border-outline-variant/35">
                <th v-for="field in getSubFields(sub)" :key="field.columnName" class="px-4 py-3 font-semibold">
                  {{ field.label }}<span v-if="field.required" class="text-error font-bold ml-0.5">*</span>
                </th>
                <th class="px-4 py-3 text-center w-[80px]">操作</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-outline-variant/20 text-sm">
              <tr v-if="!formData[sub.tableName] || formData[sub.tableName].length === 0">
                <td :colspan="getSubFields(sub).length + 1" class="px-4 py-8 text-center text-outline text-xs">
                  暂无明细数据，点击右上角“添加明细行”录入
                </td>
              </tr>
              <tr v-else v-for="(row, idx) in formData[sub.tableName]" :key="row.id || idx" class="hover:bg-surface-container-lowest/30">
                <td v-for="field in getSubFields(sub)" :key="field.columnName" class="px-4 py-2">
                  <input 
                    v-if="field.dataType === 'NUMBER' || field.dataType === 'DECIMAL'"
                    v-model.number="row[field.columnName]"
                    type="number"
                    step="any"
                    class="w-full px-2 py-1 bg-surface-container-lowest border border-outline-variant/50 rounded text-xs focus:outline-none focus:border-primary font-mono"
                    :disabled="!isFieldWritable(sub.tableName, field.columnName, row.id)"
                  />
                  <input 
                    v-else
                    v-model="row[field.columnName]"
                    type="text"
                    class="w-full px-2 py-1 bg-surface-container-lowest border border-outline-variant/50 rounded text-xs focus:outline-none focus:border-primary"
                    :disabled="!isFieldWritable(sub.tableName, field.columnName, row.id)"
                  />
                </td>
                <td class="px-4 py-2 text-center">
                  <button v-if="!formLocked" type="button" @click="removeSubRow(sub.tableName, idx)" class="text-error hover:text-error/80 p-1 rounded hover:bg-error/5 transition-colors cursor-pointer">
                    <Trash2 class="w-3.5 h-3.5" />
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- 4. N:M RELATION Group (Tags or Junction table relations) -->
      <div v-for="rel in metaData.relations" :key="rel.rightTable" class="space-y-4">
        <h4 class="text-xs font-extrabold uppercase tracking-wider text-primary border-l-2 border-primary pl-2">
          {{ rel.rightTableLabel || rel.name }} 关联 (N:M 多对多)
        </h4>
        <div class="flex flex-wrap gap-3 p-4 rounded-xl border border-outline-variant/20 bg-surface-container-low/40"
          :tabindex="formLocked ? undefined : 0"
          @pointerenter="ensureRelationOptions(rel.rightTable)"
          @pointerdown="ensureRelationOptions(rel.rightTable)"
          @focusin="ensureRelationOptions(rel.rightTable)">
          <label
            v-for="opt in visibleRelationOptions(rel)"
            :key="opt.id"
            class="flex items-center gap-2 px-3.5 py-1.5 rounded-xl border transition-all cursor-pointer select-none"
            :class="isRelationChecked(rel.rightTable, opt.id)
              ? 'bg-primary/10 border-primary text-primary font-medium'
              : 'bg-surface-container-lowest border-outline-variant/60 text-on-surface hover:border-outline'"
          >
            <input type="checkbox" class="sr-only" :disabled="formLocked"
              :checked="isRelationChecked(rel.rightTable, opt.id)" @change="toggleRelation(rel.rightTable, opt)" />
            <span>{{ opt[rel.displayField || 'name'] || '已选择' }}</span>
          </label>
          <span v-if="!visibleRelationOptions(rel).length && !loadingRelationOptions[rel.rightTable]" class="text-xs text-outline py-1">暂无已选关联</span>
          <span v-if="loadingRelationOptions[rel.rightTable]" class="text-xs text-outline py-1">正在加载关联选项…</span>
          <span v-if="relationOptionsError[rel.rightTable]" class="text-xs text-error py-1">关联选项加载失败，已选项未改变；再次点击或聚焦重试。</span>
        </div>
      </div>

      <!-- Save Actions (只读/嵌入模式隐藏；嵌入时由外层底部动作栏渲染)
           统一小尺寸按钮语言 (utils/ui.js)；保存与提交审批始终为两个独立动作。 -->
      <div v-if="!readonly && !embedded" class="border-t border-outline-variant/35 pt-4 space-y-2">
        <InlineNotice />
        <div class="flex items-center justify-end gap-2 flex-wrap">
          <span v-if="footerHint" class="text-[11px] text-outline mr-auto flex items-center gap-1.5">
            <Link class="w-3.5 h-3.5 shrink-0" />
            {{ footerHint }}
          </span>
          <!-- 取消/关闭由表单头部提供，底部只放数据动作，避免重复 -->
          <button
            v-for="act in bottomActions" :key="act.key"
            type="button"
            @click="act.onClick"
            :disabled="act.disabled"
            :title="act.title || ''"
            :class="actionClass(act.variant)"
          >
            <component :is="actionIcon(act.icon)" v-if="act.icon" class="w-3.5 h-3.5" />
            {{ act.label }}
          </button>
        </div>
      </div>
    </form>
  </div>
</template>

<script setup>
import { ref, reactive, computed, onMounted, watch, inject } from 'vue';
import { FileText, RotateCw, Plus, Trash2, Save, Link, Send, Lock, Copy } from 'lucide-vue-next';
import InlineNotice from '../common/InlineNotice.vue';
import { actionClass } from '../../utils/ui';
import { notify, notifyError, notifySuccess, clearNotice } from '../../store/notice';
import { dataEngineApi } from '../../api/dataEngine';
import client from '../../api/client';
import { useDocStatus } from '../../composables/useDocStatus';
import { useApprovalEdit } from '../../composables/useApprovalEdit';
import { approvalEditDiff } from '../../utils/approvalEditDiff';
import { mergeSelectedOptions, isCompleteRelationSelection } from '../../utils/lazyOptions';
import { workflowApi } from '../../api/workflow';
import { appState } from '../../store/app';

const props = defineProps({
  moduleId: {
    type: String,
    required: true
  },
  recordId: {
    type: [Number, String],
    default: null
  },
  activeRole: {
    type: String,
    default: 'viewer'
  },
  // 指定版本号 (版本化模块查看历史版本时传入)
  version: {
    type: [Number, String],
    default: null
  },
  // 只读模式 (版本详情查看复用本表单渲染：全部字段禁用、隐藏写入动作)
  readonly: {
    type: Boolean,
    default: false
  },
  // 嵌入模式 (单据审批视图 DocumentView 复用)：隐藏自带标题栏与底部动作栏，
  // 由外层统一渲染头部/底部 (通过/驳回/日志 + 本表单暴露的数据保存动作)。
  embedded: {
    type: Boolean,
    default: false
  }
});

const emit = defineEmits(['save-success', 'cancel', 'submit-approval', 'save-change-draft']);
const detailReads = inject('documentDetailReads', dataEngineApi);

const isEditMode = computed(() => props.recordId !== null && props.recordId !== undefined);

const loadingMeta = ref(false);
const submitting = ref(false);

const metaData = ref({ mainTable: null, subTables: [], joinTables: [], relations: [] });
const rolePermissions = ref([]); // Table fields bitmasks configured for this role

const formData = ref({});
// 仅在成功读取工作版本后建立基线，避免把加载失败误认为无修改。
let savedFormSnapshot = null;
let loadedRelationTables = new Set();
const relationOptions = reactive({}); // Available options for N:M relations
const loadingRelationOptions = reactive({});
const relationOptionsLoaded = reactive({});
const relationOptionsError = reactive({});
const referenceOptions = reactive({});
const referenceLoaded = reactive({});
const referenceLoading = reactive({});
const referenceErrors = reactive({});
let referenceRequestGeneration = 0;

// 主表是否版本化 (含 logical_id + version)
const isVersioned = computed(() => {
  if (typeof metaData.value.mainTable?.isVersioned === 'boolean') return metaData.value.mainTable.isVersioned;
  const cols = (metaData.value.mainTable?.fields || []).map(f => f.columnName);
  return cols.includes('logical_id') && cols.includes('version');
});

// 版本化主表的系统/生命周期列：表单不录入、不提交
const VERSION_SYSTEM_COLUMNS = ['logical_id', 'version', 'status'];

const mainTableFields = computed(() => {
  if (!metaData.value.mainTable) return [];
  // Exclude 'id', 'created_at', 'updated_at' from manual inputs
  const skip = ['id', 'logical_id', 'created_at', 'updated_at'];
  if (isVersioned.value) skip.push(...VERSION_SYSTEM_COLUMNS);
  return metaData.value.mainTable.fields.filter(f => !skip.includes(f.columnName));
});

// 单据当前生命周期状态 (版本化)：0 草稿可直接保存；(0,99) 审批在途 / 99 完结归档 / -99 取消归档 → 禁直接保存
const docStatus = computed(() => {
  const t = metaData.value.mainTable?.tableName;
  return Number(formData.value[t]?.status ?? 0);
});
const canDirectSave = computed(() => !isVersioned.value || docStatus.value === 0);
const canSubmitApproval = computed(() => !isVersioned.value || !(docStatus.value > 0 && docStatus.value < 99));

// 状态文案规范化（链感知：在途显示审批链节点名），与列表/版本历史一致。
const { formatStatus: formatDocStatusLabel, badgeClass } = useDocStatus(() => props.moduleId);
const docStatusLabel = computed(() => formatDocStatusLabel(docStatus.value));

// ---------- 审批中编辑 ----------
// 审批在途 (0<status<99) 时，当前审批节点的相关人员 (工作流身份可办理待办任务) 若有编辑权限，
// 可编辑在途表单；保存更新提案 (工作版本行 + 实例 payload)，不推进节点，待下一节点确认。
const { approvalEditable, approvalRole, approvalBusinessNo, currentNodeName, returnedToSubmitter, reloadApproval } =
  useApprovalEdit(() => props.moduleId, () => props.recordId);
const inFlight = computed(() =>
  isVersioned.value && isEditMode.value && ((docStatus.value > 0 && docStatus.value < 99) || (docStatus.value === 0 && returnedToSubmitter.value))
);
// 审批中编辑模式下，字段权限取当前工作流角色 (审批角色已授予编辑权限)；否则取数据中心角色。
const effectiveRole = computed(() =>
  (inFlight.value && approvalEditable.value) ? approvalRole.value : props.activeRole
);
const approvalEditMode = computed(() => inFlight.value && approvalEditable.value);

// ---------- 冻结单据「变更」模式 ----------
// 已归档冻结 (99 审批完结 / -99 取消) 的单据默认只读锁定；点击「变更」复刻当前版本数据进入
// 可编辑的变更副本，保存后提交审批生成新版本 (老归档版本保持不变)。
const changeMode = ref(false);
const isFrozen = computed(() =>
  isVersioned.value && isEditMode.value && (docStatus.value === 99 || docStatus.value === -99)
);
// 表单整体锁定：只读查看 / 冻结且未进入变更模式 / 审批在途且非当前节点可编辑人员
const formLocked = computed(() =>
  props.readonly || (isFrozen.value && !changeMode.value) || (inFlight.value && !approvalEditable.value)
);
const currentVersionNo = computed(() => formData.value[metaData.value.mainTable?.tableName]?.version ?? null);

const startChange = () => { changeMode.value = true; };
const cancelChange = async () => {
  changeMode.value = false;
  // 丢弃变更副本上的编辑，恢复冻结只读视图
  await loadRecordDetails();
};

// 可编辑子表由平台元数据的 editable 标志决定 (N:M 中间表 editable=false，
// 写入统一走 relations 多选；平台已标注语义，前端不再自行推断)。
const editableSubTables = computed(() =>
  (metaData.value.subTables || []).filter(s => s.editable !== false)
);

// Helper to filter subTable columns, excluding PK and FK
const getSubFields = (subTable) => {
  return subTable.fields.filter(f => 
    f.columnName !== 'id' && 
    f.columnName !== 'logical_id' &&
    f.columnName !== subTable.foreignKey &&
    f.columnName !== 'created_at' &&
    f.columnName !== 'updated_at'
  );
};

// 必填校验由 field_meta.is_required 元数据驱动 (见 SQL 初始化脚本)，不再硬编码字段名。
// 长文本字段使用 textarea 渲染的通用命名约定 (备注/描述/意见类字段)。
const isLongTextField = (fieldName) => {
  return /remark|description|comment|note/i.test(fieldName);
};

// 系统维护列：不由表单录入，也不随保存载荷提交 (后端自动注入/更新)
const SYSTEM_COLUMNS = ['id', 'logical_id', 'created_at', 'updated_at'];

// Defensive UX permission validator (Unix-style mask validation)
const isFieldWritable = (tableName, columnName, itemId = null) => {
  if (formLocked.value) return false;
  // 版本化主表的系统/生命周期列由平台/审批驱动，任何角色都不可直接写
  if (isVersioned.value && tableName === metaData.value.mainTable?.tableName && VERSION_SYSTEM_COLUMNS.includes(columnName)) {
    return false;
  }
  if (effectiveRole.value === 'admin') return true;
  
  // Find permission record in loaded rolePermissions
  const tablePerm = rolePermissions.value.find(t => t.tableName === tableName);
  if (!tablePerm) return false;
  
  const fieldPerm = tablePerm.fields.find(f => f.columnName === columnName);
  if (!fieldPerm) return false;

  // 子表行按“行是否已存在”判定新增/修改位；主表按表单模式判定。
  // (编辑主记录时新加的子行仍属 INSERT，与后端级联保存的校验口径一致)
  const isSubTable = metaData.value.subTables.some(s => s.tableName === tableName);
  const isRowUpdate = isSubTable
    ? (itemId !== null && itemId !== undefined)
    : isEditMode.value;
  const mask = isRowUpdate ? 1 : 2; // Bit 1 for update, Bit 2 for insert
  
  return (fieldPerm.perm & mask) !== 0;
};

// 当前角色在本表单中是否拥有任何可写字段 (viewer 等纯只读角色禁止提交)
const hasAnyWritableField = computed(() => {
  if (effectiveRole.value === 'admin') return true;
  const tables = [metaData.value.mainTable, ...editableSubTables.value].filter(Boolean);
  return tables.some(t => {
    const tp = rolePermissions.value.find(x => x.tableName === t.tableName);
    return tp && tp.fields.some(f =>
      !SYSTEM_COLUMNS.includes(f.columnName) &&
      f.columnName !== t.foreignKey &&
      (f.perm & 3) !== 0
    );
  });
});

const loadMetadataAndPermissions = async () => {
  loadingMeta.value = true;
  savedFormSnapshot = null;
  loadedRelationTables = new Set();
  changeMode.value = false; // 切换单据/模块/角色或重载时退出变更模式
  try {
    // 1. Load lowcode metadata
    const metaRes = await detailReads.getModuleMeta(props.moduleId);
    if (metaRes) {
      metaData.value = metaRes;
    }

    // 2. Load role bitmask permissions (审批中编辑取当前工作流角色，否则数据中心角色)
    await reloadPermissions();

    // Initialize formData schema
    const initialForm = {};
    if (metaData.value.mainTable) {
      const mainObj = {};
      metaData.value.mainTable.fields.forEach(f => {
        mainObj[f.columnName] = f.dataType === 'NUMBER' || f.dataType === 'DECIMAL' ? null : '';
      });
      initialForm[metaData.value.mainTable.tableName] = mainObj;
    }

    // Initialize JOIN fields keys
    metaData.value.joinTables.forEach(t => {
      const joinObj = {};
      t.fields.forEach(f => {
        joinObj[f.columnName] = '';
      });
      initialForm[t.tableName] = joinObj;
    });

    // Initialize SUB Tables arrays
    metaData.value.subTables.forEach(s => {
      initialForm[s.tableName] = [];
    });

    // Initialize N:M RELATION arrays (like tags)
    metaData.value.relations.forEach(r => {
      initialForm[r.rightTable] = [];
    });

    formData.value = initialForm;

    // 3. Load actual record details if in edit mode
    if (isEditMode.value) {
      await loadRecordDetails();
    }
  } catch (err) {
    console.error('加载表单初始化数据失败:', err);
  } finally {
    loadingMeta.value = false;
  }
};

// Helper function to call the backend permissions config endpoint
const clientGetPermissions = async (moduleId, roleCode) => {
  try {
    return await client.get(`/admin/permission/${moduleId}/${roleCode}`);
  } catch (e) {
    console.warn('获取角色权限配置失败，降级为默认无配置', e);
    return [];
  }
};

// 仅重载字段权限 (不重置 formData / 不重读记录)。
// 有效角色变化时只需刷新权限：若走完整 loadMetadataAndPermissions 会先把 formData 清空 (status→null)，
// 使 docStatus→0、inFlight→false、effectiveRole 在 approvalRole 与 activeRole 之间来回翻转，
// 进而反复触发本 watcher 造成「表单一直刷新」死循环 (审批在途单据 + 非 admin 数据中心角色时尤为明显)。
let permissionRequestGeneration = 0;
const reloadPermissions = async () => {
  const generation = ++permissionRequestGeneration;
  const moduleId = props.moduleId;
  const role = effectiveRole.value;
  rolePermissions.value = [];
  const permRes = await clientGetPermissions(moduleId, role);
  if (generation === permissionRequestGeneration && moduleId === props.moduleId && role === effectiveRole.value) rolePermissions.value = permRes || [];
};

// Load details of the single record
const loadRecordDetails = async () => {
  savedFormSnapshot = null;
  loadedRelationTables = new Set();
  try {
    const payload = {
      id: props.recordId,
      with: []
    };
    if (props.version !== null && props.version !== undefined) {
      payload.version = Number(props.version);
    }
    
    // Request child tables to be nested in response DTO
    metaData.value.subTables.forEach(s => {
      payload.with.push({ tableName: s.tableName });
    });
    metaData.value.relations.forEach(r => {
      payload.with.push({ tableName: r.rightTable });
    });
    metaData.value.joinTables.forEach(j => {
      payload.with.push({ tableName: j.tableName });
    });


    const res = await (detailReads.query || dataEngineApi.query)(props.moduleId, payload, effectiveRole.value);
    const mainRow = res?.[metaData.value.mainTable?.tableName];
    if (!mainRow || typeof mainRow !== 'object' || mainRow.id == null || mainRow.id === '***') {
      throw new Error('单据记录或标识不可用');
    }
    if (res) {
      loadedRelationTables = new Set((metaData.value.relations || [])
        .filter(rel => Array.isArray(res[rel.rightTable])).map(rel => rel.rightTable));
      // Merge values into formData
      Object.keys(res).forEach(key => {
        formData.value[key] = JSON.parse(JSON.stringify(res[key]));
      });
      savedFormSnapshot = JSON.parse(JSON.stringify(formData.value));
    }
  } catch (err) {
    console.error('加载记录详情失败:', err);
  }
};

// 主表参考字段由关系元数据指定，不依据字段名猜测。
const referenceFor = (column) => (metaData.value.joinTables || []).find(j => j.sourceField === column);
const referenceMissing = (join) => {
  const value = formData.value[metaData.value.mainTable?.tableName]?.[join.sourceField];
  return value != null && value !== '' && !(referenceOptions[join.tableName] || []).some(o => String(o[join.targetField]) === String(value));
};
const selectedReferenceText = (join) => {
  const value = formData.value[metaData.value.mainTable?.tableName]?.[join.sourceField];
  if (value === '***') return '***';
  if (value === null || value === undefined || value === '') return '未选择';
  const row = formData.value[join.tableName];
  const label = row?.[join.displayField];
  return label === null || label === undefined || label === '' || label === '***' ? '当前关联不可用' : String(label);
};
const ensureReferenceOptions = (join, column) => {
  if (!isFieldWritable(metaData.value.mainTable.tableName, column)) return;
  if (!referenceLoaded[join.tableName] && !referenceLoading[join.tableName]) loadReferenceOptions(join);
};
const onReferenceChange = (join, event) => {
  // 未取得完整候选项时不得把界面产生的空值覆盖当前关联。
  if (!referenceLoaded[join.tableName]) {
    event.target.value = formData.value[metaData.value.mainTable.tableName]?.[join.sourceField] ?? '';
    return;
  }
  selectReference(join, event.target.value);
};
const referenceValue = (join, field) => {
  const value = formData.value[join.tableName]?.[field.columnName];
  return value === null || value === undefined || value === '' ? '—' : value;
};
const selectReference = (join, value) => {
  const row = (referenceOptions[join.tableName] || []).find(o => String(o[join.targetField]) === String(value));
  // 保存关联键而不是标签；清除关联使用 null。
  formData.value[metaData.value.mainTable.tableName][join.sourceField] = row ? row[join.targetField] : null;
  formData.value[join.tableName] = row ? { ...row } : {};
};
const loadReferenceOptions = async (join, generation = referenceRequestGeneration) => {
  const role = effectiveRole.value;
  referenceLoading[join.tableName] = true;
  referenceErrors[join.tableName] = false;
  try {
    const result = await detailReads.getReferenceOptions(props.moduleId, join.tableName, role);
    if (generation !== referenceRequestGeneration || role !== effectiveRole.value) return;
    if (!Array.isArray(result)) throw new Error('候选项响应无效');
    referenceOptions[join.tableName] = result;
    referenceLoaded[join.tableName] = true;
  } catch (e) {
    if (generation !== referenceRequestGeneration || role !== effectiveRole.value) return;
    referenceOptions[join.tableName] = [];
    referenceLoaded[join.tableName] = false;
    referenceErrors[join.tableName] = true;
  } finally {
    if (generation === referenceRequestGeneration && role === effectiveRole.value) referenceLoading[join.tableName] = false;
  }
};
// 身份/单据/数据变化时丢弃候选快照；不改动业务主表和已选关联。
const resetOptionState = (clearJoinData = false) => {
  referenceRequestGeneration++;
  for (const join of metaData.value.joinTables || []) {
    referenceOptions[join.tableName] = [];
    referenceLoaded[join.tableName] = false;
    referenceLoading[join.tableName] = false;
    referenceErrors[join.tableName] = false;
    if (clearJoinData) formData.value[join.tableName] = {};
  }
  for (const rel of metaData.value.relations || []) {
    relationRequestGenerations.set(rel.rightTable, (relationRequestGenerations.get(rel.rightTable) || 0) + 1);
    relationOptions[rel.rightTable] = [];
    relationOptionsLoaded[rel.rightTable] = false;
    relationOptionsError[rel.rightTable] = false;
    loadingRelationOptions[rel.rightTable] = false;
  }
};

// Lazy load master list of N:M options (e.g. tag options list)
// 通过模块关系候选项接口按元数据加载右表全集，不再硬编码模块/表名。
const relationRequestGenerations = new Map();
const loadRelationOptions = async (tableName) => {
  const generation = (relationRequestGenerations.get(tableName) || 0) + 1;
  relationRequestGenerations.set(tableName, generation);
  const moduleId = props.moduleId;
  const role = effectiveRole.value;
  const current = () => relationRequestGenerations.get(tableName) === generation && moduleId === props.moduleId && role === effectiveRole.value;
  relationOptionsError[tableName] = false;
  loadingRelationOptions[tableName] = true;
  try {
    const res = await detailReads.getRelationOptions(moduleId, tableName, role);
    if (!Array.isArray(res)) throw new Error('候选项响应无效');
    if (current()) { relationOptions[tableName] = res; relationOptionsLoaded[tableName] = true; }
  } catch (err) {
    if (current()) {
      console.warn(`加载关系选项失败 [${tableName}]:`, err);
      relationOptions[tableName] = [];
      relationOptionsLoaded[tableName] = false;
      relationOptionsError[tableName] = true;
    }
  } finally {
    if (current()) loadingRelationOptions[tableName] = false;
  }
};

const ensureRelationOptions = tableName => {
  if (!formLocked.value && !relationOptionsLoaded[tableName] && !loadingRelationOptions[tableName]) loadRelationOptions(tableName);
};

const visibleRelationOptions = rel => mergeSelectedOptions(formData.value[rel.rightTable], relationOptionsLoaded[rel.rightTable] ? relationOptions[rel.rightTable] : [], 'id');

// SubTables rows operations
const addSubRow = (tableName) => {
  if (!formData.value[tableName]) {
    formData.value[tableName] = [];
  }
  const sub = metaData.value.subTables.find(s => s.tableName === tableName);
  const newRow = {};
  sub.fields.forEach(f => {
    newRow[f.columnName] = f.dataType === 'NUMBER' || f.dataType === 'DECIMAL' ? null : '';
  });
  formData.value[tableName].push(newRow);
};

const removeSubRow = (tableName, index) => {
  formData.value[tableName].splice(index, 1);
};

// N:M Checkbox binding helpers
const isRelationChecked = (tableName, targetId) => {
  const list = formData.value[tableName] || [];
  return list.some(item => item.id === targetId);
};

const toggleRelation = (tableName, option) => {
  if (!formData.value[tableName]) {
    formData.value[tableName] = [];
  }
  const list = formData.value[tableName];
  const idx = list.findIndex(item => item.id === option.id);
  if (idx !== -1) {
    list.splice(idx, 1);
  } else {
    list.push(option);
  }
};

// ---------- 保存载荷构建与必填校验 ----------
const isEmptyValue = (val) => val === null || val === undefined || val === '';

// 数值输入归一化：空字符串 -> null，避免把 '' 写入数值列
const normalizeValue = (field, val) => {
  if ((field.dataType === 'NUMBER' || field.dataType === 'DECIMAL') && val === '') return null;
  return val;
};

// 必填校验由 field_meta.is_required 驱动，仅校验当前场景可写的字段
const validateRequired = () => {
  const main = metaData.value.mainTable;
  if (main) {
    const mainObj = formData.value[main.tableName] || {};
    for (const f of main.fields) {
      if (!f.required || SYSTEM_COLUMNS.includes(f.columnName)) continue;
      if (!isFieldWritable(main.tableName, f.columnName)) continue;
      if (isEmptyValue(mainObj[f.columnName])) {
        return `主表字段「${f.label}」为必填项`;
      }
    }
  }
  for (const sub of editableSubTables.value) {
    const rows = formData.value[sub.tableName] || [];
    for (let i = 0; i < rows.length; i++) {
      for (const f of sub.fields) {
        if (!f.required || SYSTEM_COLUMNS.includes(f.columnName) || f.columnName === sub.foreignKey) continue;
        if (!isFieldWritable(sub.tableName, f.columnName, rows[i].id)) continue;
        if (isEmptyValue(rows[i][f.columnName])) {
          return `「${sub.tableNameLabel || sub.tableName}」第 ${i + 1} 行的「${f.label}」为必填项`;
        }
      }
    }
  }
  return null;
};

// 按列权限构建级联保存载荷：
// - 仅携带当前场景可写的业务字段，剔除系统列 (id/时间戳/外键) 与脱敏值 '***'
// - JOIN 参考表数据不提交 (后端只维护主表/子表/多对多中间表)
// - 多对多关系仅提交 [{ id }]
const buildSavePayload = (data = formData.value) => {
  const payload = {};
  const main = metaData.value.mainTable;
  if (main) {
    const mainObj = data[main.tableName] || {};
    const mainPayload = {};
    if (isEditMode.value && mainObj.id !== undefined && mainObj.id !== null) {
      mainPayload.id = mainObj.id;
    }
    main.fields.forEach(f => {
      if (SYSTEM_COLUMNS.includes(f.columnName)) return;
      const val = mainObj[f.columnName];
      if (val === undefined || val === '***') return;
      if (!isFieldWritable(main.tableName, f.columnName)) return;
      mainPayload[f.columnName] = normalizeValue(f, val);
    });
    payload[main.tableName] = mainPayload;
  }

  editableSubTables.value.forEach(sub => {
    const rows = data[sub.tableName] || [];
    payload[sub.tableName] = rows.map(row => {
      const item = {};
      if (row.id !== undefined && row.id !== null) item.id = row.id;
      sub.fields.forEach(f => {
        if (SYSTEM_COLUMNS.includes(f.columnName) || f.columnName === sub.foreignKey) return;
        const val = row[f.columnName];
        if (val === undefined || val === '***') return;
        if (!isFieldWritable(sub.tableName, f.columnName, row.id)) return;
        item[f.columnName] = normalizeValue(f, val);
      });
      return item;
    });
  });

  metaData.value.relations.forEach(rel => {
    const list = data[rel.rightTable] || [];
    // 关联键不可读时不能用不完整集合覆盖后端关联。
    if (!isCompleteRelationSelection(list, !isEditMode.value || loadedRelationTables.has(rel.rightTable))) return;
    payload[rel.rightTable] = list
      .filter(item => item && item.id !== undefined && item.id !== null)
      .map(item => ({ id: item.id }));
  });

  return payload;
};

// 完整单据提案：主表业务字段 + 子表明细 + 多对多关联 (提交审批 / 保存变更草稿共用)
const buildProposalPayload = (data = formData.value) => {
  const full = buildSavePayload(data);
  const main = metaData.value.mainTable;
  const mainFields = { ...(full[main.tableName] || {}) };
  delete mainFields.id; // 逻辑 id 由后端按 recordId 定位，提案不携带
  const payload = { ...mainFields };
  editableSubTables.value.forEach(sub => { payload[sub.tableName] = full[sub.tableName] || []; });
  metaData.value.relations.forEach(rel => { if (Object.hasOwn(full, rel.rightTable)) payload[rel.rightTable] = full[rel.rightTable]; });
  return payload;
};

// 保存变更草稿：冻结单据的变更副本落成 status=0 的草稿新版本，**不发起审批**。
// 与「提交审批」拆分：可先反复保存草稿，确认无误后再单独提交。
const saveChangeDraft = () => {
  if (isEditMode.value && !savedFormSnapshot) { notifyError('单据尚未成功加载，无法保存，请刷新后重试。'); return; }
  if (!hasAnyWritableField.value) {
    notifyError('当前角色在本模块没有任何可写字段，无法保存。');
    return;
  }
  const requiredError = validateRequired();
  if (requiredError) { notifyError(requiredError); return; }
  if (!metaData.value.mainTable) return;
  clearNotice();
  emit('save-change-draft', { recordId: props.recordId, payload: buildProposalPayload() });
};

// 提交变更审批：将当前编辑值作为提案 (不直接落库)，由后端捕获修改前基线，审批通过后回写
const submitApproval = () => {
  if (isEditMode.value && !savedFormSnapshot) { notifyError('单据尚未成功加载，无法提交，请刷新后重试。'); return; }
  if (!hasAnyWritableField.value) {
    notifyError('当前角色在本模块没有任何可写字段，无法提交变更。');
    return;
  }
  const requiredError = validateRequired();
  if (requiredError) {
    notifyError(requiredError);
    return;
  }
  const main = metaData.value.mainTable;
  if (!main) return;
  clearNotice();
  // 提案须携带完整单据 (主表 + 子表明细 + 多对多关联)：无论草稿提交还是冻结「变更」，
  // 提交前在表单上做的明细/标签编辑都随提案一并提交，避免「新选择的标签/明细未保存且无日志」。
  emit('submit-approval', {
    mainTable: main.tableName, recordId: props.recordId,
    payload: buildProposalPayload(), isChange: changeMode.value,
  });
};

const handleSubmit = async () => {
  if (isEditMode.value && !savedFormSnapshot) { notifyError('单据尚未成功加载，无法保存，请刷新后重试。'); return; }
  if (!hasAnyWritableField.value) {
    notifyError('当前角色在本模块没有任何可写字段，无法提交保存。');
    return;
  }
  const requiredError = validateRequired();
  if (requiredError) {
    notifyError(requiredError);
    return;
  }
  submitting.value = true;
  try {
    // Cascade Save (仅提交权限允许且非脱敏的字段)。X-Role=effectiveRole 鉴权；X-Operator=数据中心当前人员 审计
    detailReads.invalidate?.();
    const res = await dataEngineApi.save(props.moduleId, buildSavePayload(), effectiveRole.value, appState.currentUser);
    detailReads.invalidate?.();
    if (res !== undefined && res !== null) {
      // 保存 = 只更新表单内容：原地回读落库值，不重挂载表单、不发起审批、不改单据状态
      if (isEditMode.value) await loadRecordDetails();
      notifySuccess(isEditMode.value
        ? (isVersioned.value ? '已保存，单据仍等待提交；需要审批时再点「提交审批」。' : '已保存。')
        : '已创建单据，等待提交，可继续编辑或提交审批。');
      emit('save-success', res);
    }
  } catch (err) {
    // Show validation error returned by backend
    detailReads.invalidate?.();
    appState.refreshTrigger++; // 服务端可能已提交但响应丢失
    notifyError(err.response?.data?.message || '保存失败，请检查填写内容。');
  } finally {
    submitting.value = false;
  }
};

// 审批中编辑保存：当前审批节点人员修改在途表单 → 更新提案 (工作版本行 + 实例 payload)，
// 不推进节点、不离开表单，编辑后的值待下一节点审批人确认 (随后在审批面板「通过」流转)。
const saveApprovalEdit = async ({ payload: providedPayload, quiet = false } = {}) => {
  if (isEditMode.value && !savedFormSnapshot) { notifyError('单据尚未成功加载，无法保存，请刷新后重试。'); return false; }
  if (!hasAnyWritableField.value) {
    notifyError('当前身份在本模块没有任何可写字段，无法编辑。');
    return;
  }
  const requiredError = validateRequired();
  if (requiredError) { notifyError(requiredError); return; }
  if (!approvalBusinessNo.value) { notifyError('未找到在途审批流程，无法保存编辑。'); return; }
  submitting.value = true;
  try {
    // 完整单据提案：主表业务字段 + 子表明细 + 多对多关联 (与变更副本一致，避免丢字段)
    const payload = providedPayload ?? buildProposalPayload();
    // userId=工作流身份 (鉴权/路由)；operator=数据中心当前人员 (审计/展示操作人)
    const routingUser = appState.simulationMode === 'user' ? appState.currentWorkflowUser : appState.currentWorkflowRole;
    detailReads.invalidate?.();
    await workflowApi.updateProposal(approvalBusinessNo.value, payload, routingUser, undefined, appState.currentUser);
    detailReads.invalidate?.();
    if (!quiet) notifySuccess('修改已保存，将待下一节点审批人确认。');
    await loadRecordDetails();   // 重载工作版本行 (含编辑后的值)
    appState.refreshTrigger++;   // 刷新审批面板 (变更对比) 与审批上下文
    return true;
  } catch (err) {
    detailReads.invalidate?.();
    appState.refreshTrigger++; // 服务端可能已提交但响应丢失
    notifyError(err.response?.data?.message || '保存失败，请检查填写内容。');
    return false;
  } finally {
    submitting.value = false;
  }
};

// 身份或权限切换后，不能把已输入但当前已不可写的修改静默丢弃。
const hasUnwritableChanges = () => {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const main = metaData.value.mainTable;
  const oldMain = savedFormSnapshot[main.tableName] || {};
  const newMain = formData.value[main.tableName] || {};
  for (const f of main.fields) {
    if (SYSTEM_COLUMNS.includes(f.columnName) || (isVersioned.value && VERSION_SYSTEM_COLUMNS.includes(f.columnName))) continue;
    if (!same(normalizeValue(f, oldMain[f.columnName]), normalizeValue(f, newMain[f.columnName])) && !isFieldWritable(main.tableName, f.columnName)) return true;
  }
  for (const sub of editableSubTables.value) {
    const oldRows = savedFormSnapshot[sub.tableName] || [];
    const rows = formData.value[sub.tableName] || [];
    if (formLocked.value && !same(oldRows, rows)) return true;
    for (const row of rows) {
      const old = row.id == null ? null : oldRows.find(r => String(r.id) === String(row.id));
      for (const f of sub.fields) {
        if (SYSTEM_COLUMNS.includes(f.columnName) || f.columnName === sub.foreignKey) continue;
        const val = normalizeValue(f, row[f.columnName]);
        if (!old && isEmptyValue(val)) continue;
        if (!same(old ? normalizeValue(f, old[f.columnName]) : undefined, val) && !isFieldWritable(sub.tableName, f.columnName, row.id)) return true;
      }
    }
  }
  if (formLocked.value) for (const rel of metaData.value.relations) {
    const ids = rows => (rows || []).map(r => r.id);
    if (!same(ids(savedFormSnapshot[rel.rightTable]), ids(formData.value[rel.rightTable]))) return true;
  }
  return false;
};

// 通过/驳回前只保存用户未手动保存的变化；没有变化不产生编辑任务或日志。
const prepareApprovalAction = async (businessNo) => {
  if (loadingMeta.value || !savedFormSnapshot || !metaData.value.mainTable) {
    notifyError('单据内容尚未成功加载，无法确认未保存修改，请刷新后重试。');
    return { ok: false, saved: false };
  }
  if (hasUnwritableChanges()) {
    notifyError('表单含当前身份无法保存的修改，请切回有权限的身份或恢复原值后重试。');
    return { ok: false, saved: false };
  }
  const before = buildProposalPayload(savedFormSnapshot);
  const after = buildProposalPayload();
  const payload = approvalEditDiff(before, after);
  if (!Object.keys(payload).length) return { ok: true, saved: false };
  if (!approvalEditMode.value || approvalBusinessNo.value !== businessNo) {
    notifyError('审批编辑上下文已变化，无法保存未提交的修改，请核对后重试。');
    return { ok: false, saved: false };
  }
  const saved = await saveApprovalEdit({ payload, quiet: true });
  return { ok: saved === true, saved: saved === true };
};

// ---------- 底部数据动作 (嵌入模式由 DocumentView 渲染，独立模式由本表单底部渲染) ----------
// 「保存」与「提交审批」始终是两个独立动作：保存只落库不发起流程，提交审批只发起流程。
const bottomActions = computed(() => {
  if (props.readonly) return [];
  const busy = submitting.value;
  const writable = hasAnyWritableField.value;
  if (isFrozen.value && !changeMode.value) {
    return [{ key: 'change', label: '变更', icon: 'Copy', variant: 'primary', disabled: !writable, onClick: startChange, title: '复刻当前版本进入可编辑的变更副本' }];
  }
  if (changeMode.value) {
    return [
      { key: 'cancelChange', label: '取消变更', variant: 'ghost', onClick: cancelChange },
      { key: 'saveChangeDraft', label: busy ? '保存中…' : '保存', icon: 'Save', variant: 'primary', disabled: busy || !writable, onClick: saveChangeDraft, title: '把变更副本保存为等待提交的新版本，不发起审批' },
      { key: 'submitApproval', label: '提交审批', icon: 'Send', variant: 'accent', disabled: busy || !writable, onClick: submitApproval, title: '基于当前版本生成新版本并提交审批，原归档版本保持不变' },
    ];
  }
  if (approvalEditMode.value) {
    return [{ key: 'saveApprovalEdit', label: busy ? '保存中…' : '保存', icon: 'Save', variant: 'primary', disabled: busy || !writable, onClick: saveApprovalEdit, title: '保存修改更新审批提案，不推进节点，待下一节点审批人确认' }];
  }
  const acts = [
    { key: 'save', label: busy ? '保存中…' : '保存', icon: 'Save', variant: 'primary', disabled: busy || !writable || !canDirectSave.value, onClick: handleSubmit, title: isEditMode.value ? '仅更新表单内容并落库，单据保持等待提交状态，不发起审批' : '创建等待提交的单据 (不发起审批)' },
  ];
  if (isEditMode.value) {
    acts.push({ key: 'submitApproval', label: '提交审批', icon: 'Send', variant: 'accent', disabled: busy || !writable || !canSubmitApproval.value, onClick: submitApproval, title: '让单据进入审批流程 (当前编辑内容随提交一并落库)，审批通过后归档生效' });
  }
  return acts;
});
const actionIcon = (name) => ({ Save, Send, Copy }[name] || Save);
// 独立模式底部提示 (嵌入模式由外层 statusHint 渲染)
const footerHint = computed(() => statusHint.value || (!hasAnyWritableField.value ? '当前角色为只读身份，无可写字段' : ''));
const statusHint = computed(() => {
  if (props.readonly) return '';
  if (changeMode.value) return '变更副本：可先「保存」，确认后再「提交审批」';
  if (isFrozen.value && !changeMode.value) return '单据已归档冻结，数据只读';
  if (approvalEditMode.value) return `${currentNodeName.value || docStatusLabel.value}：您可编辑${props.embedded ? '，通过或驳回前会先保存修改' : '，保存后待下一节点确认'}`;
  if (inFlight.value && !approvalEditable.value) return `${docStatusLabel.value}，暂不可编辑或重复发起`;
  if (!hasAnyWritableField.value) return '当前角色为只读身份，无可写字段';
  // 草稿：明确两个动作的分工——保存只更新内容，提交才进入审批流程
  if (isVersioned.value && isEditMode.value && docStatus.value === 0) return '等待提交：保存仅更新表单内容，提交审批后进入审批流程';
  return '';
});

defineExpose({
  bottomActions, statusHint, submitting, docStatusLabel, saveApprovalEdit, prepareApprovalAction,
  reload: loadMetadataAndPermissions,
});

watch(() => props.moduleId, () => {
  resetOptionState();
  loadMetadataAndPermissions();
});

watch(() => props.recordId, () => {
  resetOptionState();
  loadMetadataAndPermissions();
});

// 有效角色变化 (数据中心角色切换 / 进入或退出审批中编辑) → 仅重新加载字段权限。
// 不能走完整 loadMetadataAndPermissions：它会清空 formData 使 effectiveRole 翻转，触发本 watcher 死循环。
watch(effectiveRole, () => {
  reloadPermissions();
  resetOptionState(true);
}, { flush: 'sync' });

watch(() => appState.refreshTrigger, () => resetOptionState(), { flush: 'sync' });

onMounted(() => {
  loadMetadataAndPermissions();
});
</script>
