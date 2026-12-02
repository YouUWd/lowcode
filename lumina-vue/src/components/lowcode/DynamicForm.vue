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
      <button @click="$emit('cancel')" class="px-4 py-1.5 border border-outline-variant text-on-surface-variant text-xs font-semibold rounded-lg hover:bg-surface-container transition-colors cursor-pointer">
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
          可直接修改表单；点击「保存修改」更新审批提案（不推进节点），修改后的值将待下一节点审批人确认。
        </p>
      </div>

      <!-- 摘要卡 (参考登记单 UI：图标 + 关键字段概览 + 关联标签徽章) -->
      <div class="rounded-xl border border-outline-variant/30 bg-surface-container-low/50 p-4 flex items-start gap-4">
        <div class="w-10 h-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
          <FileText class="w-5 h-5" />
        </div>
        <div class="flex-1 min-w-0 space-y-2">
          <div class="flex flex-wrap items-center gap-x-6 gap-y-1">
            <div v-for="field in summaryFields" :key="field.columnName" class="flex items-center gap-1.5 text-xs">
              <span class="text-outline">{{ field.label }}:</span>
              <span class="font-bold text-on-surface font-mono truncate max-w-[180px]">{{ summaryValue(field) }}</span>
            </div>
            <span class="px-2 py-0.5 rounded border text-[10px] font-bold" :class="badgeClass(docStatus)">
              {{ changeMode ? '变更中' : (approvalEditMode ? (currentNodeName || docStatusLabel) : docStatusLabel) }}
            </span>
          </div>
          <div v-if="summaryRelations.length" class="flex flex-wrap items-center gap-2">
            <template v-for="rel in summaryRelations" :key="rel.label">
              <span v-for="(item, i) in rel.items" :key="rel.label + i" class="px-2 py-0.5 rounded-full bg-primary/10 text-primary text-[10px] font-bold">{{ item }}</span>
            </template>
          </div>
        </div>
      </div>

      <!-- 分页签栏 (带计数) -->
      <div class="flex items-center gap-1 border-b border-outline-variant/25 overflow-x-auto">
        <button
          v-for="t in formTabs" :key="t.key"
          type="button"
          @click="activeTab = t.key"
          class="px-4 py-2.5 text-xs font-bold whitespace-nowrap border-b-2 -mb-px transition-colors cursor-pointer flex items-center gap-1.5"
          :class="activeTab === t.key ? 'text-primary border-primary' : 'text-on-surface-variant border-transparent hover:text-on-surface'"
        >
          {{ t.label }}
          <span v-if="t.count !== null" class="px-1.5 py-0.5 rounded-full text-[9px] font-bold" :class="activeTab === t.key ? 'bg-primary/15 text-primary' : 'bg-surface-container-high text-outline'">{{ t.count }}</span>
        </button>
      </div>

      <!-- Tab: 基本信息 (主表 + 关联参考) -->
      <div v-show="activeTab === 'main'" class="space-y-6">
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
            
            <!-- String Input -->
            <input 
              v-if="field.dataType === 'STRING' && !isLongTextField(field.columnName)"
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
            <div v-for="field in t.fields" :key="field.columnName" class="space-y-1">
              <label class="text-xs font-bold text-on-surface-variant flex items-center gap-1.5">
                <Link class="w-3.5 h-3.5 text-secondary" />
                <span>{{ t.tableNameLabel || t.tableName }} - {{ field.label }}</span>
              </label>
              <div class="px-3.5 py-2 bg-surface-container-high/60 border border-outline-variant/30 rounded-xl text-sm text-outline select-none font-mono">
                {{ formData[t.tableName]?.[field.columnName] || '关联生成，提交后更新' }}
              </div>
            </div>
          </div>
        </div>
      </div>
      </div><!-- /Tab 基本信息 -->

      <!-- 3. SUB Tables Group (1:N One-to-Many cascade items; N:M 中间表不在此编辑) -->
      <div v-for="sub in editableSubTables" :key="sub.tableName" v-show="activeTab === 'sub:' + sub.tableName" class="space-y-4">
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
      <div v-for="rel in metaData.relations" :key="rel.rightTable" v-show="activeTab === 'rel:' + rel.rightTable" class="space-y-4">
        <h4 class="text-xs font-extrabold uppercase tracking-wider text-primary border-l-2 border-primary pl-2">
          {{ rel.rightTableLabel || rel.name }} 关联 (N:M 多对多)
        </h4>
        <div class="flex flex-wrap gap-3 p-4 rounded-xl border border-outline-variant/20 bg-surface-container-low/40">
          <div v-if="loadingRelationOptions[rel.rightTable]" class="text-xs text-outline flex items-center gap-1.5 py-1">
            <RotateCw class="w-3.5 h-3.5 animate-spin" /> Loading tags...
          </div>
          <template v-else>
            <label 
              v-for="opt in relationOptions[rel.rightTable]" 
              :key="opt.id"
              class="flex items-center gap-2 px-3.5 py-1.5 rounded-xl border transition-all cursor-pointer select-none"
              :class="isRelationChecked(rel.rightTable, opt.id) 
                ? 'bg-primary/10 border-primary text-primary font-medium' 
                : 'bg-surface-container-lowest border-outline-variant/60 text-on-surface hover:border-outline'"
            >
              <input 
                type="checkbox"
                class="hidden"
                :disabled="formLocked"
                :checked="isRelationChecked(rel.rightTable, opt.id)"
                @change="toggleRelation(rel.rightTable, opt)"
              />
              <span>{{ opt[rel.displayField || 'name'] }}</span>
            </label>
          </template>
        </div>
      </div>

      <!-- Save Actions (只读/嵌入模式隐藏；嵌入时由外层底部动作栏渲染) -->
      <div v-if="!readonly && !embedded" class="border-t border-outline-variant/35 pt-6 flex items-center justify-end gap-3">
        <span v-if="!hasAnyWritableField" class="text-xs text-outline mr-auto flex items-center gap-1">
          <Link class="w-3.5 h-3.5" />
          当前角色为只读身份，无可写字段
        </span>

        <!-- 冻结且未进入变更模式：提供「变更」入口 (复刻当前版本 → 保存生成新版本) -->
        <template v-if="isFrozen && !changeMode">
          <span class="text-[11px] text-outline mr-auto flex items-center gap-1">
            <Lock class="w-3.5 h-3.5" />
            单据已归档冻结，数据只读
          </span>
          <button
            type="button"
            @click="$emit('cancel')"
            class="px-5 py-2.5 text-sm font-semibold text-on-surface-variant hover:bg-surface-container rounded-xl transition-colors cursor-pointer"
          >
            关闭
          </button>
          <button
            type="button"
            @click="startChange"
            :disabled="!hasAnyWritableField"
            class="px-8 py-2.5 bg-primary text-on-primary text-sm font-bold rounded-xl hover:bg-primary/95 shadow-md active:scale-[0.98] transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
            title="复刻当前版本数据创建变更副本，编辑保存后生成新版本"
          >
            <Copy class="w-4 h-4" />
            <span>变更</span>
          </button>
        </template>

        <!-- 变更模式 (编辑变更副本)：保存生成新版本并提交审批 -->
        <template v-else-if="changeMode">
          <button
            type="button"
            @click="cancelChange"
            class="px-5 py-2.5 text-sm font-semibold text-on-surface-variant hover:bg-surface-container rounded-xl transition-colors cursor-pointer"
          >
            取消变更
          </button>
          <button
            type="button"
            @click="submitApproval"
            :disabled="submitting || !hasAnyWritableField"
            class="px-8 py-2.5 bg-primary text-on-primary text-sm font-bold rounded-xl hover:bg-primary/95 shadow-md active:scale-[0.98] transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
            title="保存变更副本，生成新版本并提交审批，原归档版本保持不变"
          >
            <Send class="w-4 h-4" />
            <span>{{ submitting ? '提交中…' : '保存变更（生成新版本）' }}</span>
          </button>
        </template>

        <!-- 审批中编辑 (当前审批节点相关人员 + 有编辑权限)：保存修改更新提案，待下一节点确认 -->
        <template v-else-if="approvalEditMode">
          <span class="text-[11px] text-amber-600 mr-auto flex items-center gap-1">
            <Link class="w-3.5 h-3.5" />
            {{ currentNodeName || docStatusLabel }}：您可编辑，保存后待下一节点确认
          </span>
          <button
            type="button"
            @click="$emit('cancel')"
            class="px-5 py-2.5 text-sm font-semibold text-on-surface-variant hover:bg-surface-container rounded-xl transition-colors cursor-pointer"
          >
            关闭
          </button>
          <button
            type="button"
            @click="saveApprovalEdit"
            :disabled="submitting || !hasAnyWritableField"
            class="px-8 py-2.5 bg-primary text-on-primary text-sm font-bold rounded-xl hover:bg-primary/95 shadow-md active:scale-[0.98] transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
            title="保存修改更新审批提案，不推进节点，待下一节点审批人确认"
          >
            <Save class="w-4 h-4" />
            <span>{{ submitting ? '保存中…' : '保存修改（待下一节点确认）' }}</span>
          </button>
        </template>

        <!-- 常规 (草稿 / 新建 / 审批在途只读) -->
        <template v-else>
          <button
            type="button"
            @click="$emit('cancel')"
            class="px-5 py-2.5 text-sm font-semibold text-on-surface-variant hover:bg-surface-container rounded-xl transition-colors cursor-pointer"
          >
            取消
          </button>
          <span v-if="isVersioned && isEditMode && !canDirectSave" class="text-[11px] text-amber-600 mr-auto flex items-center gap-1">
            <Link class="w-3.5 h-3.5" />
            {{ docStatusLabel }}，暂不可编辑或重复发起
          </span>
          <button
            v-if="isEditMode"
            type="button"
            @click="submitApproval"
            :disabled="submitting || !hasAnyWritableField || !canSubmitApproval"
            class="px-6 py-2.5 border border-primary/40 text-primary text-sm font-bold rounded-xl hover:bg-primary/5 active:scale-[0.98] transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
            title="将当前修改作为提案提交审批，审批通过后才写入业务表"
          >
            <Send class="w-4 h-4" />
            <span>提交变更审批</span>
          </button>
          <button
            type="submit"
            :disabled="submitting || !hasAnyWritableField || !canDirectSave"
            class="px-8 py-2.5 bg-primary text-on-primary text-sm font-bold rounded-xl hover:bg-primary/95 shadow-md active:scale-[0.98] transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
          >
            <Save class="w-4 h-4" />
            <span>{{ isEditMode ? '验证并保存' : '确认创建' }}</span>
          </button>
        </template>
      </div>
    </form>
  </div>
