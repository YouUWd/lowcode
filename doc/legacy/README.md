# 遗留设计资料（已废弃，仅存档）

本目录存放 Lumina 早期 **MySQL / HR 语境** 的设计产物，**不参与当前运行时**，
仅作为历史参考保留。当前系统的事实来源如下：

| 事项 | 当前事实来源 |
|---|---|
| 数据库 schema 与种子数据 | `lumina-server/sql/init_config.sql`、`init_business.sql`（SQLite 双库） |
| 初始化入口 | `lumina-server/src/database/database.service.ts` |
| 数据模型说明 | 根目录 `data-model.md` |
| Order 模块设计规划 | `doc/ORDER_MODULE_PLAN.md` |
| 审批流设计 | `doc/approval-chain/`（以 NestJS 源码与 SQLite 初始化脚本为准） |

## 目录内容

- `database/hr_manage.sql`、`database/hr_manage_data.sql`
  旧 HR 业务库（`hr_manage`，MySQL 8.0 Navicat 导出）：部门/员工/薪酬等表结构与数据。
  与当前 Order 演示业务库（orders/order_items/customer_profiles/tags/order_tags）无关。
- `database/init.sql`
  旧 MySQL 版 `low_code` 元数据库初始化脚本，表名与当前 SQLite 版不一致
  （如 `module_table_ref`、`relation_meta`、`module_field_config`），不可直接执行。
- `database/tables/sys_approval_chain*.sql`
  旧审批链 MySQL 设计表（`sys_approval_chain`、`*_button`、`*_type` 等），
  当前审批引擎使用 `sys_approval_chain_config / instance / task / log` 四表，见 `init_config.sql`。

## 配套代码清理记录

以下旧链路代码已于本次清理中移除（参见 `doc/ORDER_MODULE_PLAN.md` §3.5）：

- 后端：`EngineService.executeDynamicQuery` 及其 BFF 转换/HR 字典辅助方法、
  `GET /api/query/:moduleId` 旧查询接口、`PermissionsService` 中基于
  `sys_permission_config` 的权限节点方法、`PermissionsController`
  （`/api/permissions/module/*`）、`ModulesService.getModuleConfig` 与字段映射空操作接口。
- 前端：`store/permissions.js`、`api/permissions.js` 旧权限节点方法、
  `store/modules.js` 的 entities/mappings 配置缓存链路、
  死组件 `AggregationSetup.vue`、`PermissionMatrix.vue`。
