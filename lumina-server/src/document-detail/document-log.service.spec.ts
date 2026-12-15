import { DocumentLogService } from './document-log.service';
import { DocumentLogController } from './document-log.controller';

describe('document log composition', () => {
  const meta = { relations: [{ rightTable: 'tags' }, { rightTable: 'tags' }], joinTables: [{ tableName: 'customers', sourceField: 'customer_id', targetField: 'id', displayField: 'name' }] };
  let audit: any, engine: any, modules: any, workflow: any, service: DocumentLogService;
  beforeEach(() => {
    audit = { getChangeLog: jest.fn().mockResolvedValue(['filtered']), getVersionBaseline: jest.fn().mockResolvedValue({ complete: false, entries: [] }), getUnresolvedCount: jest.fn().mockResolvedValue({ count: 2 }) };
    engine = { getRelationOptions: jest.fn().mockResolvedValue([{ name: '***' }]), getReferenceOptions: jest.fn().mockRejectedValue(new Error('unavailable')) };
    modules = { getModuleMeta: jest.fn().mockResolvedValue(meta) };
    workflow = { getRecordApprovalLog: jest.fn().mockRejectedValue(new Error('unavailable')) };
    service = new DocumentLogService(audit, engine, modules, workflow);
  });
  it('forwards role and version, keeps incomplete baselines, and contains optional failures', async () => {
    const result = await service.read('Order', '1', 'viewer', 3);
    expect(audit.getChangeLog).toHaveBeenCalledWith('Order', '1', 'viewer', 3);
    expect(audit.getVersionBaseline).toHaveBeenCalledWith('Order', '1', 'viewer', 3);
    expect(engine.getRelationOptions).toHaveBeenCalledTimes(1);
    expect(engine.getRelationOptions).toHaveBeenCalledWith('Order', 'tags', 'viewer');
    expect(engine.getReferenceOptions).toHaveBeenCalledWith('Order', 'customers', 'viewer');
    expect(result.baseline.complete).toBe(false);
    expect(result.recordLog.ok).toBe(false);
    expect(result.references.customers.ok).toBe(false);
    expect(result.relations.tags.value).toEqual([{ name: '***' }]);
  });
  it('does not block the ledger when unresolved-count fails', async () => {
    audit.getUnresolvedCount.mockRejectedValue(new Error('unavailable'));
    const result = await service.read('Order', '1', 'viewer', 1);
    expect(result.unresolved).toBeNull();
    expect(result.unresolvedError).toBe(true);
    expect(result.log).toEqual(['filtered']);
  });
  it('does not convert a failed audit read into an empty ledger', async () => {
    audit.getChangeLog.mockRejectedValue(new Error('audit failure'));
    await expect(service.read('Order', '1', 'admin')).rejects.toThrow('audit failure');
  });
  it('rejects invalid versions at the boundary', () => {
    const controller = new DocumentLogController(service);
    for (const version of ['0', '-1', '1.2', '1x', '9007199254740992']) expect(() => controller.read('Order', '1', 'viewer', version)).toThrow();
  });
});
