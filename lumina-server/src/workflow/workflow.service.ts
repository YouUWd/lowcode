import { Injectable, Inject, NotFoundException, BadRequestException, ForbiddenException, InternalServerErrorException } from '@nestjs/common';
import { Knex } from 'knex';
import { randomUUID } from 'crypto';
import { parseApprovalChainSnapshot, validateApprovalChain } from './approval-chain-snapshot';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { IdentityService } from '../identity/identity.service';
import { EngineService } from '../engine/engine.service';
import { DocumentVersionService } from '../version/document-version.service';

export class WorkflowStartPayload {
  moduleId: string;
  targetEntity?: string;
  targetRecordId?: string;
  actionType: 'INSERT' | 'UPDATE' | 'DELETE' | 'CUSTOM';
  reason?: string;
  payload?: Record<string, any>;
  submitterId: string;
}

export class WorkflowTaskPayload {
  taskId: number;
  action: 'PASS' | 'REJECT';
  comment?: string;
  targetNodeId?: number; // 0 = 等待提交（创建人）；省略 = 上一步
  userId: string;        // 路由/鉴权身份 (工作流模拟器)
  operator?: string;     // 审计/展示操作人 (数据中心当前人员)；缺省回退 userId
}

export class WorkflowProposalPayload {
  payload: Record<string, any>;
  userId: string;        // 路由/鉴权身份 (工作流模拟器)
  operator?: string;     // 审计/展示操作人 (数据中心当前人员)；缺省回退 userId
  comment?: string;
}

export class WorkflowConfigPayload {
  nodes: any[];
}

const safeJsonParse = (str: any, defaultVal: any) => {
  try {
    return str ? JSON.parse(str) : defaultVal;
  } catch (e) {
    return defaultVal;
  }
};

@Injectable()
export class WorkflowService {
  constructor(
    @Inject('CONFIG_DB') private readonly configDb: Knex,
    private readonly eventEmitter: EventEmitter2,
    private readonly identityService: IdentityService,
    private readonly engineService: EngineService,
    private readonly versionService: DocumentVersionService,
  ) {}

  /** 运行中的规则以该轮快照为准。无快照的旧流程仅可保守使用现行配置。 */
  private async chainForInstance(db: Knex | Knex.Transaction, instance: any): Promise<any[]> {
    const snapshot = await db('workflow_chain_snapshot').where({ business_no: instance.business_no }).first();
    if (snapshot) {
      try { return this.validateExecutionChain(parseApprovalChainSnapshot(snapshot.nodes, instance.module_id)); }
      catch { throw new BadRequestException('审批链快照损坏，无法安全处理，请联系管理员'); }
    }
    return this.currentChain(db, instance.module_id);
  }

  private validateExecutionChain(chain: any[]): any[] {
    for (const n of chain) {
      if (n.approvers != null && safeJsonParse(n.approvers, null) === null) throw new Error('审批人配置损坏');
      if (n.node_type === 'user_task') this.validateApproverGroup(this.parseNodeApprovers(n), n.node_name);
      else {
        const branches = safeJsonParse(n.parallel_branches, null);
        if (!Array.isArray(branches) || branches.length === 0) throw new Error('并行分支配置损坏');
        const ids = new Set<string>();
        for (const b of branches) {
          if (!b || typeof b.branch_id !== 'string' || !b.branch_id.trim() || ids.has(b.branch_id)) throw new Error('并行分支配置损坏');
          ids.add(b.branch_id);
          this.validateApproverGroup(this.parseBranchApprovers(b), b.name || '分支');
        }
      }
    }
    return chain;
  }

  private async currentChain(db: Knex | Knex.Transaction, moduleId: string): Promise<any[]> {
    try {
      return this.validateExecutionChain(validateApprovalChain(await db('sys_approval_chain_config').where({ module_id: moduleId }).orderBy('id', 'asc'), moduleId));
    } catch { throw new BadRequestException('审批链配置不完整或无效，请联系管理员'); }
  }

  private readonly runningSyncJobs = new Map<string, Promise<void>>();

  private async assertNoPendingJob(businessNo: string, db: Knex | Knex.Transaction = this.configDb) {
    const pending = await db('workflow_sync_job').where({ business_no: businessNo, state: 'pending' }).first();
    if (pending) throw new BadRequestException(`流程 ${businessNo} 存在待恢复的业务同步，请先恢复后再操作`);
  }

  private async enqueueSync(trx: Knex.Transaction, id: string, businessNo: string, kind: 'start' | 'transition' | 'edit', payload?: any) {
    const now = new Date().toISOString();
    await trx('workflow_sync_job').insert({ id, business_no: businessNo, kind, state: 'pending', payload: payload === undefined ? null : JSON.stringify(payload), created_at: now, updated_at: now });
  }

  private async runSyncJob(id: string): Promise<void> {
    const running = this.runningSyncJobs.get(id);
    if (running) return running;
    const run = (async () => {
      const job = await this.configDb('workflow_sync_job').where({ id }).first();
      if (!job) throw new NotFoundException('同步任务不存在');
      if (job.state === 'done') return;
      if (!await this.configDb('sys_approval_instance').where('business_no', job.business_no).first()) throw new NotFoundException('同步任务的流程不存在');
      try {
        if (job.kind === 'start') await this.versionService.beginChange(job.business_no, 1, job.id);
        else if (job.kind === 'transition') await this.syncVersionLifecycle(job.business_no, job.id);
        else if (job.kind === 'edit') {
          const data = JSON.parse(job.payload);
          await this.versionService.applyInFlightEdit(job.business_no, data.payload, data.ctx, job.id);
          await this.configDb.transaction(async trx => {
            const currentJob = await trx('workflow_sync_job').where({ id, state: 'pending' }).first();
            if (!currentJob) return;
            const instance = await trx('sys_approval_instance').where({ business_no: job.business_no }).first();
            if (!instance || instance.macro_status !== 1) throw new Error('流程状态已变化，不能自动完成编辑同步');
            const merged = { ...safeJsonParse(instance.payload, {}), ...data.payload };
            await trx('sys_approval_instance').where({ business_no: job.business_no }).update({ payload: JSON.stringify(merged), updated_at: trx.fn.now() });
            await trx('sys_approval_log').insert({ business_no: job.business_no, action_type: 'edit', operator: data.ctx.operatorCode, node_name: data.nodeName, comment: data.comment });
            await trx('workflow_sync_job').where({ id, state: 'pending' }).update({ state: 'done', last_error: null, payload: null, updated_at: new Date().toISOString() });
          });
          return;
        } else throw new Error('未知同步任务类型');
        await this.configDb('workflow_sync_job').where({ id, state: 'pending' }).update({ state: 'done', last_error: null, updated_at: new Date().toISOString() });
      } catch (e) {
        await this.configDb('workflow_sync_job').where({ id, state: 'pending' }).increment('attempts', 1)
          .update({ last_error: '同步失败，请查看服务日志', updated_at: new Date().toISOString() });
        throw e;
      }
    })();
    this.runningSyncJobs.set(id, run);
    try { await run; } finally { this.runningSyncJobs.delete(id); }
  }

