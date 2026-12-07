<template>
  <div v-if="nodes.length" class="overflow-x-auto" aria-label="审批流程">
    <div class="flex items-center justify-center min-w-max py-4 px-4">
      <template v-for="(node, idx) in nodes" :key="node.id">
        <div class="flex items-center gap-2 shrink-0" :aria-label="`${node.name}：${statusText(node.status)}`" :title="statusText(node.status)">
          <span class="w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-bold border-2 transition-colors" :class="circleClass(node.status)">
            <Check v-if="node.status === 'PASSED'" class="w-3.5 h-3.5" />
            <X v-else-if="node.status === 'CANCELLED'" class="w-3.5 h-3.5" />
            <template v-else-if="node.kind === 'approval'">{{ node.displayNumber }}</template>
            <template v-else>•</template>
          </span>
          <span class="text-xs font-semibold whitespace-nowrap" :class="labelClass(node.status)">{{ node.status === 'CANCELLED' ? '已取消' : node.name }}</span>
        </div>
        <div v-if="idx < nodes.length - 1" class="h-px w-16 md:w-24 mx-3 shrink-0" :class="lineClass(node.status)"></div>
      </template>
    </div>
  </div>
</template>
<script setup>
import { Check, X } from 'lucide-vue-next';
defineProps({ nodes: { type: Array, default: () => [] } });
const statusText = s => ({ PASSED:'已完成', ACTIVE:'当前', PENDING:'待处理', CANCELLED:'已取消', UNKNOWN:'未知' }[s] || '未知');
const circleClass = s => ({ PASSED:'bg-emerald-500 border-emerald-500 text-white', ACTIVE:'bg-amber-400 border-amber-400 text-white', CANCELLED:'bg-rose-100 border-rose-300 text-rose-500', PENDING:'bg-surface-container-low border-outline-variant/50 text-outline', UNKNOWN:'bg-surface-container-low border-dashed border-outline-variant/50 text-outline' }[s] || 'bg-surface-container-low border-outline-variant/50 text-outline');
const labelClass = s => ({ PASSED:'text-emerald-600', ACTIVE:'text-on-surface font-bold', CANCELLED:'text-rose-500', PENDING:'text-outline', UNKNOWN:'text-outline' }[s] || 'text-outline');
const lineClass = s => s === 'PASSED' ? 'bg-emerald-400' : 'bg-outline-variant/40';
</script>
