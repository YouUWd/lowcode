<template>
  <!-- 原值 → 新值 高对比 chip：原值玫红、新值翠绿加粗；箭头表意，不加文字标签；null 显示 null、空字符串显示 ""（"" 不加删除线） -->
  <span class="inline-flex items-center gap-1.5 flex-wrap font-mono text-[11px]">
    <span class="px-1.5 py-0.5 rounded-md border break-all max-w-full" :class="beforeClass">{{ beforeText }}</span>
    <ArrowRight class="w-3.5 h-3.5 text-outline shrink-0" />
    <span class="px-1.5 py-0.5 rounded-md border break-all max-w-full" :class="afterClass">{{ afterText }}</span>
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
});

// 空值(null/undefined)与空白字符串("")区分显示
const fmt = (v) => {
  if (v === null || v === undefined) return 'null';
  if (v === '') return '""';
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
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
const afterClass = computed(() => {
  // 删除：新值为「已删除」用玫红；其余：翠绿加粗 (新值)
  if (props.deleted) return 'bg-rose-100 text-rose-800 border-rose-300 font-bold';
  return 'bg-emerald-100 text-emerald-800 border-emerald-300 font-bold' + (props.masked ? ' italic' : '');
});
</script>
