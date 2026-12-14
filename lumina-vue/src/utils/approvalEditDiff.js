/** 返回实际变化的可写提案字段；明细及关联作为完整集合提交。 */
export function approvalEditDiff(before, after) {
  const result = {};
  for (const [key, value] of Object.entries(after || {})) {
    if (JSON.stringify(before?.[key]) !== JSON.stringify(value)) result[key] = value;
  }
  return result;
}
