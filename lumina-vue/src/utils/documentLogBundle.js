// Transitional compatibility with a backend that has not yet deployed the read-only
// aggregate endpoint. Only a 404 triggers the old, equally permission-filtered reads.
export async function loadDocumentLogBundle({ audit, data, workflow }, moduleId, recordId, role, version) {
  try {
    return await audit.getDocumentLogs(moduleId, recordId, role, version);
  } catch (error) {
    if (error?.response?.status !== 404) throw error;
  }
  const meta = await data.getModuleMeta(moduleId);
  const rels = [...new Set((meta?.relations || []).map(r => r.rightTable).filter(Boolean))];
  const refs = [...new Set((meta?.joinTables || []).filter(j => j.sourceField && j.targetField && j.displayField && j.tableName).map(j => j.tableName))];
  const optional = async (fn) => {
    try { return { ok: true, value: await fn() }; }
    catch { return { ok: false, value: null }; }
  };
  const [log, baseline, unresolved, recordLog, relations, references] = await Promise.all([
    audit.getLog(moduleId, recordId, role, version),
    audit.getBaseline(moduleId, recordId, role, version),
    optional(() => audit.getUnresolvedCount(moduleId, recordId)),
    optional(() => workflow.getRecordLog(moduleId, recordId)),
    Promise.all(rels.map(async table => [table, await optional(() => data.getRelationOptions(moduleId, table, role))])),
    Promise.all(refs.map(async table => [table, await optional(() => data.getReferenceOptions(moduleId, table, role))])),
  ]);
  return { log, baseline, unresolved: unresolved.ok ? unresolved.value : null, unresolvedError: !unresolved.ok, recordLog, relations: Object.fromEntries(relations), references: Object.fromEntries(references) };
}
