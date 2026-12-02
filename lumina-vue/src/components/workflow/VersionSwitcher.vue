<template>
  <!-- 左上角版本切换器：下拉列出全部版本 (版本号 + 状态 + 当前标记 + 变更摘要 + 操作人/时间) -->
  <div v-if="versions.length" class="relative">
    <button
      type="button"
      @click="open = !open"
      class="flex items-center gap-1.5 pl-2.5 pr-2 py-1 rounded-lg border text-xs font-bold transition-colors cursor-pointer"
      :class="selected?.isCurrent
        ? 'bg-surface-container-lowest border-outline-variant/50 text-on-surface hover:border-primary'
        : 'bg-amber-50 border-amber-300 text-amber-700 hover:border-amber-400'"
      title="切换单据版本"
    >
      <Layers class="w-3.5 h-3.5" />
      <span class="font-mono">v{{ selected?.versionNo ?? '—' }}</span>
      <span class="px-1 py-0.5 rounded text-[9px] font-bold" :class="selected?.isCurrent ? 'bg-primary/10 text-primary' : 'bg-amber-100 text-amber-700'">
        {{ selected?.isCurrent ? '当前' : '历史' }}
      </span>
      <ChevronDown class="w-3.5 h-3.5 transition-transform" :class="{ 'rotate-180': open }" />
    </button>

    <!-- 透明背板：点击外部关闭 -->
    <div v-if="open" class="fixed inset-0 z-30" @click="open = false"></div>

    <!-- 版本列表面板 -->
    <div v-if="open" class="absolute left-0 top-full mt-1.5 z-40 w-80 max-h-[60vh] overflow-y-auto rounded-xl border border-outline-variant/40 bg-surface shadow-xl p-1.5">
      <div class="px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-outline">切换版本（共 {{ versions.length }} 个）</div>
      <button
        v-for="v in versions" :key="v.versionNo"
        type="button"
        @click="select(v.versionNo)"
        class="w-full text-left px-2.5 py-2 rounded-lg transition-colors cursor-pointer border"
        :class="Number(v.versionNo) === Number(modelValue)
          ? 'bg-primary/5 border-primary/30'
          : 'bg-transparent border-transparent hover:bg-surface-container-low'"
      >
        <div class="flex items-center gap-2">
          <span class="text-xs font-bold font-mono text-on-surface">v{{ v.versionNo }}</span>
          <span class="px-1.5 py-0.5 rounded border text-[9px] font-bold" :class="badgeClass(v.status)">{{ formatStatus(v.status) }}</span>
          <span v-if="v.isCurrent" class="px-1.5 py-0.5 rounded bg-primary/10 text-primary text-[9px] font-bold">当前</span>
          <Check v-if="Number(v.versionNo) === Number(modelValue)" class="w-3.5 h-3.5 text-primary ml-auto" />
        </div>
        <div v-if="v.changeSummary" class="mt-1 text-[11px] text-on-surface-variant line-clamp-2">{{ v.changeSummary }}</div>
        <div class="mt-0.5 text-[10px] text-outline flex items-center gap-1">
          <User class="w-3 h-3" />{{ v.operator || '—' }}
          <span class="font-mono ml-auto">{{ fmtDate(v.createdAt) }}</span>
        </div>
      </button>
    </div>
  </div>
</template>

<script setup>
import { ref, computed } from 'vue';
import { Layers, ChevronDown, Check, User } from 'lucide-vue-next';
import { useDocStatus } from '../../composables/useDocStatus';

const props = defineProps({
  versions: { type: Array, default: () => [] },
  modelValue: { type: [Number, String], default: null },
  moduleId: { type: String, required: true },
});
const emit = defineEmits(['update:modelValue']);

const { formatStatus, badgeClass } = useDocStatus(() => props.moduleId);
const open = ref(false);
const selected = computed(() => props.versions.find(v => Number(v.versionNo) === Number(props.modelValue)) || props.versions[0]);

const select = (versionNo) => {
  emit('update:modelValue', versionNo);
  open.value = false;
};
const fmtDate = (t) => {
  if (!t) return '';
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return String(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
</script>
