import { computed, toValue } from 'vue';
import { chainConfigState } from '../store/workflow';
import { formatDocStatus, docStatusBadgeClass, docStatusTone, chainNodeName } from '../utils/docStatus';

/**
 * 单据状态规范化显示（参考 Order 模块审批链设计）。
 *
 * 传入模块 id（ref / getter / 普通值），不主动加载当前配置；
 * 未提供单据级快照时，在途状态显示步骤号而不猜测节点名。
 * 列表 / 版本历史 / 表单统一复用，消除各处重复的 formatStatus。
 *
 * @param moduleIdSource ref | getter | string
 */
export function useDocStatus(moduleIdSource) {
  const chainNodes = computed(() => chainConfigState.byModule[toValue(moduleIdSource)] || []);

  return {
    chainNodes,
    /** 没有单据级快照时不借用现行配置，避免显示错误历史节点名。 */
    formatStatus: (status, instanceNodes = []) => formatDocStatus(status, instanceNodes),
    /** 状态 → 徽章配色（含暗色模式）。 */
    badgeClass: (status) => docStatusBadgeClass(status),
    /** 状态 → 语义色调。 */
    tone: (status) => docStatusTone(status),
    /** 在途状态 → 当前审批链节点名（非在途 null）。 */
    nodeName: (status, instanceNodes = []) => chainNodeName(status, instanceNodes),
  };
}
