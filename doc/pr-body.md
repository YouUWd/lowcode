## 概述

以 Order 模块为演示载体，完成低代码平台从「SQL/元数据梳理 → 平台职责收口 → 工作流引擎 → 关联写入鉴权 → 用户注册表 → 变更管理与单据版本化」的完整落地，并整体移除旧 HR / `sys_permission_config` 权限链路。规划与验证记录见 `doc/ORDER_MODULE_PLAN.md`、`doc/VERSION_SCHEMA_PLAN.md`。

## 一、Order 模块 SQL/前端适配 + 旧链路清理（`31ae8fa` 等）

- 重写 `init_business.sql` / `init_config.sql`：业务库唯一约束/索引；配置库 `field_meta.is_required` 必填元数据、流程角色及只读权限、Order 审批链种子
- 元数据接口返回 `required` / `rightTableLabel` / 子表语义标志（`isJunction/junctionFor/editable/detailFields`）；新增 N:M 右表候选项接口（按角色脱敏）
- 前端权限感知载荷（位掩码过滤、跳过系统列/脱敏值）、必填校验来自元数据；`api/client` 同源 `/api` + Vite 代理
- 删除旧 HR 字典/BFF/`sys_permission_config` 全部链路代码与死文件，MySQL/HR 设计资料归档 `doc/legacy/`

## 二、平台职责收口（`4969550` / `5b12d78` / `0e4b618` / `ed5f2a9`）

- 按用户要求保留订单标签明细抽屉（中间表回到 `subTables` 只读展示，表单跳过中间表编辑）
- 语义进元数据、前端通用渲染：无硬编码列名/表角色猜测
- 查询响应还原**真实表结构**，移除合成 `_label` 字段
- 节点文案统一为「普通审批 ↔ 并行审批」（仅展示层，后端 `user_task`/`parallel_group` 不变）

## 三、P0 工作流引擎（`a57b9da`）

- 审批链配置 GET/PUT（整体替换 + 重新串链；审批中实例存在时拒改 400）
- 按审批人配置逐角色/逐人员生成任务（`assignee/assignee_type`）；或签 OR / 会签 AND / 并行组 Fork-Join
- 任务鉴权 403；panorama DTO 对齐（`approverType/roles/users/approveMode`）；靶向回退通用化（去 `b2` 硬编码，可传 `branchId`）
- 存量库迁移：自动补列并按 `role_target` 回填审批人配置

## 四、P1 N:M 中间表写入鉴权（`e465b8a`）

- 三层闸门：关联修改权（中间表 FK 写权限 **或** 主表写能力）+ 右表显示列 READ + 引用完整性
- 全部 400 在事务内 → 回滚兜底；editor 正常维护标签不受影响

## 五、P2 用户注册表 / 真实身份加载（`d98cb34`）

- 配置库 `sys_user` 注册表（6 人种子）+ `IdentityModule` 名录接口 `GET /api/identity/{users,roles,directory}`
- 工作流删除临时桥接常量，鉴权改从注册表实时加载；**事务透传**修复 SQLite 单连接池死锁（`KnexTimeoutError`）
- 前端 `config/identity.js` 重写为响应式名录：数据来自接口、展示元数据按 code 前端叠加、失败回退种子
- `ensureUserRegistry` 存量库迁移（缺表建表、空表补种子，幂等）

## 六、整体 review 查漏补缺（`108b873`）

- **发起人校验**：`startProcess` 未登记发起人 → 400
- **审批人校验**：`saveConfig` 节点/并行分支引用未登记角色/人员 → 400（事务内、删旧配置前）
- **管理员放行按角色归属**：normalize → `role === 'admin'`，不再硬编码两个 code；前端 Detail 同步
- **存量库角色名同步**：旧称 管理员/编辑员/查看员 自动同步为最新种子名
- 前端：文案查找改全量名录、Header 头像用 `avatarText`、设计器默认模板节点名通用化