  async getSyncState(businessNo: string) {
    const instance = await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first();
    if (!instance) throw new NotFoundException('流程不存在');
    const pending = await this.configDb('workflow_sync_job').where({ business_no: businessNo, state: 'pending' }).orderBy('created_at', 'asc').select('id', 'kind', 'attempts', 'created_at');
    return { pending };
  }

  async getRecordSyncState(moduleId: string, recordId: string, userId?: string) {
    const rows = await this.configDb('workflow_sync_job as j').join('sys_approval_instance as i', 'j.business_no', 'i.business_no')
      .where({ 'i.module_id': moduleId, 'i.target_record_id': String(recordId), 'j.state': 'pending' })
      .select('j.business_no as businessNo', 'j.kind', 'j.attempts', 'j.created_at as createdAt').orderBy('j.created_at', 'asc');
    if (userId === undefined) return { pending: rows };
    const info = await this.engineService.getDocumentCreatorInfo(moduleId, recordId);
    const registered = !!userId && !!await this.engineService.explicitCreatorId(userId);
    const willClaim = registered && info.claimable;
    return { pending: rows, submission: { allowed: registered && (info.creator === userId || info.claimable), willClaim,
      reason: !registered ? '请选择已登记的人员后提交。' : willClaim ? '首次成功提交将当前人员设为虚拟创建人，此后只有该人员可以提交。' : !info.creator ? '单据不存在、没有生效版本或创建人身份不可用，不能提交。' : info.creator !== userId ? '仅单据创建人可以提交。' : '' } };
  }

  async retrySync(businessNo: string, role?: string) {
    // 此项目目前只有模拟角色而非真实认证；生产环境必须先接入可信身份。
    if (role !== 'admin') throw new ForbiddenException('仅管理员可重试同步');
    const state = await this.getSyncState(businessNo);
    for (const job of state.pending) await this.runSyncJob(job.id);
    return this.getSyncState(businessNo);
  }

  /**
   * 生成唯一业务单号
   */
  private generateBusinessNo(moduleId: string): string {
    const prefix = moduleId.replace('MOD-', '');
    const timestamp = Date.now();
    const random = Math.floor(Math.random() * 1000).toString().padStart(3, '0');
    return `REQ-${prefix}-${timestamp}-${random}`;
  }

  /**
   * 发起审批流程
   */
  async startProcess(data: WorkflowStartPayload) {
    console.log(`[Workflow] 发起流程: ${data.moduleId}`);
    // 先鉴权再做任何流程/业务写入。请求中的模拟身份并非可信认证，生产需替换为服务端认证身份。
    if (!data.submitterId || !await this.engineService.explicitCreatorId(data.submitterId)) {
      throw new ForbiddenException('提交人必须是已登记的单据创建人');
    }
    if (data.actionType === 'UPDATE' || data.actionType === 'DELETE' || (data.actionType === 'CUSTOM' && data.targetRecordId != null)) {
      if (data.targetRecordId == null || data.targetRecordId === '') throw new BadRequestException('提交时必须指定单据');
      const info = await this.engineService.getDocumentCreatorInfo(data.moduleId, data.targetRecordId);
      if (!info.creator && !info.claimable) throw new BadRequestException('单据不存在、没有生效版本或创建人身份不可用，不能提交');
      if (info.creator && info.creator !== data.submitterId) throw new ForbiddenException('仅单据创建人可以提交');
    }

    // 在创建流程之前校验显式提交的参考键，避免无效关联生成孤立流程。
    await this.engineService.validateModuleReferences(data.moduleId, data.payload || {});

    // 捕获修改前基线 (提交时业务快照)。须在配置事务开启前执行：
    // 引擎读配置库元数据/权限走独立连接，事务内调用会耗尽 SQLite 单连接池导致死锁。
    let baseline: any = null;
    if (data.targetEntity && data.targetRecordId) {
      try {
        const detail = await this.engineService.executeQueryPayload(
          data.moduleId, { id: data.targetRecordId } as any, 'admin',
        );
        baseline = detail?.[data.targetEntity] ?? null;
      } catch (e) {
        console.warn(`[Workflow] 基线快照捕获失败 (不影响发起): ${(e as Error).message}`);
      }
    }

    // 生命周期守卫：单据已有审批在途的变更 (0<status<99) 时禁止重复发起
    if (data.actionType === 'UPDATE' && baseline && Number(baseline.status) > 0 && Number(baseline.status) < 99) {
      throw new BadRequestException('该单据已有审批在途的变更，请先处理完毕再发起');
    }

    const trx = await this.configDb.transaction();
    try {
      // 在同一事务内读取并冻结完整审批规则。
      const chain = await this.currentChain(trx, data.moduleId);
      const startNode = chain[0];

      // 发起人须已在用户注册表登记 (人员 code 或角色 code)
      if (!(await this.identityService.isRegistered(data.submitterId, trx))) {
        throw new BadRequestException(`发起人 ${data.submitterId} 未在用户注册表中登记`);
      }

      if (data.targetRecordId != null && data.actionType !== 'INSERT') {
        const existing = await trx('sys_approval_instance').where({ module_id: data.moduleId, target_record_id: String(data.targetRecordId), macro_status: 1 }).first();
        if (existing) throw new BadRequestException('该单据已有审批在途或等待同步的流程');
        const pending = await trx('workflow_sync_job as j').join('sys_approval_instance as i', 'j.business_no', 'i.business_no')
          .where({ 'i.module_id': data.moduleId, 'i.target_record_id': String(data.targetRecordId), 'j.state': 'pending' }).first();
        if (pending) throw new BadRequestException('该单据存在待恢复的同步，请先处理');
      }
      const businessNo = this.generateBusinessNo(data.moduleId);

      // 2. 插入统一流程实例 (载荷)
      await trx('sys_approval_instance').insert({
        business_no: businessNo,
        module_id: data.moduleId,
        title: `${data.moduleId} 业务流转申请`,
        target_entity: data.targetEntity,
        // 文本列需显式转换：新驱动绑定数字时 SQLite 会将整数转成 "110.0"。
        target_record_id: data.targetRecordId == null ? null : String(data.targetRecordId),
        action_type: data.actionType,
        reason: data.reason,
        payload: data.payload ? JSON.stringify(data.payload) : null,
        baseline: baseline ? JSON.stringify(baseline) : null,
        macro_status: 1, // 1: 审批中
        submitter_id: data.submitterId,
      });

      // 与流程实例同事务快照配置，避免日后配置变更串改历史展示。
      await trx('workflow_chain_snapshot').insert({ business_no: businessNo, nodes: JSON.stringify(chain) });

      // 字段级变更明细由 beginChange 在业务库 data_change_log 落库 (配置事务提交后)

      // 3. 根据节点类型生成微观 Task
      await this.generateTasksForNode(trx, businessNo, startNode);

      // 4. 写系统日志
      const [startLogId] = await trx('sys_approval_log').insert({
        business_no: businessNo,
        action_type: 'submit',
        operator: data.submitterId,
        comment: '发起流程并提交单据',
        is_system: false,
      });

      await trx('workflow_chain_round').insert({ business_no: businessNo, start_log_id: startLogId, nodes: JSON.stringify(chain) });
      const jobId = `start:${businessNo}`;
      await this.enqueueSync(trx, jobId, businessNo, 'start');
      await trx.commit();
      console.log(`[Workflow] 流程发起成功: ${businessNo}`);
      // 业务侧 (配置事务提交后)：准备工作版本行并进入审批起始步骤 (status=1)
      try {
        await this.runSyncJob(jobId);
      } catch (e) {
        console.error(`[Workflow] 发起变更业务回写失败 (流程已创建): ${(e as Error).message}`);
        throw new InternalServerErrorException(`流程 ${businessNo} 已创建，但业务版本同步失败；请勿重复提交，联系管理员核对。`);
      }
      return { businessNo };
    } catch (error) {
      if (!trx.isCompleted()) await trx.rollback();
      throw error;
    }
  }

