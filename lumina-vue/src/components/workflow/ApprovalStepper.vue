<template>
  <!-- 顶部审批节点状态 stepper：参考外部对象登记单 UI，横向节点 + 当前节点高亮 -->
  <div v-if="nodes.length" class="flex items-center justify-center py-4 px-2 overflow-x-auto">
    <template v-for="(node, idx) in nodes" :key="node.id">
      <!-- 节点 -->
      <div class="flex items-center gap-2 shrink-0">
        <span
          class="w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-bold border-2 transition-colors"
          :class="circleClass(node.status)"
        >
          <Check v-if="node.status === 'PASSED'" class="w-3.5 h-3.5" />
          <X v-else-if="node.status === 'INVALIDATED'" class="w-3.5 h-3.5" />
          <template v-else>{{ idx + 1 }}</template>
        </span>
        <span class="text-xs font-semibold whitespace-nowrap" :class="labelClass(node.status)">
          {{ node.name }}
        </span>
      </div>
      <!-- 连接线 -->
      <div v-if="idx < nodes.length - 1" class="h-px w-16 md:w-24 mx-3 shrink-0" :class="lineClass(node.status)"></div>
    </template>
  </div>
</template>

<script setup>
import { Check, X } from 'lucide-vue-next';

defineProps({
  // panorama.nodes：[{ id, name, status: ACTIVE/PASSED/INVALIDATED/PENDING }]
  nodes: { type: Array, default: () => [] },
});

const circleClass = (s) => ({
  PASSED: 'bg-emerald-500 border-emerald-500 text-white',
  ACTIVE: 'bg-amber-400 border-amber-400 text-white',
  INVALIDATED: 'bg-rose-100 border-rose-300 text-rose-500',
  PENDING: 'bg-surface-container-low border-outline-variant/50 text-outline',
}[s] || 'bg-surface-container-low border-outline-variant/50 text-outline');

const labelClass = (s) => ({
  PASSED: 'text-emerald-600',
  ACTIVE: 'text-on-surface font-bold',
  INVALIDATED: 'text-rose-400 line-through',
  PENDING: 'text-outline',
}[s] || 'text-outline');

const lineClass = (s) => (s === 'PASSED' ? 'bg-emerald-400' : 'bg-outline-variant/40');
</script>