## 七、变更管理 · 独立 patch 存储 + 审批应用 + 版本快照 + 向前还原（`89c7250` / `981b254`）

- 变更详情独立存储 `sys_change_patch`（delta + baseline），审批通过后作为 patch 应用到业务表；每次审批通过生成版本，支持还原历史版本（前向操作生成新版本，不破坏版本链）
- 审批人可见修改内容（diff 展示）；`RecordApprovalPanel` 与具体单据同页；`VersionHistory` 同页展示版本链
- 变更可见性闭环（`981b254`）：提案/审批/版本在单据详情页一致呈现

## 八、单据版本化 · 路线 A 业务表冗余版本行（本次）

**模型**：跨版本不变 `logical_id` + 从 1 递增 `version`；版本即业务表真实行（非 JSON），全链路复用引擎查询/脱敏/`DynamicForm` 渲染。子表**模型 Y**（不改 schema，外键指版本专属物理 id）。

**生命周期复用 `orders.status`（INTEGER）**：`0` 草稿（可直存）/ `(0,100)` 审批节点进行中（值=步骤序号，锁定）/ `100` 审批完结（冻结）/ `-100` 取消（冻结）。**100 与 -100 禁改**；冻结后再变更须生成新版本审批。无 `is_current`（由 version+status 推导）。

- **DDL**：orders 加 `logical_id`/`version`、status 改数值、去 `order_no` 内联 UNIQUE；`ux_orders_logical_version` + `ux_orders_one_in_approval`（部分唯一，单在途）+ customer/status 索引；`sys_document_version` 去 snapshot 退化为元数据登记
- **引擎**：对外 `id=logical_id`；列表/详情注入「当前版本」谓词；`version=N` 可查任意版本（含在途/历史）；save 仅草稿可直存、系统列跳过、order_no 当前版本查重；delete 按 logical_id 删全版本
- **版本服务**：beginChange（建 v1 / 草稿原地 / 冻结复制→max+1）、advanceStatus、finalize(99→100)、cancel(→-100)、listVersions(+isCurrent)、getVersion（引擎按角色脱敏）、restore（复制→新版本 status=100 source=RESTORE）；`copyVersionRow` 事务化 + junction 去重
- **工作流接线**：发起守卫（在途拒重复发起）；start/handle commit 后同步版本生命周期（引擎调用一律在 config 事务外，避免单连接池死锁）
- **迁移**：`ensureOrderVersioning` 重建 orders 回填 logical_id=id/version=1/status=0 + 索引 + 元数据/权限补齐（幂等）；legacy snapshot 表 drop 重建（存量 JSON 不物化）
- **前端**：DynamicTable 隐藏版本系统列 + status 数值→文案徽章；DynamicForm 按 status 门禁（草稿直存/冻结走变更/在途锁定）+ `readonly`/`version` props；VersionHistory 删手写快照表、复用 DynamicForm 只读渲染、按角色脱敏

方案与落地记录见 `doc/VERSION_SCHEMA_PLAN.md`（r5 定稿）。

## 验证（全部通过）

| 套件 | 结果 |
|---|---|
| E2E（`/tmp/verify.mjs`：权限/脱敏/级联保存/工作流全链路/级联删除） | 10/10 |
| P0 工作流引擎专项 | 24/24 |
| P1 关联写入鉴权专项 | 14/14 |
| P2 用户注册表专项（含注册表收口校验） | 27/27 |
| 版本化全生命周期探针（草稿→发起→节点→终审冻结→再变更新版本→脱敏详情→还原→驳回回退） | 32/32 |
| 存量库迁移（orders 版本化重建回填 / legacy snapshot 重建 / 删 `sys_user` + 旧角色名重启） | 通过，业务数据保留 |

前后端构建均 0 错误；演示数据为初始态（3 订单草稿、0 审批实例、0 版本、6 用户/6 角色）。

## 后续路线

数据源路由（多模块多库）、真实认证登录（当前为模拟身份切换）、Jest 测试覆盖。
