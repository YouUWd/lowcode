// 已选择项来自 query，与候选全集无关；候选加载失败或截断时不得丢失已选项。
export function mergeSelectedOptions(selected, options, key = 'id') {
  const result = [];
  const seen = new Set();
  for (const item of [...(Array.isArray(selected) ? selected : []), ...(Array.isArray(options) ? options : [])]) {
    const id = item?.[key];
    if (id === null || id === undefined || id === '***') continue;
    const identity = String(id);
    if (!seen.has(identity)) { seen.add(identity); result.push(item); }
  }
  return result;
}

// 未返回或脱敏的关联键不能安全构造完整集合，调用方应省略该集合而非覆盖后端。
export function isCompleteRelationSelection(rows, loaded = true) {
  return loaded && Array.isArray(rows) && rows.every(item => item && item.id !== undefined && item.id !== null && item.id !== '***');
}
