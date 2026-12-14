<template>
  <!-- 内联提示条：替代 alert 弹窗。常驻在动作栏上方，不遮挡内容、不需要点确定。 -->
  <div
    v-if="noticeState.text"
    class="flex items-start gap-2 px-3 py-1.5 rounded-lg border text-xs shadow-sm"
    :class="toneClass"
    role="status"
  >
    <component :is="icon" class="w-3.5 h-3.5 mt-0.5 shrink-0" />
    <span class="flex-1 leading-relaxed break-words">{{ noticeState.text }}</span>
    <button
      type="button"
      @click="clearNotice()"
      class="shrink-0 opacity-50 hover:opacity-100 transition-opacity cursor-pointer"
      title="关闭提示"
    >
      <X class="w-3.5 h-3.5" />
    </button>
  </div>
</template>

<script setup>
import { computed } from 'vue';
import { CheckCircle2, AlertCircle, Info, AlertTriangle, X } from 'lucide-vue-next';
import { noticeState, clearNotice } from '../../store/notice';

const TONES = {
  success: 'bg-emerald-50 border-emerald-200 text-emerald-800',
  error: 'bg-rose-50 border-rose-200 text-rose-800',
  warn: 'bg-amber-50 border-amber-200 text-amber-800',
  info: 'bg-surface-container-low border-outline-variant/40 text-on-surface-variant',
};
const ICONS = { success: CheckCircle2, error: AlertCircle, warn: AlertTriangle, info: Info };

const toneClass = computed(() => TONES[noticeState.type] || TONES.info);
const icon = computed(() => ICONS[noticeState.type] || Info);
</script>
