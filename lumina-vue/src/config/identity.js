/**
 * 身份名录 (Single Source of Truth = 后端用户注册表 sys_user + 角色 role)。
 *
 * 名录数据 (人员/角色的存在、名称、归属) 由接口 /api/identity/directory 加载；
 * 本文件仅保留前端展示元数据 (图标/配色/角色短码/分组)，并按 code 叠加到接口数据上。
 * 接口加载前或失败时沿用内置种子，保证 UI 始终可用。
 *
 * 所有导出均为响应式结构 (原地更新)，Header/设计器/流程节点/store 透明追踪刷新。
 */
import { reactive } from 'vue';
import { identityApi } from '../api/identity';
import {
  UserCog,
  BriefcaseBusiness,
  ClipboardCheck,
  Wallet,
  User,
  ShieldAlert,
} from 'lucide-vue-next';

// ---------- 前端展示元数据 (按 code 叠加，不入库) ----------
const ROLE_PRESENTATION = {
  admin:            { code: 'ADM', icon: UserCog,          color: 'text-rose-600 bg-rose-50 border-rose-200' },
  editor:           { code: 'EDT', icon: BriefcaseBusiness, color: 'text-indigo-600 bg-indigo-50 border-indigo-200' },
  viewer:           { code: 'VWR', icon: User,             color: 'text-slate-600 bg-slate-50 border-slate-200' },
  order_operator:   { code: 'OPR', icon: BriefcaseBusiness, color: 'text-sky-600 bg-sky-50 border-sky-200' },
  order_manager:    { code: 'MGR', icon: ClipboardCheck,    color: 'text-indigo-600 bg-indigo-50 border-indigo-200' },
  finance_reviewer: { code: 'FIN', icon: Wallet,            color: 'text-amber-600 bg-amber-50 border-amber-200' },
};
const USER_PRESENTATION = {
  admin_sys:             { icon: ShieldAlert, color: 'text-rose-600 bg-rose-50 border-rose-200' },
  order_editor:          { icon: User,        color: 'text-indigo-600 bg-indigo-50 border-indigo-200' },
  order_viewer:          { icon: User,        color: 'text-slate-600 bg-slate-50 border-slate-200' },
  order_operator:        { icon: User,        color: 'text-sky-600 bg-sky-50 border-sky-200' },
  order_manager_user:    { icon: User,        color: 'text-indigo-600 bg-indigo-50 border-indigo-200' },
  finance_reviewer_user: { icon: User,        color: 'text-amber-600 bg-amber-50 border-amber-200' },
};
const DEFAULT_ROLE_PRESENTATION = { code: 'SYS', icon: User, color: 'text-slate-600 bg-slate-50 border-slate-200' };
const DEFAULT_USER_PRESENTATION = { icon: User, color: 'text-slate-600 bg-slate-50 border-slate-200' };

// 分组 (数据中心 vs 审批工作流) —— 前端展示约定
const APP_ROLE_CODES = ['admin', 'editor', 'viewer'];
const WORKFLOW_ROLE_CODES = ['admin', 'order_operator', 'order_manager', 'finance_reviewer'];

// ---------- 响应式名录导出 (原地更新) ----------
export const APP_ROLES = reactive([]);
export const APP_USERS = reactive([]);
export const WORKFLOW_ROLES = reactive([]);
export const WORKFLOW_USERS = reactive([]);
export const DESIGNER_ROLES = reactive([]);
export const DESIGNER_USERS = reactive([]);

// 全量名录 (含未分组角色/人员)，供文案查找使用
const ALL_ROLES = reactive([]);
const ALL_USERS = reactive([]);

export const userToRoleMap = reactive({});
export const roleToUserMap = reactive({});
export const workflowUserToRoleMap = reactive({});
export const workflowRoleToUserMap = reactive({});

// 设计器新节点/分支默认审批对象 (与 Order 演示审批链对齐)
export const DEFAULT_APPROVER_ROLE = 'order_manager';
export const DEFAULT_APPROVER_USER = 'order_manager_user';
export const DEFAULT_BRANCH_ROLE = 'finance_reviewer';
export const DEFAULT_BRANCH_USER = 'finance_reviewer_user';