  /**
   * 处理节点任务 (同意或驳回)
   */
  async handleTask(businessNo: string, data: WorkflowTaskPayload) {
    if (!data || !['PASS', 'REJECT'].includes(data.action)) throw new BadRequestException('审批动作只能是通过或驳回');
    if (!data.userId) throw new BadRequestException('审批人不能为空');
    console.log(`[Workflow] 处理任务: ${businessNo}, TaskID: ${data.taskId}, Action: ${data.action}`);
    // 创建人属于业务库，配置事务前读取，避免嵌套锁；未知时不能猜为提交人。
    const originalInstance = data.action === 'REJECT' ? await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first() : null;
    const creator = originalInstance ? await this.engineService.getDocumentCreator(originalInstance.module_id, originalInstance.target_record_id) : null;

    const trx = await this.configDb.transaction();
    try {
      await this.assertNoPendingJob(businessNo, trx);
      const instance = await trx('sys_approval_instance').where({ business_no: businessNo }).first();
      if (!instance) throw new NotFoundException('流程不存在');
      if (Number(instance.macro_status) !== 1) throw new BadRequestException('流程已结束，不能继续处理审批任务');
      const task = await trx('sys_approval_task')
        .where({ id: data.taskId, business_no: businessNo, status: 'PENDING' })
        .first();

      if (!task) {
        throw new NotFoundException('找不到待处理的任务，或已被处理/作废');
      }

      // 身份鉴权：操作者必须是该任务的指派对象 (或管理员)
      if (!(await this.isTaskAuthorized(task, data.userId, trx))) {
        throw new ForbiddenException('当前身份无权处理该审批任务');
      }

      const nodeConfig = (await this.chainForInstance(trx, instance)).find(n => Number(n.id) === Number(task.node_id));

      if (Number(task.node_id) === 0) throw new BadRequestException('等待提交待办只能重新提交，不能作为审批任务处理');
      if (!nodeConfig) throw new BadRequestException('当前待办不在审批链中');
      if (nodeConfig.node_type === 'parallel_group' && !safeJsonParse(nodeConfig.parallel_branches, []).some((b: any) => b.branch_id === task.branch_id)) throw new BadRequestException('当前待办不在审批链分支中');
      if (nodeConfig.node_type === 'user_task' && task.branch_id != null) throw new BadRequestException('当前待办分支不匹配');

      // 1. 更新任务状态
      await trx('sys_approval_task')
        .where({ id: data.taskId })
        .update({ status: data.action });

      // 2. 写日志 (操作人取数据中心身份 operator，鉴权仍用 userId)
      const [actionLogId] = await trx('sys_approval_log').insert({
        business_no: businessNo,
        action_type: data.action.toLowerCase(),
        operator: data.operator ?? data.userId,
        node_name: nodeConfig.node_name,
        comment: data.comment || (data.action === 'PASS' ? '审批通过' : '审批驳回'),
      });

      // 3. 推进或打回逻辑
      if (data.action === 'REJECT') {
        await this.handleReject(trx, businessNo, nodeConfig, data.targetNodeId, actionLogId, creator);
      } else {
        await this.handlePass(trx, businessNo, nodeConfig, task);
      }

      const jobId = `transition:${businessNo}:${actionLogId}`;
      await this.enqueueSync(trx, jobId, businessNo, 'transition');
      await trx.commit();
      // 意图与流程事务同提交；业务效果以 jobId 幂等写入业务事务。
      try { await this.runSyncJob(jobId); }
      catch (e) {
        console.error(`[Workflow] 流程 ${businessNo} 已推进，但业务版本同步失败: ${(e as Error).message}`);
        throw new InternalServerErrorException(`流程 ${businessNo} 已推进，但业务版本同步失败；请勿重复操作，联系管理员核对。`);
      }
      return { success: true };
    } catch (error) {
      if (!trx.isCompleted()) await trx.rollback();
      throw error;
    }
  }

  /**
   * 审批中编辑：当前审批节点的相关人员 (有编辑权限) 修改在途表单。
   * 鉴权——操作者须为当前某个待办任务的指派对象 (或管理员)；随后将编辑应用到工作版本行 + 审计，
   * 并合并更新实例 payload (提案)。**不推进节点**，编辑后的值待下一节点确认。
   */
  async updateProposal(businessNo: string, data: WorkflowProposalPayload) {
    const { role, user } = await this.identityService.normalizeOperator(data.userId);
    const preInstance = await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first();
    const creator = preInstance ? await this.engineService.getDocumentCreator(preInstance.module_id, preInstance.target_record_id) : null;
    const jobId = `edit:${businessNo}:${randomUUID()}`;
    await this.configDb.transaction(async trx => {
      await this.assertNoPendingJob(businessNo, trx);
      const instance = await trx('sys_approval_instance').where({ business_no: businessNo }).first();
      if (!instance || instance.macro_status !== 1) throw new BadRequestException('该流程未在审批中，无法编辑');
      const pending = await trx('sys_approval_task').where({ business_no: businessNo, status: 'PENDING' });
      const authorizedTask = pending.find((t: any) => Number(t.node_id) === 0
        ? !!creator && t.assignee_type === 'user' && t.assignee === creator && user === creator && (!data.operator || data.operator === creator)
        : (!t.assignee || role === 'admin' || (t.assignee_type === 'user' ? t.assignee === user : t.assignee === role)));
      if (!authorizedTask) throw new ForbiddenException('仅当前审批节点的相关人员可编辑该单据');
      const node = Number(authorizedTask.node_id) === 0 ? null : (await this.chainForInstance(trx, instance)).find(n => Number(n.id) === Number(authorizedTask.node_id));
      if (Number(authorizedTask.node_id) !== 0 && !node) throw new BadRequestException('当前待办不在审批链中');
      const label = node?.node_name ? `${node.node_name}-编辑` : '审批编辑';
      await this.enqueueSync(trx, jobId, businessNo, 'edit', {
        payload: data.payload || {}, ctx: { operatorCode: data.operator ?? data.userId, label, refId: businessNo },
        nodeName: node?.node_name || null, comment: data.comment || '审批中编辑表单',
      });
    });
    try { await this.runSyncJob(jobId); }
    catch (error) {
      console.error(`[Workflow] 流程 ${businessNo} 编辑同步失败: ${(error as Error).message}`);
      throw new InternalServerErrorException(`流程 ${businessNo} 的编辑同步待恢复；请勿重复操作，联系管理员核对。`);
    }
    return { success: true };
  }

