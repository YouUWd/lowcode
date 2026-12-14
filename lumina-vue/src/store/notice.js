import { reactive } from 'vue';

/**
 * 内联提示 (替代 alert / window.confirm 之类的阻塞弹窗)。
 * 单据底部动作栏与表单底部共用一条内联提示条：不遮挡页面、不需要点击确认。
 * 成功/信息 5 秒自动淡出；错误常驻直到下一次操作或手动关闭。
 */
export const noticeState = reactive({ text: '', type: 'info', seq: 0 });

let timer = null;

export const clearNotice = () => {
  if (timer) { clearTimeout(timer); timer = null; }
  noticeState.text = '';
  noticeState.type = 'info';
};

export const notify = (text, type = 'info') => {
  if (timer) { clearTimeout(timer); timer = null; }
  noticeState.text = String(text ?? '');
  noticeState.type = type;
  noticeState.seq++;
  if (type !== 'error') timer = setTimeout(clearNotice, 5000);
};

export const notifyError = (text) => notify(text, 'error');
export const notifySuccess = (text) => notify(text, 'success');
