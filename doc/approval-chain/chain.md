# 审批流引擎设计资料（遗留系统参考）

> 本文描述仓库当前可验证的审批流模型；旧实现资料不作为当前代码行为的依据。

## 当前实现

仓库当前审批流由 NestJS `WorkflowController` 和 `WorkflowService` 提供，数据存放于 `lumina-server/sql/init_config.sql` 定义的配置库表中：

- `sys_approval_chain_config`：流程节点配置，包括 `module_id`、`up_id`、`next_id`、`node_type`、`parallel_branches` 和重审策略等字段。
- `sys_approval_instance`：流程实例，保存业务号、模块、目标记录、操作类型、JSON payload 和宏观状态。
- `sys_approval_task`：运行期任务，保存实例、节点、分支和任务状态。
- `sys_approval_log`：保存操作类型、操作人、节点、备注和系统操作标记。

当前 API 由 `lumina-server/src/workflow/workflow.controller.ts` 暴露：发起流程、处理任务、查询流程全景/实例/待办任务，以及演示数据变更触发回退。流程的创建、任务处理和演示回退均在配置库事务中执行。

WorkflowService 在流程拒绝或最终通过时发送 `workflow.process.rejected.<moduleId>`、`workflow.process.approved.<moduleId>` 事件。当前源码中没有发现相应的 `@OnEvent` 业务监听器，因此事件是否已连接到真实业务表写入需要单独确认，不能仅凭设计文档假定闭环已经实现。

## 当前开发依据

以 NestJS 源码和 `lumina-server/sql/init_config.sql` 为准，不把旧流程 schema 与当前 SQLite schema 混为一谈。