  /**
   * 配置事务提交后，按实例宏观状态同步单据生命周期 (orders.status)：
   * 99 → 完结归档(99)+变更记录 APPLIED；-99 → 取消归档(-99)+变更记录 REJECTED；1 → 推进到当前审批步骤序号。
   */
  private async syncVersionLifecycle(businessNo: string, jobId?: string) {
    const instance = await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first();
    if (!instance) throw new NotFoundException('同步任务的流程不存在');
    if (instance.macro_status === 99) {
      await this.versionService.finalizeChange(businessNo, jobId);
    } else if (instance.macro_status === -99) {
      await this.versionService.cancelChange(businessNo, jobId);
    } else if (instance.macro_status === 1) {
      const step = await this.getActiveStepIndex(businessNo);
      await this.versionService.advanceStatus(businessNo, step, jobId);
    } else throw new BadRequestException('流程状态无法同步');
  }

  /** 当前审批步骤序号 (1-based，取待办任务所在节点在审批链中的位置；固定值映射 status) */
  private async getActiveStepIndex(businessNo: string): Promise<number> {
    const instance = await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first();
    if (!instance) return 1;
    const pending = await this.configDb('sys_approval_task').where({ business_no: businessNo, status: 'PENDING' });
    const nodeId = pending[0]?.node_id;
    if (Number(nodeId) === 0 && nodeId != null) return 0;
    if (!nodeId || pending.some(t => Number(t.node_id) !== Number(nodeId))) throw new BadRequestException('待办状态不完整，无法同步状态');
    const ordered = await this.chainForInstance(this.configDb, instance);
    const idx = ordered.findIndex(n => Number(n.id) === Number(nodeId));
    if (idx < 0) throw new BadRequestException('待办不属于当前审批链，无法同步状态');
    return idx + 1;
  }

  /**
   * 处理通过逻辑：按审批模式 (或签 OR / 会签 AND) 判定审批组完成，
   * 并行组按分支汇聚 (Fork-Join)，全部完成后推进。
   */
  private async handlePass(trx: Knex.Transaction, businessNo: string, nodeConfig: any, currentTask: any) {
    if (nodeConfig.node_type === 'user_task') {
      const mode = nodeConfig.approve_mode || 'OR';
      if (mode === 'OR') {
        // 或签：任意一人通过即完成，作废组内其余待办
        await trx('sys_approval_task')
          .where({ business_no: businessNo, node_id: nodeConfig.id, status: 'PENDING' })
          .whereNot('id', currentTask.id)
          .update({ status: 'INVALIDATED' });
      } else {
        // 会签：须组内全部通过
        const groupTasks = await trx('sys_approval_task')
          .where({ business_no: businessNo, node_id: nodeConfig.id });
        const activeTasks = groupTasks.filter(t => t.status === 'PASS' || t.status === 'PENDING');
        if (!activeTasks.length || !activeTasks.every(t => t.status === 'PASS')) {
          console.log(`[Workflow] 会签节点 ${nodeConfig.node_name} 等待其余审批人...`);
          return;
        }
      }
    } else if (nodeConfig.node_type === 'parallel_group') {
      const branches = safeJsonParse(nodeConfig.parallel_branches, []);
      const branch = branches.find((b: any) => b.branch_id === currentTask.branch_id);
      const mode = branch?.approveMode || 'OR';
      if (mode === 'OR') {
        // 分支内或签：作废本分支其余待办
        await trx('sys_approval_task')
          .where({ business_no: businessNo, node_id: nodeConfig.id, branch_id: currentTask.branch_id, status: 'PENDING' })
          .whereNot('id', currentTask.id)
          .update({ status: 'INVALIDATED' });
      }
      // 汇聚：所有分支均按各自模式完成才推进
      const allTasks = await trx('sys_approval_task')
        .where({ business_no: businessNo, node_id: nodeConfig.id });
      const allComplete = branches.every((b: any) => {
        const bt = allTasks.filter(t => t.branch_id === b.branch_id && (t.status === 'PASS' || t.status === 'PENDING'));
        const m = b.approveMode || 'OR';
        return m === 'OR'
          ? bt.some(t => t.status === 'PASS')
          : (bt.length > 0 && bt.every(t => t.status === 'PASS'));
      });
      if (!allComplete) {
        console.log(`[Workflow] 并行组 ${nodeConfig.node_name} 等待其他分支汇聚...`);
        return;
      }
    }

    // 单节点通过，或并行组全部通过，寻找下一步
    if (nodeConfig.next_id === 0) {
      await this.finalizeProcess(trx, businessNo);
    } else {
      const instance = await trx('sys_approval_instance').where({ business_no: businessNo }).first();
      const nextNode = (await this.chainForInstance(trx, instance)).find(n => n.id === nodeConfig.next_id);
      if (!nextNode) throw new Error('流转异常：找不到下一个节点配置');
      await this.generateTasksForNode(trx, businessNo, nextNode);
    }
  }

  /**
   * 处理驳回逻辑
   */
  private async handleReject(trx: Knex.Transaction, businessNo: string, nodeConfig: any, targetNodeId: number | undefined, logId: number, creator: string | null) {
    const instance = await trx('sys_approval_instance').where({ business_no: businessNo }).first();
    const nodes = await this.chainForInstance(trx, instance);
    const currentIndex = nodes.findIndex(n => n.id === nodeConfig.id);
    if (currentIndex < 0) throw new BadRequestException('当前审批节点不在流程配置中');
    if (targetNodeId !== undefined && (typeof targetNodeId !== 'number' || !Number.isInteger(targetNodeId))) throw new BadRequestException('退回目标无效');
    const target = targetNodeId === undefined ? (currentIndex ? nodes[currentIndex - 1].id : 0) : targetNodeId;
    if (!Number.isInteger(target) || target < 0) throw new BadRequestException('退回目标无效');
    const targetIndex = target === 0 ? -1 : nodes.findIndex(n => n.id === target);
    if (target !== 0 && (targetIndex < 0 || targetIndex >= currentIndex)) throw new BadRequestException('只能退回已到达的前序步骤或等待提交');
    if (target !== 0 && !await trx('sys_approval_task').where({ business_no: businessNo, node_id: target }).first()) throw new BadRequestException('目标步骤尚未到达');
    const resetIds = nodes.slice(Math.max(0, targetIndex)).map(n => n.id);
    await trx('sys_approval_task').where({ business_no: businessNo }).whereIn('node_id', resetIds).whereIn('status', ['PASS', 'PENDING']).update({ status: 'INVALIDATED' });
    let targetName = '等待提交（创建人）';
    if (target === 0) {
      if (!creator || !await trx('sys_user').where({ code: creator }).first()) throw new BadRequestException('单据创建人未知，无法安全退回等待提交；请核实创建人');
      await trx('sys_approval_task').insert({ business_no: businessNo, node_id: 0, branch_id: null, assignee: creator, assignee_type: 'user', status: 'PENDING' });
    } else { targetName = nodes[targetIndex].node_name; await this.generateTasksForNode(trx, businessNo, nodes[targetIndex]); }
    const log = await trx('sys_approval_log').where({ id: logId }).first();
    await trx('sys_approval_log').where({ id: logId }).update({ comment: `${log.comment || '审批驳回'}（退回${targetName}）` });
  }