</template>

<script setup>
import { ref, reactive, computed, onMounted, watch } from 'vue';
import { FileText, RotateCw, Plus, Trash2, Save, Link, Send, Lock, Copy } from 'lucide-vue-next';
import { dataEngineApi } from '../../api/dataEngine';
import client from '../../api/client';
import { useDocStatus } from '../../composables/useDocStatus';
import { useApprovalEdit } from '../../composables/useApprovalEdit';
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

const emit = defineEmits(['save-success', 'cancel', 'submit-approval']);

const isEditMode = computed(() => props.recordId !== null && props.recordId !== undefined);

const loadingMeta = ref(false);
const submitting = ref(false);

const metaData = ref({ mainTable: null, subTables: [], joinTables: [], relations: [] });
const rolePermissions = ref([]); // Table fields bitmasks configured for this role

const formData = ref({});
const relationOptions = reactive({}); // Available options for N:M relations
const loadingRelationOptions = reactive({});

// 主表是否版本化 (含 logical_id + version)
const isVersioned = computed(() => {
  const cols = (metaData.value.mainTable?.fields || []).map(f => f.columnName);
  return cols.includes('logical_id') && cols.includes('version');
});

// 版本化主表的系统/生命周期列：表单不录入、不提交
const VERSION_SYSTEM_COLUMNS = ['logical_id', 'version', 'status'];

