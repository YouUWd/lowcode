/** 展示用系统节点，不创建审批任务。旧轮次作废/驳回只属于历史，不是未来节点的当前状态。 */
export function buildApprovalPath({ version, panorama, configNodes = [], syncBlocked = false, noInstanceKnown = true, configError = false, loadError = false, loading = false }) {
  const knownStatus = version?.status !== null && version?.status !== undefined && version?.status !== '';
  const status = knownStatus ? Number(version.status) : null;
  const macro = panorama ? Number(panorama.macroStatus) : null;
  const returned = !!panorama?.returnedToSubmitter;
  const isDraft = status === 0 && !panorama && noInstanceKnown && !version?.businessNo && !loadError && !loading;
  const isLegacySnapshot = !!panorama && panorama.chainSnapshotKnown !== true;
  const historic = version && !version.isCurrent;
  const hideUnknownChain = isLegacySnapshot && (historic || macro !== 1);
  const nodeSource = panorama ? (hideUnknownChain ? [] : (panorama.nodes || [])) : (isDraft ? configNodes : []);
  const tasks = panorama?.tasks || [];
  const startStatus = !knownStatus ? 'UNKNOWN' : isDraft || returned ? 'ACTIVE' : panorama ? 'PASSED' : 'UNKNOWN';
  const finalStatus = macro === -99 || status === -99 ? 'CANCELLED'
    : macro === 99 && status === 99 && !syncBlocked ? 'PASSED'
    : !panorama && !isDraft ? 'UNKNOWN' : 'PENDING';
  const nodes = nodeSource.map((node, index) => {
    const nodeTasks = tasks.filter(t => Number(t.nodeId) === Number(node.id));
    const pending = nodeTasks.some(t => t.status === 'PENDING');
    const valid = nodeTasks.filter(t => t.status === 'PASS' || t.status === 'PENDING');
    const groupComplete = (group, mode) => group.length > 0 && (mode === 'AND'
      ? group.every(t => t.status === 'PASS') : group.some(t => t.status === 'PASS'));
    const passed = node.type === 'parallel_group'
      ? Array.isArray(node.branches) && node.branches.length > 0 && node.branches.every(b => groupComplete(valid.filter(t => t.branchId === b.branch_id), b.approveMode || 'OR'))
      : groupComplete(valid, node.approveMode || 'OR');
    const nodeStatus = !panorama ? 'PENDING' : pending && macro === 1 ? 'ACTIVE' : passed && !pending ? 'PASSED' : 'PENDING';
    return { ...node, status: nodeStatus, displayNumber: index + 1, kind: 'approval' };
  });
  let notice = '';
  if (loading) notice = '正在加载审批流程…';
  else if (loadError) notice = '审批流程加载失败，请重试。';
  else if (!version) notice = '无法确认当前版本，流程状态未知。';
  else if (!panorama && !isDraft) notice = '该版本没有可靠关联的流程记录，审批历史未知。';
  else if (hideUnknownChain) notice = '历史流程缺少审批链快照，节点历史未知。';
  else if (isLegacySnapshot) notice = '该流程缺少审批链快照，节点按当前配置显示，历史配置可能不同。';
  else if (isDraft && configError) notice = '审批链配置加载失败，请重试。';
  else if (isDraft && configNodes.length) notice = '尚未提交，显示当前审批链配置。';
  else if (isDraft) notice = '尚未提交，当前未配置审批节点。';
  return { nodes: [
    { id: '__start', name: '等待提交', status: startStatus, kind: 'start' }, ...nodes,
    { id: '__end', name: '完成', status: finalStatus, kind: 'end' },
  ], notice };
}