  /** 创建人已保存修改后，原流程和工作版本从首节点重新审批。 */
  async resubmit(businessNo: string, data: { taskId: number; userId: string; operator?: string; comment?: string }) {
    if (!data?.userId) throw new BadRequestException('创建人不能为空');
    const original = await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first();
    const creator = original ? await this.engineService.getDocumentCreator(original.module_id, original.target_record_id) : null;
    if (!creator) throw new BadRequestException('单据创建人未知，无法安全重新提交');
    const trx = await this.configDb.transaction();
    try {
      await this.assertNoPendingJob(businessNo, trx);
      const instance = await trx('sys_approval_instance').where({ business_no: businessNo }).first();
      if (!instance || Number(instance.macro_status) !== 1) throw new BadRequestException('流程未在进行中');
      const task = await trx('sys_approval_task').where({ id: data.taskId, business_no: businessNo, node_id: 0, status: 'PENDING' }).first();
      if (!task) throw new BadRequestException('找不到创建人待办或已重新提交');
      if (task.assignee_type !== 'user' || task.assignee !== creator || (data.operator && data.operator !== creator) || !await this.isTaskAuthorized(task, data.userId, trx)) throw new ForbiddenException('仅单据创建人可重新提交');
      const chain = await this.currentChain(trx, instance.module_id);
      const oldSnapshot = await trx('workflow_chain_snapshot').where({ business_no: businessNo }).first();
      if (oldSnapshot && !await trx('workflow_chain_round').where({ business_no: businessNo }).first()) {
        // 升级前已创建的快照仅能归入首次提交；没有快照的历史轮次不猜。
        const first = await trx('sys_approval_log').where({ business_no: businessNo, action_type: 'submit' }).orderBy('id', 'asc').first();
        if (!first) throw new BadRequestException('旧快照缺少提交日志，无法安全保留历史');
        await trx('workflow_chain_round').insert({ business_no: businessNo, start_log_id: first.id, nodes: oldSnapshot.nodes });
      }
      await trx('sys_approval_task').where({ id: task.id }).update({ status: 'PASS' });
      await trx('sys_approval_task').where({ business_no: businessNo }).whereNot('node_id', 0).whereIn('status', ['PASS', 'PENDING']).update({ status: 'INVALIDATED' });
      await trx('workflow_chain_snapshot').insert({ business_no: businessNo, nodes: JSON.stringify(chain) }).onConflict('business_no').merge({ nodes: JSON.stringify(chain) });
      await this.generateTasksForNode(trx, businessNo, chain[0]);
      const [logId] = await trx('sys_approval_log').insert({ business_no: businessNo, action_type: 'resubmit', operator: data.operator ?? data.userId, node_name: '创建人', comment: data.comment || '修改后重新提交' });
      await trx('workflow_chain_round').insert({ business_no: businessNo, start_log_id: logId, nodes: JSON.stringify(chain) });
      const jobId = `transition:${businessNo}:${logId}`;
      await this.enqueueSync(trx, jobId, businessNo, 'transition');
      await trx.commit();
      try { await this.runSyncJob(jobId); } catch (e) { throw new InternalServerErrorException(`流程 ${businessNo} 已重新提交，但业务同步失败；请勿重复操作，联系管理员核对。`); }
      return { success: true };
    } catch (error) { if (!trx.isCompleted()) await trx.rollback(); throw error; }
  }

  /**
   * 流程完结，发布事件交还给业务系统
   */
  private async finalizeProcess(trx: Knex.Transaction, businessNo: string) {
    await trx('sys_approval_instance')
      .where({ business_no: businessNo })
      .update({ macro_status: 99 }); // 已生效

    const instance = await trx('sys_approval_instance').where({ business_no: businessNo }).first();
    const payloadParsed = instance.payload ? JSON.parse(instance.payload) : {};

    console.log(`[Workflow] 流程 ${businessNo} 终审通过，向全系统广播事件 workflow.process.approved.${instance.module_id}`);

    this.eventEmitter.emit(`workflow.process.approved.${instance.module_id}`, {
      businessNo,
      moduleId: instance.module_id,
      targetEntity: instance.target_entity,
      targetRecordId: instance.target_record_id,
      actionType: instance.action_type,
      payload: payloadParsed,
    });
  }

  /**
   * 核心：为特定节点按审批人配置生成 Task (逐角色/逐人员)。
   * - user_task：一个审批组 (branch_id=null)，按 approver_type 展开为多条任务。
   * - parallel_group：每个分支一个审批组 (branch_id)，各自展开。
   */
  private async generateTasksForNode(trx: Knex.Transaction, businessNo: string, nodeConfig: any) {
    if (nodeConfig.node_type === 'user_task') {
      const approvers = this.parseNodeApprovers(nodeConfig);
      const tasks = this.buildApproverTasks(businessNo, nodeConfig.id, null, approvers);
      if (!tasks.length) throw new BadRequestException('审批节点没有有效审批人');
      await trx('sys_approval_task').insert(tasks);
    } else if (nodeConfig.node_type === 'parallel_group') {
      const branches = safeJsonParse(nodeConfig.parallel_branches, []);
      const tasks: any[] = [];
      for (const b of branches) {
        const approvers = this.parseBranchApprovers(b);
        tasks.push(...this.buildApproverTasks(businessNo, nodeConfig.id, b.branch_id, approvers));
      }
      if (!tasks.length) throw new BadRequestException('审批节点没有有效审批人');
      await trx('sys_approval_task').insert(tasks);
    }
  }

  /** 解析节点审批人配置 (兼容旧 role_target 单角色) */
  private parseNodeApprovers(nodeConfig: any) {
    const approvers = safeJsonParse(nodeConfig.approvers, null);
    return {
      approverType: nodeConfig.approver_type || 'role',
      roles: approvers?.roles || (nodeConfig.role_target ? [nodeConfig.role_target] : []),
      users: approvers?.users || [],
      approveMode: nodeConfig.approve_mode || 'OR',
    };
  }

  /** 解析并行分支审批人配置 */
  private parseBranchApprovers(branch: any) {
    return {
      approverType: branch.approverType || 'role',
      roles: branch.roles || (branch.role_target ? [branch.role_target] : []),
      users: branch.users || [],
      approveMode: branch.approveMode || 'OR',
    };
  }

