# Lumina 项目结构

## 项目类型与边界

该仓库是一个全栈双应用仓库（非 monorepo 工具管理）：

- `lumina-server/`：NestJS HTTP API 服务，以 SQLite 的配置库和业务库提供元数据、动态查询、权限、ER 图和审批流能力。
- `lumina-vue/`：Vue 3/Vite 单页应用，通过 Axios 直接请求后端 API。
- `doc/`：产品需求、架构/设计、API 与数据库文档。
- `lumina-server/sql/`：SQLite 建库和种子数据脚本；`lumina-server/data/` 当前包含本地数据库文件。

当前资料以仓库中的 NestJS 服务端、Vue 前端和 SQLite 初始化脚本为准。

## 顶层模块

| 路径 | 职责 | 运行入口 |
|---|---|---|
| `lumina-server/src/` | NestJS 应用及 API 功能模块 | `src/main.ts` → `AppModule` |
| `lumina-server/sql/` | 业务/配置 SQLite schema 与 seed | `DatabaseService.initializeDatabase()` |
| `lumina-server/data/` | `config.db`、`business.db` 本地持久化 | Knex SQLite 连接 |
| `lumina-vue/src/` | Vue SPA、页面、状态与 API 客户端 | `index.html` → `src/main.js` → `App.vue` |
| `doc/` | 需求、架构、API、数据库和审批流设计资料 | 文档入口 |

## 后端层次和文件数量

源码文件数来自 `lumina-server/src/**/*.ts`（不含 `dist/`、`node_modules/`、测试）：27 个。

| 层/功能包 | 文件数 | 主要职责 |
|---|---:|---|
| 根应用层 `src/` | 4 | 启动、模块装配、根健康响应 |
| `engine/` | 4 | 动态查询/保存/删除 API、DTO、引擎逻辑 |
| `metadata/` | 4 | 业务库结构探测、schema 缓存和 API |
| `permissions/` | 4 | 模块字段权限、角色物理字段权限 |
| `modules/` | 3 | 模块/实体/字段元数据维护与关系解析 |
| `workflow/` | 3 | 审批流程实例、任务推进与查询 |
| `diagram/` | 3 | ER 图 schema 读写 |
| `database/` | 2 | 两个 Knex 连接、数据库初始化 |

主要层次为 Controller → Service → Knex 注入连接。模块间服务直接依赖注入：查询引擎依赖模块与权限服务；配置库和业务库由全局 `DatabaseModule` 提供。没有独立 ORM Entity/Repository 层，schema 由 SQL 文件定义。

## 前端层次和文件数量

`lumina-vue/src/` 下有 43 个源码/资源路径（其中 Vue 文件 21、JS 14、TS 4，另有 CSS 与资源文件；不含构建产物和依赖目录）。

| 层/目录 | 文件数 | 职责 |
|---|---:|---|
| `views/` | 16 | 8 个路由页面及其局部视图组件 |
| `api/` | 7 | Axios 客户端及模块、查询、元数据、权限、流程、图 API |
| `store/` | 6 | 集中式模块、元数据、权限、流程和应用状态 |
| `components/` | 4 | 页面布局和动态表单/表格 |
| `composables/` | 3 | ER 布局、数据与悬停交互逻辑 |
| 根 `src/` 文件 | 4 | Vue 根组件、入口、路由、全局样式 |
| `assets/` | 3 | 图片与默认 Vite/Vue 图标资源 |

前端按页面路由组织，页面调用 `api/`，页面间数据由 store 复用；`store/index.js` 的 `updateView` 协调路由触发的数据加载。`DynamicForm.vue` 还直接使用通用 Axios 客户端，后续需确认它的调用契约与 API 模块的一致性。

## 入口与可触发功能

### 服务端

- 启动入口：`lumina-server/src/main.ts`，全局前缀 `/api`，默认端口 3001、监听 `0.0.0.0`，CORS `origin: true` 且允许 credentials。
- 初始化：`AppModule.onModuleInit()` 初始化两库；`DB_REBUILD_ON_START=true` 会先删除本地两份数据库文件。
- HTTP 功能入口：`/api/module/*`、`/api/query/*`、`/api/modules/*`、`/api/permissions/*`、`/api/admin/permission/*`、`/api/metadata/*`、`/api/diagram`、`/api/workflow/*`。
- `AppController` 根路由为 `/api`。

### 前端

- Vite 文档入口：`lumina-vue/index.html`；JS 入口 `src/main.js` 注册 Element Plus、图标和 Router。
- Router 使用 HTML5 history，`/` 重定向到 `/data`。
- 页面路由：`/data`、`/modules`、`/modules/:id/config`、`/permissions`、`/workflow/list`、`/workflow/designer`、`/workflow/detail`、`/diagram`。
- API 客户端默认请求同源相对路径 `/api`（可用 `VITE_API_BASE` 覆盖），超时 10 秒；开发环境由 Vite `server.proxy` 将 `/api` 转发到后端（默认 `http://127.0.0.1:3001`，可用 `VITE_PROXY_TARGET` 覆盖）。

## 功能域

1. **动态数据查询与编辑**：模块元数据驱动主表/关联表查询、过滤、排序、分页、关联加载与级联写入。
2. **模块建模**：模块、物理表绑定、字段映射、表关联推断与配置。
3. **列级权限（CLS）**：模块字段权限节点与角色字段掩码配置。
4. **数据库元数据与 ER 图**：探测业务库 schema、缓存模型信息、维护配置库中的表/字段关系和图布局模型。
5. **审批工作流**：审批配置、流程实例、任务、日志、并行分支和事件通知。
6. **应用外壳与状态协调**：侧边栏、Header、页面切换和多个 store 的加载协调。

## 后续开发时的事实边界

- 配置库 SQL 当前定义 `module_meta`、`datasource_meta`、`table_meta`、`module_table_meta`、`field_meta`、`relation`、`relation_field_meta`、`role`、`field_permission` 和 4 张审批表；旧 `sys_permission_config` 权限节点链路已移除（见 `doc/ORDER_MODULE_PLAN.md` §3.5），运行时权限统一走 `field_permission` 位掩码。新增功能前仍应先确认 SQL、运行时数据库与服务使用的 schema 一致。
- 业务库以 `init_business.sql` 中的订单 demo 表（orders/order_items/customer_profiles/tags/order_tags）为准；旧 HR 语境的 MySQL 设计资料已归档至 `doc/legacy/database/`。
- 当前源码没有显式 Nest e2e/unit 测试目录或 `*.spec.ts` 文件；package scripts 声明 Jest，但不能据此认为已有测试覆盖。
- `lumina-vue/src/api/client.js` 已改为同源 `/api` + 环境变量覆盖；`lumina-vue/src/config/identity.js` 是模拟角色/人员名录的唯一来源，角色 code 与 SQL `role` 种子对齐。

## 相关文档

- `doc/ARCHITECTURE_AND_DESIGN.md`：系统设计和数据流设计。
- `doc/PRD.md`：产品能力目标与业务要求。
- `doc/api.md`：API 文档。
- `doc/legacy/database/`：旧 MySQL/HR 数据库设计存档（不参与运行时，见 `doc/legacy/README.md`）。
- `doc/FRONTEND_ADAPTATION_PLAN.md`：前端适配计划。
- `doc/ORDER_MODULE_PLAN.md`：Order 模块 SQL 初始化梳理、设计规划与前端硬编码修正清单。