const mainTableFields = computed(() => {
  if (!metaData.value.mainTable) return [];
  // Exclude 'id', 'created_at', 'updated_at' from manual inputs
  const skip = ['id', 'created_at', 'updated_at'];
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
const { approvalEditable, approvalRole, approvalBusinessNo, currentNodeName, reloadApproval } =
  useApprovalEdit(() => props.moduleId, () => props.recordId);
const inFlight = computed(() =>
  isVersioned.value && isEditMode.value && docStatus.value > 0 && docStatus.value < 99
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
const SYSTEM_COLUMNS = ['id', 'created_at', 'updated_at'];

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
  changeMode.value = false; // 切换单据/模块/角色或重载时退出变更模式
  try {
    // 1. Load lowcode metadata
    const metaRes = await dataEngineApi.getModuleMeta(props.moduleId);
    if (metaRes) {
      metaData.value = metaRes;
    }

    // 2. Load role bitmask permissions (审批中编辑取当前工作流角色，否则数据中心角色)
    const permRes = await clientGetPermissions(props.moduleId, effectiveRole.value);
    if (permRes) {
      rolePermissions.value = permRes;
    }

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
      // Trigger lazy loading of available tag entities options
      loadRelationOptions(r.rightTable);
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

// Load details of the single record
const loadRecordDetails = async () => {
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


    const res = await dataEngineApi.query(props.moduleId, payload, effectiveRole.value);
    if (res) {
      // Merge values into formData
      Object.keys(res).forEach(key => {
        formData.value[key] = res[key];
      });
    }
  } catch (err) {
    console.error('加载记录详情失败:', err);
  }
};

// Lazy load master list of N:M options (e.g. tag options list)
// 通过模块关系候选项接口按元数据加载右表全集，不再硬编码模块/表名。
const loadRelationOptions = async (tableName) => {
  loadingRelationOptions[tableName] = true;
  try {
    const res = await dataEngineApi.getRelationOptions(props.moduleId, tableName, effectiveRole.value);
    relationOptions[tableName] = Array.isArray(res) ? res : [];
  } catch (err) {
    console.warn(`加载关系选项失败 [${tableName}]:`, err);
    relationOptions[tableName] = [];
  } finally {
    loadingRelationOptions[tableName] = false;
  }
};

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
const buildSavePayload = () => {
  const payload = {};
  const main = metaData.value.mainTable;
  if (main) {
    const mainObj = formData.value[main.tableName] || {};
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
    const rows = formData.value[sub.tableName] || [];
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
    const list = formData.value[rel.rightTable] || [];
    payload[rel.rightTable] = list
      .filter(item => item && item.id !== undefined && item.id !== null)
      .map(item => ({ id: item.id }));
  });

  return payload;
};

// 提交变更审批：将当前编辑值作为提案 (不直接落库)，由后端捕获修改前基线，审批通过后回写
const submitApproval = () => {
  if (!hasAnyWritableField.value) {
    alert('当前角色在本模块没有任何可写字段，无法提交变更。');
    return;
  }
  const requiredError = validateRequired();
  if (requiredError) {
    alert(requiredError);
    return;
  }
  const main = metaData.value.mainTable;
  if (!main) return;
  const full = buildSavePayload();
  const mainFields = { ...(full[main.tableName] || {}) };
  delete mainFields.id; // 逻辑 id 由后端按 targetRecordId 定位，提案不携带
  const payload = { ...mainFields };
  // 冻结单据「变更」复刻当前版本：提案须携带完整单据 (主表 + 子表明细 + 多对多关联)，
  // 副本上的明细/标签编辑随提案一并提交，避免保存时丢失；常规草稿提交沿用主表提案。
  if (changeMode.value) {
    editableSubTables.value.forEach(sub => { payload[sub.tableName] = full[sub.tableName] || []; });
    metaData.value.relations.forEach(rel => { payload[rel.rightTable] = full[rel.rightTable] || []; });
  }
  emit('submit-approval', { mainTable: main.tableName, recordId: props.recordId, payload, isChange: changeMode.value });
};

const handleSubmit = async () => {
  if (!hasAnyWritableField.value) {
    alert('当前角色在本模块没有任何可写字段，无法提交保存。');
    return;
  }
  const requiredError = validateRequired();
  if (requiredError) {
    alert(requiredError);
    return;
  }
  submitting.value = true;
  try {
    // Cascade Save (仅提交权限允许且非脱敏的字段)
    const res = await dataEngineApi.save(props.moduleId, buildSavePayload(), effectiveRole.value);
    if (res !== undefined && res !== null) {
      alert('保存成功');
      emit('save-success', res);
    }
  } catch (err) {
    // Show validation error returned by backend
    alert(err.response?.data?.message || '保存失败，请检查填写内容。');
  } finally {
    submitting.value = false;
  }
};

// 审批中编辑保存：当前审批节点人员修改在途表单 → 更新提案 (工作版本行 + 实例 payload)，
// 不推进节点、不离开表单，编辑后的值待下一节点审批人确认 (随后在审批面板「通过」流转)。
const saveApprovalEdit = async () => {
  if (!hasAnyWritableField.value) {
    alert('当前身份在本模块没有任何可写字段，无法编辑。');
    return;
  }
  const requiredError = validateRequired();
  if (requiredError) { alert(requiredError); return; }
  if (!approvalBusinessNo.value) { alert('未找到在途审批流程，无法保存编辑。'); return; }
  submitting.value = true;
  try {
    // 完整单据提案：主表业务字段 + 子表明细 + 多对多关联 (与变更副本一致，避免丢字段)
    const full = buildSavePayload();
    const main = metaData.value.mainTable;
    const mainFields = { ...(full[main.tableName] || {}) };
    delete mainFields.id;
    const payload = { ...mainFields };
    editableSubTables.value.forEach(sub => { payload[sub.tableName] = full[sub.tableName] || []; });
    metaData.value.relations.forEach(rel => { payload[rel.rightTable] = full[rel.rightTable] || []; });
    const operator = appState.simulationMode === 'user' ? appState.currentWorkflowUser : appState.currentWorkflowRole;
    await workflowApi.updateProposal(approvalBusinessNo.value, payload, operator);
    alert('修改已保存，将待下一节点审批人确认。');
    await loadRecordDetails();   // 重载工作版本行 (含编辑后的值)
    appState.refreshTrigger++;   // 刷新审批面板 (变更对比) 与审批上下文
  } catch (err) {
    alert(err.response?.data?.message || '保存失败，请检查填写内容。');
  } finally {
    submitting.value = false;
  }
};

// ---------- 分页签布局 (参考外部对象登记单 UI) ----------
// 基本信息 (主表 + 关联参考) / 各可编辑子表 (带计数) / 各多对多关联 (带计数)。
const activeTab = ref('main');
const formTabs = computed(() => {
  const tabs = [{ key: 'main', label: '基本信息', count: null }];
  editableSubTables.value.forEach(s => tabs.push({
    key: `sub:${s.tableName}`, label: s.tableNameLabel || s.tableName,
    count: (formData.value[s.tableName] || []).length,
  }));
  (metaData.value.relations || []).forEach(r => tabs.push({
    key: `rel:${r.rightTable}`, label: r.rightTableLabel || r.name,
    count: (formData.value[r.rightTable] || []).length,
  }));
  return tabs;
});
// 摘要卡：主表前若干业务字段 (只读概览) + 关联标签徽章。
const summaryFields = computed(() => mainTableFields.value.slice(0, 4));
const summaryRelations = computed(() =>
  (metaData.value.relations || []).map(r => ({
    label: r.rightTableLabel || r.name,
    items: (formData.value[r.rightTable] || []).map(x => x[r.displayField || 'name'] || x.name || x.id),
  })).filter(r => r.items.length)
);
const summaryValue = (field) => {
  const v = formData.value[metaData.value.mainTable?.tableName]?.[field.columnName];
  return (v === null || v === undefined || v === '') ? '—' : v;
};

// ---------- 嵌入模式：暴露给外层底部动作栏的数据保存动作 ----------
// 外层 DocumentView 统一渲染 [数据保存动作] + [通过/驳回] + [日志]。
const bottomActions = computed(() => {
  if (props.readonly) return [];
  if (isFrozen.value && !changeMode.value) {
    return [{ key: 'change', label: '变更', icon: 'Copy', variant: 'primary', disabled: !hasAnyWritableField.value, onClick: startChange }];
  }
  if (changeMode.value) {
    return [
      { key: 'cancelChange', label: '取消变更', variant: 'ghost', onClick: cancelChange },
      { key: 'saveChange', label: submitting.value ? '提交中…' : '保存变更（生成新版本）', icon: 'Send', variant: 'primary', disabled: submitting.value || !hasAnyWritableField.value, onClick: submitApproval },
    ];
  }
  if (approvalEditMode.value) {
    return [{ key: 'saveApprovalEdit', label: submitting.value ? '保存中…' : '保存修改（待下一节点确认）', icon: 'Save', variant: 'primary', disabled: submitting.value || !hasAnyWritableField.value, onClick: saveApprovalEdit }];
  }
  const acts = [];
  if (isEditMode.value) {
    acts.push({ key: 'submitApproval', label: '提交变更审批', icon: 'Send', variant: 'outline', disabled: submitting.value || !hasAnyWritableField.value || !canSubmitApproval.value, onClick: submitApproval });
  }
  acts.push({ key: 'save', label: isEditMode.value ? '验证并保存' : '确认创建', icon: 'Save', variant: 'primary', disabled: submitting.value || !hasAnyWritableField.value || !canDirectSave.value, onClick: handleSubmit });
  return acts;
});
const statusHint = computed(() => {
  if (props.readonly) return '';
  if (isFrozen.value && !changeMode.value) return '单据已归档冻结，数据只读';
  if (approvalEditMode.value) return `${currentNodeName.value || docStatusLabel.value}：您可编辑，保存后待下一节点确认`;
  if (inFlight.value && !approvalEditable.value) return `${docStatusLabel.value}，暂不可编辑或重复发起`;
  if (!hasAnyWritableField.value) return '当前角色为只读身份，无可写字段';
  return '';
});

defineExpose({
  bottomActions, statusHint, submitting, docStatusLabel,
  reload: loadMetadataAndPermissions,
});

watch(() => props.moduleId, () => {
  loadMetadataAndPermissions();
});

watch(() => props.recordId, () => {
  loadMetadataAndPermissions();
});

// 有效角色变化 (数据中心角色切换 / 进入或退出审批中编辑) → 重新加载字段权限
watch(effectiveRole, () => {
  loadMetadataAndPermissions();
});

onMounted(() => {
  loadMetadataAndPermissions();
});
</script>