  /** 按审批对象展开为任务行 (逐角色或逐人员) */
  private buildApproverTasks(businessNo: string, nodeId: number, branchId: string | null, approvers: any) {
    const isUser = approvers.approverType === 'user';
    const list = (isUser ? approvers.users : approvers.roles) || [];
    return list.map((code: string) => ({
      business_no: businessNo,
      node_id: nodeId,
      branch_id: branchId,
      assignee: code,
      assignee_type: isUser ? 'user' : 'role',
      status: 'PENDING',
    }));
  }

  /** 任务鉴权：操作者须匹配任务指派对象；管理员放行。人员↔角色映射由用户注册表 (sys_user) 加载。 */
  private async isTaskAuthorized(task: any, operatorId: string, trx: Knex.Transaction): Promise<boolean> {
    if (!task.assignee) return true; // 兼容无指派的历史任务
    const { role, user } = await this.identityService.normalizeOperator(operatorId, trx);
    if (Number(task.node_id) === 0) return task.assignee_type === 'user' && task.assignee === user;
    if (role === 'admin') return true; // 普通审批任务管理员放行
    return task.assignee_type === 'user' ? task.assignee === user : task.assignee === role;
  }

  /** 链表排序 (基于 up_id/next_id) */
  private orderChainNodes(allNodes: any[]): any[] {
    const ordered: any[] = [];
    let curr = allNodes.find(n => n.up_id == 0);
    while (curr) {
      ordered.push(curr);
      const next = allNodes.find(n => n.up_id == curr.id);
      if (next && !ordered.find(on => on.id == next.id)) {
        curr = next;
      } else {
        curr = null;
      }
    }
    return ordered;
  }

  /**
   * 读取模块审批链配置 (供设计器加载，返回前端节点结构)
   */
  async getModuleConfig(moduleId: string) {
    const allNodes = await this.configDb('sys_approval_chain_config')
      .where({ module_id: moduleId })
      .orderBy('id', 'asc');
    const ordered = this.orderChainNodes(allNodes);

    return {
      moduleId,
      nodes: ordered.map(n => {
        const approvers = safeJsonParse(n.approvers, null);
        const base: any = {
          id: n.id,
          name: n.node_name,
          type: n.node_type,
          approverType: n.approver_type || 'role',
          roles: approvers?.roles || (n.role_target ? [n.role_target] : []),
          users: approvers?.users || [],
          approveMode: n.approve_mode || 'OR',
        };
        if (n.node_type === 'parallel_group') {
          base.branches = safeJsonParse(n.parallel_branches, []);
        }
        return base;
      }),
    };
  }

  /**
   * 保存模块审批链配置 (整体替换 + 重新串链)。
   * 存在审批中实例时拒绝修改，避免运行中流程的节点引用被悬空。
   */
  async saveModuleConfig(moduleId: string, nodes: any[]) {
    if (!Array.isArray(nodes) || nodes.length === 0) {
      throw new BadRequestException('审批链至少需要一个节点');
    }
    if (nodes.length > 98) throw new BadRequestException('审批节点不能超过 98 个');
    this.validateConfigNodes(nodes);

    const trx = await this.configDb.transaction();
    try {
      // 无快照旧流程不能随配置重写，退回创建人的旧流程例外：重提会捕获新配置。
      const legacy = await trx('sys_approval_instance as i').leftJoin('workflow_chain_snapshot as s', 's.business_no', 'i.business_no')
        .where({ 'i.module_id': moduleId, 'i.macro_status': 1 }).whereNull('s.business_no').select('i.business_no');
      for (const row of legacy) {
        const tasks = await trx('sys_approval_task').where({ business_no: row.business_no, status: 'PENDING' });
        if (!tasks.length || tasks.some(t => Number(t.node_id) !== 0) || await trx('workflow_sync_job').where({ business_no: row.business_no, state: 'pending' }).first())
          throw new BadRequestException('存在缺少审批链快照的在途旧流程，请先处理完毕或退回创建人');
      }
      // 不允许把损坏的快照当作可靠快照放行配置修改。
      const snapInstances = await trx('sys_approval_instance as i').join('workflow_chain_snapshot as s', 's.business_no', 'i.business_no')
        .where({ 'i.module_id': moduleId, 'i.macro_status': 1 }).select('i.business_no', 'i.module_id', 's.nodes');
      for (const row of snapInstances) {
        try { this.validateExecutionChain(parseApprovalChainSnapshot(row.nodes, row.module_id)); }
        catch { throw new BadRequestException('存在审批链快照损坏的在途流程，请先核实'); }
      }
      // 审批人 code 须存在于注册表 (role / sys_user)，避免生成无人可处理的任务
      const roleCodes = new Set<string>();
      const userCodes = new Set<string>();
      const collect = (g: any) => {
        (g.roles || []).forEach((c: string) => roleCodes.add(c));
        (g.users || []).forEach((c: string) => userCodes.add(c));
      };
      nodes.forEach((n: any) => { collect(n); (n.branches || []).forEach(collect); });
      if (roleCodes.size > 0) {
        const found = await trx('role').whereIn('code', [...roleCodes]).select('code');
        const foundSet = new Set(found.map((r: any) => r.code));
        const missing = [...roleCodes].filter(c => !foundSet.has(c));
        if (missing.length > 0) throw new BadRequestException(`审批角色未在注册表登记: ${missing.join(', ')}`);
      }
      if (userCodes.size > 0) {
        const found = await trx('sys_user').whereIn('code', [...userCodes]).select('code');
        const foundSet = new Set(found.map((u: any) => u.code));
        const missing = [...userCodes].filter(c => !foundSet.has(c));
        if (missing.length > 0) throw new BadRequestException(`审批人员未在注册表登记: ${missing.join(', ')}`);
      }

      await trx('sys_approval_chain_config').where({ module_id: moduleId }).delete();

      let prevId = 0;
      const nodeIds: number[] = [];
      for (const n of nodes) {
        const approvers = { roles: n.roles || [], users: n.users || [] };
        const [id] = await trx('sys_approval_chain_config').insert({
          module_id: moduleId,
          up_id: prevId,
          next_id: 0,
          node_name: n.name,
          node_type: n.type,
          approver_type: n.approverType || 'role',
          approvers: JSON.stringify(approvers),
          approve_mode: n.approveMode || 'OR',
          role_target: (n.roles && n.roles[0]) || null,
          parallel_branches: n.type === 'parallel_group' ? JSON.stringify(n.branches || []) : null,
          re_approval_strategy: 'strict_reset',
        });
        if (prevId !== 0) {
          await trx('sys_approval_chain_config').where({ id: prevId }).update({ next_id: id });
        }
        prevId = id;
        nodeIds.push(id);
      }

      await trx.commit();
      console.log(`[Workflow] 模块 ${moduleId} 审批链配置已保存 (${nodeIds.length} 个节点)`);
      return { success: true, nodeIds };
    } catch (error) {
      await trx.rollback();
      throw error;
    }
  }

