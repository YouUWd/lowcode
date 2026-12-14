import { Injectable, Inject } from '@nestjs/common';
import { Knex } from 'knex';

/**
 * 身份名录服务 (用户注册表 sys_user + 角色表 role 的事实来源)。
 * 替代此前散落在前端 identity.js 与后端工作流临时桥接常量中的模拟身份。
 */
@Injectable()
export class IdentityService {
  constructor(@Inject('CONFIG_DB') private readonly knex: Knex) {}

  /** 用户名录 */
  async listUsers() {
    const users = await this.knex('sys_user').orderBy('id', 'asc');
    return users.map(u => ({
      code: u.code,
      name: u.name,
      roleCode: u.role_code,
      avatarText: u.avatar_text,
      description: u.description,
      isSystem: !!u.is_system,
    }));
  }

  /** 角色名录 */
  async listRoles() {
    const roles = await this.knex('role').orderBy('id', 'asc');
    return roles.map(r => ({ code: r.code, name: r.name }));
  }

  /** 完整名录 (用户 + 角色) */
  async getDirectory() {
    const [users, roles] = await Promise.all([this.listUsers(), this.listRoles()]);
    return { users, roles };
  }

  /** 人员 code → 角色 code 映射。可传入事务以复用其连接 (SQLite 单连接池，事务内查询必须走 trx，否则死锁)。 */
  async getUserRoleMap(trx?: Knex.Transaction): Promise<Record<string, string>> {
    const db = trx || this.knex;
    const users = await db('sys_user').select('code', 'role_code');
    const map: Record<string, string> = {};
    users.forEach(u => { map[u.code] = u.role_code; });
    return map;
  }

  /** 角色 code → 首个人员 code 映射 */
  async getRoleUserMap(trx?: Knex.Transaction): Promise<Record<string, string>> {
    const db = trx || this.knex;
    const users = await db('sys_user').select('code', 'role_code').orderBy('id', 'asc');
    const map: Record<string, string> = {};
    users.forEach(u => { if (!map[u.role_code]) map[u.role_code] = u.code; });
    return map;
  }

  /** 操作者是否已在注册表登记 (人员 code 或角色 code)。可传入事务复用连接。 */
  async isRegistered(operatorId: string, trx?: Knex.Transaction): Promise<boolean> {
    const db = trx || this.knex;
    const user = await db('sys_user').where('code', operatorId).first();
    if (user) return true;
    const role = await db('role').where('code', operatorId).first();
    return !!role;
  }

  /**
   * 将操作者标识 (可能是人员 code 或角色 code) 归一化为 {role, user}。
   * 供工作流任务鉴权使用，取代临时桥接常量。
   */
  async normalizeOperator(operatorId: string, trx?: Knex.Transaction): Promise<{ role: string; user: string }> {
    const userRole = await this.getUserRoleMap(trx);
    if (userRole[operatorId] !== undefined) {
      return { role: userRole[operatorId], user: operatorId };
    }
    const roleUser = await this.getRoleUserMap(trx);
    if (roleUser[operatorId] !== undefined) {
      return { role: operatorId, user: roleUser[operatorId] };
    }
    return { role: operatorId, user: operatorId };
  }
}
