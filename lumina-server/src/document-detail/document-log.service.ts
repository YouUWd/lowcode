import { Injectable, NotFoundException } from '@nestjs/common';
import { DataChangeLogService } from '../audit/data-change-log.service';
import { EngineService } from '../engine/engine.service';
import { ModulesService } from '../modules/modules.service';
import { WorkflowService } from '../workflow/workflow.service';

/** Read-only composition of existing permission-filtered services. */
@Injectable()
export class DocumentLogService {
  constructor(
    private readonly audit: DataChangeLogService,
    private readonly engine: EngineService,
    private readonly modules: ModulesService,
    private readonly workflow: WorkflowService,
  ) {}

  async read(moduleId: string, recordId: string, role: string, version?: number) {
    const meta = await this.modules.getModuleMeta(moduleId);
    if (!meta) throw new NotFoundException(`模块不存在: ${moduleId}`);
    // Options are display aids only; an inaccessible or failed lookup is represented
    // explicitly and does not prevent the audit ledger from being read.
    const relationTables = [...new Set<string>((meta.relations || []).map((r: any) => r.rightTable).filter(Boolean))];
    const referenceTables = [...new Set<string>((meta.joinTables || [])
      .filter((j: any) => j.sourceField && j.targetField && j.displayField && j.tableName)
      .map((j: any) => j.tableName))];
    const optional = async (load: () => Promise<any>) => {
      try { return { ok: true, value: await load() }; }
      catch { return { ok: false, value: null }; }
    };
    const [log, baseline, unresolved, recordLog, relations, references] = await Promise.all([
      this.audit.getChangeLog(moduleId, recordId, role, version),
      this.audit.getVersionBaseline(moduleId, recordId, role, version),
      optional(() => this.audit.getUnresolvedCount(moduleId, recordId)),
      optional(() => this.workflow.getRecordApprovalLog(moduleId, recordId)),
      Promise.all(relationTables.map(async table => [table, await optional(() => this.engine.getRelationOptions(moduleId, table, role))] as const)),
      Promise.all(referenceTables.map(async table => [table, await optional(() => this.engine.getReferenceOptions(moduleId, table, role))] as const)),
    ]);
    return { log, baseline, unresolved: unresolved.ok ? unresolved.value : null, unresolvedError: !unresolved.ok, recordLog, relations: Object.fromEntries(relations), references: Object.fromEntries(references) };
  }
}