  /** 校验审批链节点配置 */
  private validateConfigNodes(nodes: any[]) {
    for (const n of nodes) {
      if (!n.name || !String(n.name).trim()) {
        throw new BadRequestException('节点名称不能为空');
      }
      if (!['user_task', 'parallel_group'].includes(n.type)) {
        throw new BadRequestException(`非法节点类型: ${n.type}`);
      }
      if (n.type === 'user_task') {
        this.validateApproverGroup(n, '节点');
      } else {
        if (!Array.isArray(n.branches) || n.branches.length === 0) {
          throw new BadRequestException(`并行节点「${n.name}」至少需要一个分支`);
        }
        const branchIds = new Set<string>();
        for (const b of n.branches) {
          if (typeof b.branch_id !== 'string' || !b.branch_id.trim() || branchIds.has(b.branch_id)) {
            throw new BadRequestException(`并行节点「${n.name}」分支 ID 缺失或重复`);
          }
          branchIds.add(String(b.branch_id));
          this.validateApproverGroup(b, '分支');
        }
      }
    }
  }

  /** 校验单个审批组 (节点或分支) 的指派与模式 */
  private validateApproverGroup(g: any, label: string) {
    const type = g.approverType || 'role';
    if (!['role', 'user'].includes(type)) {
      throw new BadRequestException(`${label}「${g.name || ''}」指派类型非法`);
    }
    if (type === 'role' && (!Array.isArray(g.roles) || g.roles.length === 0 || g.roles.some((x: any) => typeof x !== 'string' || !x.trim()))) {
      throw new BadRequestException(`${label}「${g.name || ''}」未指派角色`);
    }
    if (type === 'user' && (!Array.isArray(g.users) || g.users.length === 0 || g.users.some((x: any) => typeof x !== 'string' || !x.trim()))) {
      throw new BadRequestException(`${label}「${g.name || ''}」未指派人员`);
    }
    if (!['OR', 'AND'].includes(g.approveMode || 'OR')) {
      throw new BadRequestException(`${label}「${g.name || ''}」审批模式非法`);
    }
  }

  /**
   * 变更内容对比 (审批人查看修改前→修改后)。委托引擎按元数据标签 + 角色脱敏组装。
   */
  async getChangeSet(businessNo: string, roleCode: string) {
    return this.versionService.getChangeSet(businessNo, roleCode);
  }

  /**
   * 暴露给前端 DTO 组装的方法：获取单据的工作流全景视图
   */
  async getWorkflowPanorama(businessNo: string) {
    const instance = await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first();
    if (!instance) return null;

    const tasks = await this.configDb('sys_approval_task').where({ business_no: businessNo });
    const logs = await this.configDb('sys_approval_log').where({ business_no: businessNo }).orderBy('id', 'asc');

    const snapshot = await this.configDb('workflow_chain_snapshot').where({ business_no: businessNo }).first();
    const orderedNodes = snapshot ? await this.chainForInstance(this.configDb, instance) : this.orderChainNodes(await this.configDb('sys_approval_chain_config')
      .where({ module_id: instance.module_id }).orderBy('id', 'asc'));

    const activeTasks = Number(instance.macro_status) === 1 ? tasks.filter(t => t.status === 'PENDING') : [];
    const passedNodeIds = [...new Set(tasks.filter(t => t.status === 'PASS').map(t => t.node_id))];
    const invalidatedNodeIds = [...new Set(tasks.filter(t => t.status === 'INVALIDATED' || t.status === 'REJECT').map(t => t.node_id))];

    return {
      businessNo,
      chainSnapshotKnown: !!snapshot,
      title: instance.title,
      macroStatus: instance.macro_status,
      returnedToSubmitter: activeTasks.some(t => Number(t.node_id) === 0),
      targetEntity: instance.target_entity,
      targetRecordId: instance.target_record_id,
      payload: safeJsonParse(instance.payload, {}),
      reason: instance.reason,
      nodes: orderedNodes.map(n => {
        const approvers = safeJsonParse(n.approvers, null);
        return {
          id: n.id,
          name: n.node_name,
          type: n.node_type,
          rule: n.approval_rule,
          role: n.role_target,
          approverType: n.approver_type || 'role',
          roles: approvers?.roles || (n.role_target ? [n.role_target] : []),
          users: approvers?.users || [],
          approveMode: n.approve_mode || 'OR',
          branches: safeJsonParse(n.parallel_branches, []),
          status: activeTasks.some(at => at.node_id === n.id) ? 'ACTIVE' :
                  (passedNodeIds.includes(n.id) ? 'PASSED' :
                  (invalidatedNodeIds.includes(n.id) ? 'INVALIDATED' : 'PENDING'))
        };
      }),
      tasks: tasks.map(t => ({
        id: t.id,
        nodeId: t.node_id,
        branchId: t.branch_id,
        status: t.status,
        assignee: t.assignee,
        assigneeType: t.assignee_type,
      })),
      logs: logs.map(l => ({
        action: l.action_type,
        operator: l.operator,
        node: l.node_name,
        comment: l.comment,
        time: l.created_at,
        isSystem: !!l.is_system
      }))
    };
  }

  /**
   * 获取系统中所有的流程实例 (用于管理列表)
   */
  async findAllInstances(filters: { moduleId?: string; targetEntity?: string; targetRecordId?: string } = {}) {
    let query = this.configDb('sys_approval_instance');
    if (filters.moduleId) query = query.where('module_id', filters.moduleId);
    if (filters.targetEntity) query = query.where('target_entity', filters.targetEntity);
    if (filters.targetRecordId !== undefined && filters.targetRecordId !== null && filters.targetRecordId !== '') {
      query = query.where('target_record_id', String(filters.targetRecordId));
    }
    const instances = await query.orderBy('created_at', 'desc').orderByRaw('rowid DESC');
    const results: any[] = [];

    for (const inst of instances) {
      const activeTasks = await this.configDb('sys_approval_task')
        .where({ business_no: inst.business_no, status: 'PENDING' });

      let activeNodes: string[] = [];
      if (activeTasks.length > 0) {
        const nodeIds = [...new Set(activeTasks.map(t => t.node_id))];
        const nodes = nodeIds.some(id => Number(id) !== 0) ? await this.chainForInstance(this.configDb, inst) : [];
        activeNodes = nodes.filter(n => nodeIds.includes(n.id)).map(n => n.node_name);
        if (activeTasks.some(t => Number(t.node_id) === 0)) activeNodes.push('等待提交');
      }

      results.push({
        businessNo: inst.business_no,
        moduleId: inst.module_id,
        targetEntity: inst.target_entity,
        targetRecordId: inst.target_record_id,
        macroStatus: inst.macro_status,
        returnedToSubmitter: Number(inst.macro_status) === 1 && activeTasks.some(t => Number(t.node_id) === 0),
        activeNodes: activeNodes,
        title: inst.title,
        createdAt: inst.created_at
      });
    }
    return results;
  }

