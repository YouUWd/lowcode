/**
 * 统一动作按钮样式 (单据底部动作栏 / 表单底部 / 内联确认条共用)。
 * 与列表页、模块配置页等页面的按钮语言一致：小尺寸 (px-3 py-1.5 / text-xs / font-semibold)、
 * rounded-lg、轻阴影 shadow-sm、图标 w-3.5，避免底部出现 oversized 的大按钮。
 */
export const ACTION_BASE =
  'inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-all active:scale-95 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap';

export const ACTION_VARIANTS = {
  primary: 'bg-primary text-on-primary shadow-sm hover:bg-primary/95',
  accent: 'border border-primary/40 text-primary hover:bg-primary/5',
  outline: 'border border-outline-variant/60 text-on-surface-variant hover:bg-surface-container hover:text-on-surface',
  ghost: 'text-on-surface-variant hover:bg-surface-container',
  success: 'bg-emerald-500 text-white shadow-sm hover:bg-emerald-600',
  danger: 'border border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100',
};

/** 动作按钮 class：actionClass('primary') */
export const actionClass = (variant = 'primary') =>
  `${ACTION_BASE} ${ACTION_VARIANTS[variant] || ACTION_VARIANTS.primary}`;

/** 内联输入框 (事由/理由)：与表单控件同语言，小尺寸 */
export const INLINE_INPUT =
  'px-2.5 py-1 text-xs rounded-lg border border-outline-variant/50 bg-surface-container-low text-on-surface outline-none transition-all focus:border-primary focus:ring-1 focus:ring-primary/20 placeholder:text-outline';
