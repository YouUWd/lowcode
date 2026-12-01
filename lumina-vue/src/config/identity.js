/**
 * Order 模块模拟身份统一名录 (Single Source of Truth)
 *
 * 角色 code 与 config.db 的 role 表种子保持一致：
 *   数据角色: admin / editor / viewer
 *   流程角色: order_operator / order_manager / finance_reviewer
 * 人员为前端演示用模拟身份 (当前后端未建用户表)，通过 role 字段映射到角色。
 *
 * Header 身份切换器、工作流设计器/控制台、流程节点卡片与 store/app
 * 一律从这里读取，避免同一份名录在多个组件中重复硬编码。
 */
import {
  UserCog,
  BriefcaseBusiness,
  ClipboardCheck,
  Wallet,
  User,
  ShieldAlert,
} from 'lucide-vue-next';

// ---------- 数据中心 (业务 CRUD) 身份 ----------
export const APP_ROLES = [
  { val: 'admin', label: '系统管理员', code: 'ADM', icon: UserCog, color: 'text-rose-600 bg-rose-50 border-rose-200' },
  { val: 'editor', label: '订单编辑员', code: 'EDT', icon: BriefcaseBusiness, color: 'text-indigo-600 bg-indigo-50 border-indigo-200' },
  { val: 'viewer', label: '订单查看员', code: 'VWR', icon: User, color: 'text-slate-600 bg-slate-50 border-slate-200' },
];

export const APP_USERS = [
  { val: 'admin_sys', role: 'admin', label: '系统管理员', desc: '系统预置', icon: ShieldAlert, color: 'text-rose-600 bg-rose-50 border-rose-200' },
  { val: 'order_editor', role: 'editor', label: '订单编辑员', desc: '订单业务操作', icon: User, color: 'text-indigo-600 bg-indigo-50 border-indigo-200' },
  { val: 'order_viewer', role: 'viewer', label: '订单查看员', desc: '订单数据查看', icon: User, color: 'text-slate-600 bg-slate-50 border-slate-200' },
];

// ---------- 审批工作流身份 ----------
export const WORKFLOW_ROLES = [
  { val: 'admin', label: '系统管理员', code: 'ADM', icon: UserCog, color: 'text-rose-600 bg-rose-50 border-rose-200' },
  { val: 'order_operator', label: '订单经办人', code: 'OPR', icon: BriefcaseBusiness, color: 'text-sky-600 bg-sky-50 border-sky-200' },
  { val: 'order_manager', label: '订单主管', code: 'MGR', icon: ClipboardCheck, color: 'text-indigo-600 bg-indigo-50 border-indigo-200' },
  { val: 'finance_reviewer', label: '财务审核员', code: 'FIN', icon: Wallet, color: 'text-amber-600 bg-amber-50 border-amber-200' },
];

export const WORKFLOW_USERS = [
  { val: 'admin_sys', role: 'admin', label: '系统管理员', desc: '系统预置', icon: ShieldAlert, avatarText: '管', color: 'text-rose-600 bg-rose-50 border-rose-200' },
  { val: 'order_operator', role: 'order_operator', label: '订单经办人', desc: '提交订单申请', icon: User, avatarText: '经', color: 'text-sky-600 bg-sky-50 border-sky-200' },
  { val: 'order_manager_user', role: 'order_manager', label: '订单主管', desc: '审核订单申请', icon: User, avatarText: '主', color: 'text-indigo-600 bg-indigo-50 border-indigo-200' },
  { val: 'finance_reviewer_user', role: 'finance_reviewer', label: '财务审核员', desc: '复核订单金额', icon: User, avatarText: '财', color: 'text-amber-600 bg-amber-50 border-amber-200' },
];

// 流程设计器可指派的审批对象 (排除系统管理员)
export const DESIGNER_ROLES = WORKFLOW_ROLES.filter(r => r.val !== 'admin');
export const DESIGNER_USERS = WORKFLOW_USERS.filter(u => u.val !== 'admin_sys');

// 设计器新节点默认审批对象 (与 Order 演示审批链首节点 role_target 对齐)
export const DEFAULT_APPROVER_ROLE = 'order_manager';
export const DEFAULT_APPROVER_USER = 'order_manager_user';

// 设计器并联分支默认审批对象 (与 Order 演示审批链财务节点对齐)
export const DEFAULT_BRANCH_ROLE = 'finance_reviewer';
export const DEFAULT_BRANCH_USER = 'finance_reviewer_user';

// ---------- 人员 <-> 角色映射 (由名录自动推导) ----------
const buildMaps = (users) => {
  const userToRole = {};
  const roleToUser = {};
  users.forEach(u => {
    userToRole[u.val] = u.role;
    if (!roleToUser[u.role]) roleToUser[u.role] = u.val;
  });
  return { userToRole, roleToUser };
};

const appMaps = buildMaps(APP_USERS);
const workflowMaps = buildMaps(WORKFLOW_USERS);

export const userToRoleMap = appMaps.userToRole;
export const roleToUserMap = appMaps.roleToUser;
export const workflowUserToRoleMap = workflowMaps.userToRole;
export const workflowRoleToUserMap = workflowMaps.roleToUser;

// ---------- 展示文案查找 (角色名 / 人员名 / 角色短码) ----------
const roleIndex = new Map();
[...APP_ROLES, ...WORKFLOW_ROLES].forEach(r => {
  if (!roleIndex.has(r.val)) roleIndex.set(r.val, r);
});

const userIndex = new Map();
[...APP_USERS, ...WORKFLOW_USERS].forEach(u => {
  if (!userIndex.has(u.val)) userIndex.set(u.val, u);
});

export const getRoleLabel = (code) => roleIndex.get(code)?.label || code || '未知';
export const getUserLabel = (code) => userIndex.get(code)?.label || code || '未知';
export const getRoleCode = (code) =>
  roleIndex.get(code)?.code || (code ? String(code).substring(0, 3).toUpperCase() : 'SYS');