  /**
   * 单据级审批节点日志：跨该单据的所有流程实例 (含历史版本) 汇总 sys_approval_log，
   * 按时间升序返回发起/通过/驳回/编辑等节点动作 (供日志抽屉「审批节点」页签)。
   */
  async getRecordApprovalLog(moduleId: string, recordId: string) {
    const instances = await this.configDb('sys_approval_instance')
      .where({ module_id: moduleId, target_record_id: String(recordId) })
      .orderBy('created_at', 'asc');
    if (!instances.length) return [];
    const bizNos = instances.map((i: any) => i.business_no);
    const instMap = new Map(instances.map((i: any) => [i.business_no, i]));
    const logs = await this.configDb('sys_approval_log')
      .whereIn('business_no', bizNos).orderBy('id', 'asc');
    const rounds = await this.configDb('workflow_chain_round').whereIn('business_no', bizNos);
    const roundMap = new Map(rounds.map((r: any) => [`${r.business_no}:${r.start_log_id}`, r]));
    const nodesByLog = new Map<number, { name: string }[] | null>();
    for (const inst of instances) {
      const history = logs.filter((l: any) => l.business_no === inst.business_no);
      const starts = history.filter((l: any) => l.action_type === 'submit' || l.action_type === 'resubmit');
      // 升级前只有一份当前快照时，重提前的轮次无法证明其归属；不要猜成首次提交的快照。
      const firstIsAmbiguous = starts.length > 1 && !roundMap.has(`${inst.business_no}:${starts[1].id}`);
      let active: { name: string }[] | null = null;
      for (const log of history) {
        if (log.action_type === 'submit' || log.action_type === 'resubmit') {
          active = null;
          const round = roundMap.get(`${inst.business_no}:${log.id}`) as any;
          if (round && !(log === starts[0] && firstIsAmbiguous)) {
            try { active = parseApprovalChainSnapshot(round.nodes, moduleId).map((n: any) => ({ name: n.node_name })); }
            catch { /* 缺失或损坏时不借用当前配置 */ }
          }
        }
        nodesByLog.set(Number(log.id), active);
      }
    }
    return logs.map((l: any) => ({
      id: l.id,
      businessNo: l.business_no,
      nodeName: l.node_name,
      action: l.action_type,
      operator: l.operator,
      comment: l.comment,
      time: l.created_at,
      isSystem: !!l.is_system,
      roundNodes: nodesByLog.get(Number(l.id)) ?? null,
      macroStatus: (instMap.get(l.business_no) as any)?.macro_status ?? null,
    }));
  }

  /**
   * 获取单据当前活跃的任务
   */
  async getActiveTasks(businessNo: string) {
    const instance = await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first();
    if (!instance || Number(instance.macro_status) !== 1) return [];
    const tasks = await this.configDb('sys_approval_task')
      .where({ business_no: businessNo, status: 'PENDING' });

    const nodes = tasks.some(t => Number(t.node_id) !== 0) ? await this.chainForInstance(this.configDb, instance) : [];
    for (const task of tasks) {
      task.nodeConfig = Number(task.node_id) === 0 ? { id: 0, node_name: '等待提交（创建人）', node_type: 'submitter' } : nodes.find(n => Number(n.id) === Number(task.node_id));
      if (!task.nodeConfig) throw new BadRequestException('当前待办不在审批链中');
    }
    return tasks;
  }

  /**
   * 模拟业务数据变更，触发靶向回退 (通用：按并行组配置选取目标分支，不再硬编码 b2)。
   * 可指定 branchId；缺省取最后一个分支。
   */
  async mockDataChange(businessNo: string, branchId?: string) {
    await this.assertNoPendingJob(businessNo);
    console.log(`[Workflow] 模拟数据变更，触发靶向回退: ${businessNo}`);
    const trx = await this.configDb.transaction();
    try {
      await this.assertNoPendingJob(businessNo, trx);
      const instance = await trx('sys_approval_instance').where({ business_no: businessNo }).first();
      if (!instance || instance.macro_status !== 1) {
        throw new BadRequestException('该流程未在审批中，无法触发回退');
      }
      if (await trx('sys_approval_task').where({ business_no: businessNo, node_id: 0, status: 'PENDING' }).first()) {
        throw new BadRequestException('流程已退回等待提交，请由创建人重新提交');
      }

      // 未配置并行节点不能回退；必须在任何待办被作废之前拒绝。
      const parallelNode = (await this.chainForInstance(trx, instance)).find(n => n.node_type === 'parallel_group');
      if (!parallelNode) throw new BadRequestException('当前流程没有可回退的并行节点');
      const available = safeJsonParse(parallelNode.parallel_branches, []);
      const target = branchId ? available.find((b: any) => b.branch_id === branchId) : available[available.length - 1];
      if (!target) throw new BadRequestException('回退分支不存在');
      const latestSubmission = await trx('sys_approval_task').where({ business_no: businessNo, node_id: 0, status: 'PASS' }).orderBy('id', 'desc').first();
      const reached = await trx('sys_approval_task').where({ business_no: businessNo, node_id: parallelNode.id, branch_id: target.branch_id })
        .modify(q => { if (latestSubmission) q.where('id', '>', latestSubmission.id); }).first();
      if (!reached) throw new BadRequestException('目标并行分支尚未到达，不能回退');

      // 撤销后续节点和目标分支的待办/通过；同组其他分支的待办与通过结果保持不变。
      await trx('sys_approval_task').where({ business_no: businessNo, status: 'PENDING' })
        .whereNot('node_id', parallelNode.id).update({ status: 'INVALIDATED' });
      await trx('sys_approval_task').where({ business_no: businessNo, node_id: parallelNode.id, branch_id: target.branch_id })
        .whereIn('status', ['PENDING', 'PASS']).update({ status: 'INVALIDATED' });
      const tasks = this.buildApproverTasks(businessNo, parallelNode.id, target.branch_id, this.parseBranchApprovers(target));
      if (!tasks.length) throw new BadRequestException('目标分支没有有效审批人');
      await trx('sys_approval_task').insert(tasks);

      const [logId] = await trx('sys_approval_log').insert({
        business_no: businessNo,
        action_type: 'reject',
        operator: 'Engine',
        node_name: parallelNode.node_name,
        comment: `检测到业务数据被修改。已触发靶向回退，重新发回「${target.name || target.branch_id}」审批。`,
        is_system: true,
      });
      const jobId = `transition:${businessNo}:${logId}`;
      await this.enqueueSync(trx, jobId, businessNo, 'transition');
      await trx.commit();
      try { await this.runSyncJob(jobId); }
      catch (e) {
        console.error(`[Workflow] 流程 ${businessNo} 回退后业务同步失败: ${(e as Error).message}`);
        throw new InternalServerErrorException(`流程 ${businessNo} 已回退，但业务版本同步失败；请勿重复操作，联系管理员核对。`);
      }
      return { success: true };
    } catch (error) {
      if (!trx.isCompleted()) await trx.rollback();
      throw error;
    }
  }
}
