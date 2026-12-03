<template>
  <!-- 原值 → 新值 高对比 chip：原值玫红、新值翠绿加粗；箭头表意，不加文字标签；null 显示 null、空字符串显示 ""（"" 不加删除线） -->
  <span class="inline-flex items-center gap-1.5 flex-wrap font-mono text-[11px]">
    <!-- 单值模式 (关联链接新增/移除)：只展示关联目标本身，不显示无意义的 null / 已删除 -->
    <span v-if="single" class="px-1.5 py-0.5 rounded-md border break-all max-w-full" :class="singleClass">{{ singleText }}</span>
    <template v-else>
      <span class="px-1.5 py-0.5 rounded-md border break-all max-w-full" :class="beforeClass">{{ beforeText }}</span>
      <ArrowRight class="w-3.5 h-3.5 text-outline shrink-0" />
      <span class="px-1.5 py-0.5 rounded-md border break-all max-w-full" :class="afterClass">{{ afterText }}</span>
    </template>
  </span>
</template>

<script setup>
import { computed } from 'vue';
import { ArrowRight } from 'lucide-vue-next';

const props = defineProps({
  before: { default: null },
  after: { default: null },
  changeType: { type: String, default: 'update' }, // add / delete / update
  masked: { type: Boolean, default: false },
  deleted: { type: Boolean, default: false },
  single: { type: Boolean, default: false }, // 关联链接：只显示一个目标值 chip (新增翠绿 / 移除玫红删除线)
  nameOf: { type: Function, default: null },  // 列名 → 字段标识：对象快照 (被删行原值) 按标识展示，不再裸露物理列名
});

// 空值(null/undefined)与空白字符串("")区分显示
const fmt = (v) => {
  if (v === null || v === undefined) return 'null';
  if (v === '') return '""';
  if (typeof v === 'object') {
    // 被删行原值快照：有字段标识解析器时按「标识: 值」展示 (商品名称: 鞋子 · 单价: 300)，否则回退 JSON
    if (!Array.isArray(v) && props.nameOf) {
      return Object.entries(v).map(([k, val]) => `${props.nameOf(k)}: ${fmt(val)}`).join(' · ');
    }
    return JSON.stringify(v);
  }
  return String(v);
};
const beforeText = computed(() => fmt(props.before));
const afterText = computed(() => (props.deleted ? '已删除' : fmt(props.after)));
const isEmptyBefore = computed(() => props.before === '');

const beforeClass = computed(() => {
  // 新增：原值本不存在(null) → 中性弱化斜体；其余：玫红 (被替换/被删除的旧值)
  if (props.changeType === 'add') return 'bg-surface-container-high text-outline border-outline-variant/30 italic';
  // 空字符串 "" 不加删除线 (r20)；普通值用 line-through
  const strike = isEmptyBefore.value ? '' : ' line-through decoration-rose-400';
  return 'bg-rose-100 text-rose-800 border-rose-300' + strike + (props.masked ? ' italic' : '');
});
// 单值模式：移除展示被移除的目标 (before)，新增展示新目标 (after)
const singleText = computed(() => fmt(props.deleted ? props.before : props.after));
const singleClass = computed(() => {
  if (props.deleted) return 'bg-rose-100 text-rose-800 border-rose-300 font-bold line-through decoration-rose-400' + (props.masked ? ' italic' : '');
  // 历史初始值：中性灰蓝，表示「纳入审计前的既有值」，不是本次新增
  if (props.changeType === 'baseline') return 'bg-slate-100 text-slate-700 border-slate-300 font-semibold' + (props.masked ? ' italic' : '');
  return 'bg-emerald-100 text-emerald-800 border-emerald-300 font-bold' + (props.masked ? ' italic' : '');
});

const afterClass = computed(() => {
  // 删除：新值为「已删除」用玫红；其余：翠绿加粗 (新值)
  if (props.deleted) return 'bg-rose-100 text-rose-800 border-rose-300 font-bold';
  return 'bg-emerald-100 text-emerald-800 border-emerald-300 font-bold' + (props.masked ? ' italic' : '');
});
</script>