// ---------- 内置种子 (接口加载前/失败时的回退) ----------
const FALLBACK_DIRECTORY = {
  roles: [
    { code: 'admin', name: '系统管理员' },
    { code: 'editor', name: '订单编辑员' },
    { code: 'viewer', name: '订单查看员' },
    { code: 'order_operator', name: '订单经办人' },
    { code: 'order_manager', name: '订单主管' },
    { code: 'finance_reviewer', name: '财务审核员' },
  ],
  users: [
    { code: 'admin_sys', name: '系统管理员', roleCode: 'admin', avatarText: '管', description: '系统预置', isSystem: true },
    { code: 'order_editor', name: '订单编辑员', roleCode: 'editor', avatarText: '编', description: '订单业务操作', isSystem: false },
    { code: 'order_viewer', name: '订单查看员', roleCode: 'viewer', avatarText: '查', description: '订单数据查看', isSystem: false },
    { code: 'order_operator', name: '订单经办人', roleCode: 'order_operator', avatarText: '经', description: '提交订单申请', isSystem: false },
    { code: 'order_manager_user', name: '订单主管', roleCode: 'order_manager', avatarText: '主', description: '审核订单申请', isSystem: false },
    { code: 'finance_reviewer_user', name: '财务审核员', roleCode: 'finance_reviewer', avatarText: '财', description: '复核订单金额', isSystem: false },
  ],
};

// ---------- 构建与原地刷新 ----------
const replaceArray = (arr, items) => { arr.splice(0, arr.length, ...items); };
const replaceObject = (obj, entries) => {
  Object.keys(obj).forEach(k => delete obj[k]);
  Object.assign(obj, entries);
};
const buildRole = (r) => ({
  val: r.code,
  label: r.name,
  ...(ROLE_PRESENTATION[r.code] || { ...DEFAULT_ROLE_PRESENTATION, code: r.code ? String(r.code).substring(0, 3).toUpperCase() : 'SYS' }),
});
const buildUser = (u) => ({
  val: u.code,
  role: u.roleCode,
  label: u.name,
  desc: u.description,
  avatarText: u.avatarText,
  isSystem: !!u.isSystem,
  code: ROLE_PRESENTATION[u.roleCode]?.code || 'SYS',
  ...(USER_PRESENTATION[u.code] || DEFAULT_USER_PRESENTATION),
});
const buildMaps = (users) => {
  const userToRole = {};
  const roleToUser = {};
  users.forEach(u => {
    userToRole[u.val] = u.role;
    if (!roleToUser[u.role]) roleToUser[u.role] = u.val;
  });
  return { userToRole, roleToUser };
};

const rebuild = (dir) => {
  const roles = (dir.roles || []).map(buildRole);
  const users = (dir.users || []).map(buildUser);
  replaceArray(ALL_ROLES, roles);
  replaceArray(ALL_USERS, users);

  const appRoles = roles.filter(r => APP_ROLE_CODES.includes(r.val));
  const wfRoles = roles.filter(r => WORKFLOW_ROLE_CODES.includes(r.val));
  const appUsers = users.filter(u => APP_ROLE_CODES.includes(u.role));
  const wfUsers = users.filter(u => WORKFLOW_ROLE_CODES.includes(u.role));

  replaceArray(APP_ROLES, appRoles);
  replaceArray(WORKFLOW_ROLES, wfRoles);
  replaceArray(APP_USERS, appUsers);
  replaceArray(WORKFLOW_USERS, wfUsers);
  replaceArray(DESIGNER_ROLES, wfRoles.filter(r => r.val !== 'admin'));
  replaceArray(DESIGNER_USERS, wfUsers.filter(u => !u.isSystem));

  const appMaps = buildMaps(appUsers);
  replaceObject(userToRoleMap, appMaps.userToRole);
  replaceObject(roleToUserMap, appMaps.roleToUser);
  const wfMaps = buildMaps(wfUsers);
  replaceObject(workflowUserToRoleMap, wfMaps.userToRole);
  replaceObject(workflowRoleToUserMap, wfMaps.roleToUser);
};

/** 从后端加载名录 (App 初始化时调用) */
export const loadIdentity = async () => {
  try {
    const dir = await identityApi.getDirectory();
    if (dir && Array.isArray(dir.users) && Array.isArray(dir.roles)) {
      rebuild(dir);
    }
  } catch (e) {
    console.warn('[Identity] 名录接口加载失败，沿用内置种子:', e);
  }
};

// 立即以内置种子初始化，保证首屏可用
rebuild(FALLBACK_DIRECTORY);

// ---------- 展示文案查找 (角色名 / 人员名 / 角色短码) ----------
export const getRoleLabel = (code) => {
  return ALL_ROLES.find(r => r.val === code)?.label || code || '未知';
};
export const getUserLabel = (code) => {
  return ALL_USERS.find(u => u.val === code)?.label || code || '未知';
};
export const getRoleCode = (code) => {
  const r = ALL_ROLES.find(x => x.val === code);
  return r?.code || (code ? String(code).substring(0, 3).toUpperCase() : 'SYS');
};
