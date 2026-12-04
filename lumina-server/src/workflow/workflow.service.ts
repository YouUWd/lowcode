import { Injectable, Inject, NotFoundException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { Knex } from 'knex';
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
      // 1. 查找起点配置 (up_id = 0)
      const startNode = await trx('sys_approval_chain_config')
        .where({ module_id: data.moduleId, up_id: 0 })
        .first();

      if (!startNode) {
        throw new NotFoundException(`模块 ${data.moduleId} 未找到起点审批配置`);
      }

      // 发起人须已在用户注册表登记 (人员 code 或角色 code)
      if (!(await this.identityService.isRegistered(data.submitterId, trx))) {
        throw new BadRequestException(`发起人 ${data.submitterId} 未在用户注册表中登记`);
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

      // 字段级变更明细由 beginChange 在业务库 data_change_log 落库 (配置事务提交后)

      // 3. 根据节点类型生成微观 Task
      await this.generateTasksForNode(trx, businessNo, startNode);

      // 4. 写系统日志
      await trx('sys_approval_log').insert({
        business_no: businessNo,
        action_type: 'submit',
        operator: data.submitterId,
        comment: '发起流程并提交业务草稿',
        is_system: false,
      });

      await trx.commit();
      console.log(`[Workflow] 流程发起成功: ${businessNo}`);
      // 业务侧 (配置事务提交后)：准备工作版本行并进入审批起始步骤 (status=1)
      try {
        await this.versionService.beginChange(businessNo, 1);
      } catch (e) {
        console.error(`[Workflow] 发起变更业务回写失败 (流程已创建): ${(e as Error).message}`);
      }
      return { businessNo };
    } catch (error) {
      await trx.rollback();
      throw error;
    }
  }

  /**
   * 处理节点任务 (同意或驳回)
   */
  async handleTask(businessNo: string, data: WorkflowTaskPayload) {
    console.log(`[Workflow] 处理任务: ${businessNo}, TaskID: ${data.taskId}, Action: ${data.action}`);

    const trx = await this.configDb.transaction();
    try {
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

      const nodeConfig = await trx('sys_approval_chain_config')
        .where({ id: task.node_id })
        .first();

      // 1. 更新任务状态
      await trx('sys_approval_task')
        .where({ id: data.taskId })
        .update({ status: data.action });

      // 2. 写日志 (操作人取数据中心身份 operator，鉴权仍用 userId)
      await trx('sys_approval_log').insert({
        business_no: businessNo,
        action_type: data.action.toLowerCase(),
        operator: data.operator ?? data.userId,
        node_name: nodeConfig.node_name,
        comment: data.comment || (data.action === 'PASS' ? '审批通过' : '审批驳回'),
      });

      // 3. 推进或打回逻辑
      if (data.action === 'REJECT') {
        await this.handleReject(trx, businessNo, nodeConfig);
      } else {
        await this.handlePass(trx, businessNo, nodeConfig, task);
      }

      await trx.commit();
      // 业务回写须在配置事务提交后执行 (引擎读配置库走独立连接，事务内调用会死锁)
      await this.syncVersionLifecycle(businessNo);
      return { success: true };
    } catch (error) {
      await trx.rollback();
      throw error;
    }
  }

  /**
   * 审批中编辑：当前审批节点的相关人员 (有编辑权限) 修改在途表单。
   * 鉴权——操作者须为当前某个待办任务的指派对象 (或管理员)；随后将编辑应用到工作版本行 + 审计，
   * 并合并更新实例 payload (提案)。**不推进节点**，编辑后的值待下一节点确认。
   */
  async updateProposal(businessNo: string, data: WorkflowProposalPayload) {
    const instance = await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first();
    if (!instance || instance.macro_status !== 1) {
      throw new BadRequestException('该流程未在审批中，无法编辑');
    }
    const pending = await this.configDb('sys_approval_task').where({ business_no: businessNo, status: 'PENDING' });
    if (pending.length === 0) throw new BadRequestException('当前无待办审批任务，无法编辑');

    // 身份鉴权：操作者须为当前待办节点的指派对象 (或管理员)
    const { role, user } = await this.identityService.normalizeOperator(data.userId);
    const authorizedTask = pending.find((t: any) =>
      !t.assignee || role === 'admin' || (t.assignee_type === 'user' ? t.assignee === user : t.assignee === role)
    );
    if (!authorizedTask) throw new ForbiddenException('仅当前审批节点的相关人员可编辑该单据');

    const nodeConfig = await this.configDb('sys_approval_chain_config').where({ id: authorizedTask.node_id }).first();
    const label = nodeConfig?.node_name ? `${nodeConfig.node_name}-编辑` : '审批编辑';

    // 1. 应用编辑到工作版本行 + 字段级审计 (业务库)。审计操作人取数据中心身份 operator，鉴权仍用 userId
    await this.versionService.applyInFlightEdit(businessNo, data.payload || {}, {
      operatorCode: data.operator ?? data.userId, label, refId: businessNo,
    });

    // 2. 合并更新实例 payload (提案)，使审批对比 (baseline→payload) 与下一节点所见一致
    const existing = safeJsonParse(instance.payload, {});
    const merged = { ...existing, ...(data.payload || {}) };
    await this.configDb('sys_approval_instance').where({ business_no: businessNo })
      .update({ payload: JSON.stringify(merged), updated_at: this.configDb.fn.now() });

    // 3. 流转日志 (系统编辑动作，便于追溯)。操作人取数据中心身份 operator
    await this.configDb('sys_approval_log').insert({
      business_no: businessNo,
      action_type: 'edit',
      operator: data.operator ?? data.userId,
      node_name: nodeConfig?.node_name || null,
      comment: data.comment || '审批中编辑表单',
    });

    console.log(`[Workflow] 审批中编辑: ${businessNo} by ${data.userId} @ ${nodeConfig?.node_name || '?'}`);
    return { success: true };
  }

  /**
   * 配置事务提交后，按实例宏观状态同步单据生命周期 (orders.status)：
   * 99 → 完结归档(99)+变更记录 APPLIED；-99 → 取消归档(-99)+变更记录 REJECTED；1 → 推进到当前审批步骤序号。
   */
  private async syncVersionLifecycle(businessNo: string) {
    const instance = await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first();
    if (!instance) return;
    if (instance.macro_status === 99) {
      await this.versionService.finalizeChange(businessNo);
    } else if (instance.macro_status === -99) {
      await this.versionService.cancelChange(businessNo);
    } else if (instance.macro_status === 1) {
      const step = await this.getActiveStepIndex(businessNo);
      await this.versionService.advanceStatus(businessNo, step);
    }
  }

  /** 当前审批步骤序号 (1-based，取待办任务所在节点在审批链中的位置；固定值映射 status) */
  private async getActiveStepIndex(businessNo: string): Promise<number> {
    const instance = await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first();
    if (!instance) return 1;
    const pending = await this.configDb('sys_approval_task').where({ business_no: businessNo, status: 'PENDING' });
    const nodeId = pending[0]?.node_id;
    if (!nodeId) return 1;
    const allNodes = await this.configDb('sys_approval_chain_config')
      .where({ module_id: instance.module_id }).orderBy('id', 'asc');
    const ordered = this.orderChainNodes(allNodes);
    const idx = ordered.findIndex(n => n.id === nodeId);
    return idx >= 0 ? idx + 1 : 1;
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
        if (!groupTasks.every(t => t.status === 'PASS')) {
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
        const bt = allTasks.filter(t => t.branch_id === b.branch_id);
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
      const nextNode = await trx('sys_approval_chain_config').where({ id: nodeConfig.next_id }).first();
      if (!nextNode) throw new Error('流转异常：找不到下一个节点配置');
      await this.generateTasksForNode(trx, businessNo, nextNode);
    }
  }

  /**
   * 处理驳回逻辑
   */
  private async handleReject(trx: Knex.Transaction, businessNo: string, nodeConfig: any) {
    // 为了 Demo 简单起见，这里实现最直接的：作废实例
    await trx('sys_approval_instance')
      .where({ business_no: businessNo })
      .update({ macro_status: -99 }); // 作废

    // 通知系统
    const instance = await trx('sys_approval_instance').where({ business_no: businessNo }).first();
    this.eventEmitter.emit(`workflow.process.rejected.${instance.module_id}`, {
      businessNo,
      reason: '审批驳回导致流程终止',
    });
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
      if (tasks.length > 0) {
        await trx('sys_approval_task').insert(tasks);
      }
    } else if (nodeConfig.node_type === 'parallel_group') {
      const branches = safeJsonParse(nodeConfig.parallel_branches, []);
      const tasks: any[] = [];
      for (const b of branches) {
        const approvers = this.parseBranchApprovers(b);
        tasks.push(...this.buildApproverTasks(businessNo, nodeConfig.id, b.branch_id, approvers));
      }
      if (tasks.length > 0) {
        await trx('sys_approval_task').insert(tasks);
      }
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
    if (role === 'admin') return true; // 管理员角色放行 (含 admin_sys 及任何归属 admin 的人员)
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
    this.validateConfigNodes(nodes);

    const active = await this.configDb('sys_approval_instance')
      .where({ module_id: moduleId, macro_status: 1 })
      .count<{ count: number }[]>({ count: '*' })
      .first();
    if (Number(active?.count ?? 0) > 0) {
      throw new BadRequestException('该模块存在审批中的流程实例，请先处理完毕再修改审批链配置');
    }

    const trx = await this.configDb.transaction();
    try {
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
        for (const b of n.branches) {
          if (!b.branch_id) {
            throw new BadRequestException(`并行节点「${n.name}」存在缺少 branch_id 的分支`);
          }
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
    if (type === 'role' && (!g.roles || g.roles.length === 0)) {
      throw new BadRequestException(`${label}「${g.name || ''}」未指派角色`);
    }
    if (type === 'user' && (!g.users || g.users.length === 0)) {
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

    const allNodes = await this.configDb('sys_approval_chain_config')
      .where({ module_id: instance.module_id })
      .orderBy('id', 'asc');
    const orderedNodes = this.orderChainNodes(allNodes);

    const activeTasks = tasks.filter(t => t.status === 'PENDING');
    const passedNodeIds = [...new Set(tasks.filter(t => t.status === 'PASS').map(t => t.node_id))];
    const invalidatedNodeIds = [...new Set(tasks.filter(t => t.status === 'INVALIDATED' || t.status === 'REJECT').map(t => t.node_id))];

    return {
      businessNo,
      title: instance.title,
      macroStatus: instance.macro_status,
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
    const instances = await query.orderBy('created_at', 'desc');
    const results: any[] = [];

    for (const inst of instances) {
      const activeTasks = await this.configDb('sys_approval_task')
        .where({ business_no: inst.business_no, status: 'PENDING' });

      let activeNodes: string[] = [];
      if (activeTasks.length > 0) {
        const nodeIds = [...new Set(activeTasks.map(t => t.node_id))];
        const nodes = await this.configDb('sys_approval_chain_config').whereIn('id', nodeIds);
        activeNodes = nodes.map(n => n.node_name);
      }

      results.push({
        businessNo: inst.business_no,
        moduleId: inst.module_id,
        targetEntity: inst.target_entity,
        targetRecordId: inst.target_record_id,
        macroStatus: inst.macro_status,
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
    return logs.map((l: any) => ({
      id: l.id,
      businessNo: l.business_no,
      nodeName: l.node_name,
      action: l.action_type,
      operator: l.operator,
      comment: l.comment,
      time: l.created_at,
      isSystem: !!l.is_system,
      macroStatus: (instMap.get(l.business_no) as any)?.macro_status ?? null,
    }));
  }

  /**
   * 获取单据当前活跃的任务
   */
  async getActiveTasks(businessNo: string) {
    const tasks = await this.configDb('sys_approval_task')
      .where({ business_no: businessNo, status: 'PENDING' });

    for (const task of tasks) {
      task.nodeConfig = await this.configDb('sys_approval_chain_config')
        .where({ id: task.node_id })
        .first();
    }
    return tasks;
  }

  /**
   * 模拟业务数据变更，触发靶向回退 (通用：按并行组配置选取目标分支，不再硬编码 b2)。
   * 可指定 branchId；缺省取最后一个分支。
   */
  async mockDataChange(businessNo: string, branchId?: string) {
    console.log(`[Workflow] 模拟数据变更，触发靶向回退: ${businessNo}`);
    const trx = await this.configDb.transaction();
    try {
      const instance = await trx('sys_approval_instance').where({ business_no: businessNo }).first();
      if (!instance || instance.macro_status !== 1) {
        throw new BadRequestException('该流程未在审批中，无法触发回退');
      }

      // 1. 将当前所有的 PENDING 任务作废
      await trx('sys_approval_task')
        .where({ business_no: businessNo, status: 'PENDING' })
        .update({ status: 'INVALIDATED' });

      // 2. 找到配置的并行组节点，按配置选取目标分支进行靶向回退
      const parallelNode = await trx('sys_approval_chain_config')
        .where({ module_id: instance.module_id, node_type: 'parallel_group' })
        .first();
      let targetBranchName = '相关并联分支';
      if (parallelNode) {
        const branches = safeJsonParse(parallelNode.parallel_branches, []);
        const target = branches.find((b: any) => b.branch_id === branchId) || branches[branches.length - 1];
        if (target) {
          targetBranchName = target.name || target.branch_id;
          // 作废目标分支的通过状态，保留其他分支
          await trx('sys_approval_task')
            .where({ business_no: businessNo, node_id: parallelNode.id, branch_id: target.branch_id, status: 'PASS' })
            .update({ status: 'INVALIDATED' });

          // 按审批人配置重新生成目标分支的待办任务
          const approvers = this.parseBranchApprovers(target);
          const tasks = this.buildApproverTasks(businessNo, parallelNode.id, target.branch_id, approvers);
          if (tasks.length > 0) {
            await trx('sys_approval_task').insert(tasks);
          }
        }
      }

      // 3. 记录日志
      await trx('sys_approval_log').insert({
        business_no: businessNo,
        action_type: 'reject',
        operator: 'Engine',
        comment: `检测到业务数据被修改。已触发靶向回退机制，作废「${targetBranchName}」等相关节点的确认状态，重新发回原节点审批。`,
        is_system: true,
      });

      await trx.commit();
      return { success: true };
    } catch (error) {
      await trx.rollback();
      throw error;
    }
  }
}
