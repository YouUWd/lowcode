# GEMINI.md - Lumina 项目上下文

## 项目概述

Lumina 当前是一个全栈低代码平台项目，由 NestJS/TypeScript 后端和 Vue 3 前端组成。数据层使用 Knex 与两份 SQLite 数据库（配置库、业务库）。

### 核心组件

1. **`lumina-server/`（NestJS 后端）**
   - 提供动态查询、数据写入、模块/表/字段元数据、列级权限、ER 图和审批工作流 API。
   - 技术栈：NestJS 11、TypeScript、Knex、SQLite3。
2. **`lumina-vue/`（Vue 前端）**
   - 提供数据中心、模块配置、字段权限、工作流和 ER 图界面。
   - 技术栈：Vue 3、Vite、Vue Router、Element Plus、Tailwind CSS。
3. **`doc/`**
   - 产品需求、系统架构、API、数据库和工作流设计文档。

## 构建与运行

### lumina-server

```bash
cd lumina-server
npm install
npm run start:dev
npm run build
npm test
```

服务默认监听 `http://localhost:3001`。启动工作目录需要能定位 `sql/` 和 `data/`。

### lumina-vue

```bash
cd lumina-vue
npm install
npm run dev
npm run build
```

前端 API 客户端默认走同源 `/api`（`VITE_API_BASE` 可覆盖），开发时由 Vite 代理转发到后端 3001 端口。

## 架构与开发规范

### 后端

- 功能模块按 `engine`、`modules`、`permissions`、`metadata`、`diagram`、`workflow` 组织，主要采用 Controller → Service → Knex 访问。
- `database` 模块提供 `CONFIG_DB` 与 `BUSINESS_DB` 两个连接。
- 新增或修改字段、表关系和业务接口时，检查 SQL 初始化脚本、模块元数据和权限配置的一致性。
- `DB_REBUILD_ON_START=true` 会删除配置库和业务库文件；开发时谨慎使用。

### 前端

- 页面按 Vue Router 路由组织，API 调用集中在 `src/api/`，状态逻辑集中在 `src/store/`。
- 修改页面或接口时同步检查调用方的请求参数、响应结构和错误处理。

## 重要事实边界

- 当前数据初始化脚本包含订单演示数据；旧文档中的 HR 模块描述可能与现有源码/数据库不一致，新增功能前请核对实际实现。
- 工作流相关说明以当前 NestJS 源码和 SQLite 初始化脚本为准。
