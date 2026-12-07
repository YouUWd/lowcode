<template>
  <div class="relative" data-approval-event>
    <span class="absolute -left-[27px] top-0.5 w-3.5 h-3.5 rounded-full border-2 bg-surface" :class="actionDot(action)"></span>
    <div class="flex items-center justify-between gap-2 flex-wrap">
      <span class="text-xs font-bold text-on-surface flex items-center gap-1.5 flex-wrap">
        <span v-if="action" class="px-1.5 py-0.5 rounded text-[9px] font-bold border" :class="actionBadge(action)">{{ actionText(action) }}</span>
        {{ nodeName || '发起流程' }}
        <span v-if="isSystem" class="px-1.5 py-0.5 rounded bg-surface-container-high text-outline text-[9px] font-bold">系统</span>
      </span>
      <span v-if="(action && operatorInline) || time" class="ml-auto flex items-center justify-end gap-2 flex-wrap">
        <span v-if="action && operatorInline" class="text-[10px] font-normal text-on-surface-variant flex items-center gap-1">
          <User class="w-3 h-3" />{{ operatorLabel(operator) }}
        </span>
        <span v-if="time" class="text-[10px] text-outline font-mono">{{ fmtTime(time) }}</span>
      </span>
    </div>
    <slot v-if="contentBeforeDetails" />
    <div v-if="action && !operatorInline" class="text-[10px] text-on-surface-variant flex items-center gap-1" :class="contentBeforeDetails ? 'mt-2' : 'mt-0.5'">
      <User class="w-3 h-3" />{{ operatorLabel(operator) }}
    </div>
    <div v-if="comment" class="text-[11px] text-on-surface-variant bg-surface-container-low border border-outline-variant/20 rounded-lg px-2.5 py-1.5" :class="contentBeforeDetails ? 'mt-2' : 'mt-1'"><span v-if="commentLabel" class="font-semibold">{{ commentLabel }}：</span>{{ comment }}</div>
    <slot v-if="!contentBeforeDetails" />
  </div>
</template>

<script setup>
import { User } from 'lucide-vue-next';
import { getRoleLabel, getUserLabel } from '../../config/identity';

defineProps({
  action: { type: String, default: null },
  nodeName: { type: String, default: '' },
  operator: { type: String, default: null },
  time: { type: String, default: null },
  comment: { type: String, default: null },
  isSystem: { type: Boolean, default: false },
  contentBeforeDetails: { type: Boolean, default: false },
  operatorInline: { type: Boolean, default: false },
  commentLabel: { type: String, default: '' },
});
const operatorLabel = code => {
  if (!code) return '系统';
  const user = getUserLabel(code);
  return user !== code ? user : getRoleLabel(code);
};
const actionText = a => ({ submit: '提交', resubmit: '重新提交', pass: '通过', reject: '驳回', edit: '审批中编辑' }[a] || a);
const actionBadge = a => ({
  submit: 'bg-primary/10 text-primary border-primary/30', resubmit: 'bg-primary/10 text-primary border-primary/30',
  pass: 'bg-emerald-50 text-emerald-700 border-emerald-200', reject: 'bg-rose-50 text-rose-700 border-rose-200',
  edit: 'bg-amber-50 text-amber-700 border-amber-200',
}[a] || 'bg-surface-container-low text-outline border-outline-variant/30');
const actionDot = a => ({ submit: 'border-primary', resubmit: 'border-primary', pass: 'border-emerald-500', reject: 'border-rose-400', edit: 'border-amber-400' }[a] || 'border-outline-variant');
const fmtTime = t => {
  if (!t) return '';
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return String(t);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
</script>
