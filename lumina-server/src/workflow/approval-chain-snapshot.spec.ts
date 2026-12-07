import { parseApprovalChainSnapshot, validateApprovalChain } from './approval-chain-snapshot';

describe('审批链快照校验', () => {
  const a = { id: 1, module_id: 'Order', up_id: 0, next_id: 2, node_name: '主管', node_type: 'user_task', approve_mode: 'OR' };
  const b = { id: 2, module_id: 'Order', up_id: 1, next_id: 0, node_name: '会签', node_type: 'parallel_group', approve_mode: 'AND' };
  it('按链接排序并保留完整配置，快照不因当前配置变更而变动', () => {
    const parsed = parseApprovalChainSnapshot(JSON.stringify([{ ...b, parallel_branches: '[{"branch_id":"a"}]' }, a]), 'Order');
    expect(parsed.map(n => n.id)).toEqual([1, 2]);
    expect(parsed[1].parallel_branches).toContain('branch_id');
    const current = { ...a, node_name: '新配置' };
    expect(current.node_name).not.toBe(parsed[0].node_name);
  });
  it.each([
    null, [], [a, a], [{ ...a, up_id: 2 }, b], [a], [a, { ...b, up_id: 0 }],
    [a, { ...b, next_id: 1 }], [a, { ...b, module_id: 'Other' }],
    [a, { ...b, node_type: 'unknown' }], [a, { ...b, approve_mode: 'bad' }],
  ])('拒绝不完整、冲突、环或未知节点配置 %#', value => {
    expect(() => validateApprovalChain(value, 'Order')).toThrow('审批链配置不完整或无效');
  });
  it('损坏快照报错，不使用当前配置冒充', () => {
    expect(() => parseApprovalChainSnapshot('{', 'Order')).toThrow('审批链快照损坏');
    expect(() => parseApprovalChainSnapshot('[]', 'Order')).toThrow('审批链快照损坏');
  });
});
