import { Controller, Get } from '@nestjs/common';
import { IdentityService } from './identity.service';

/**
 * 身份名录 API (供前端加载用户/角色目录，替代前端硬编码模拟身份)
 */
@Controller('identity')
export class IdentityController {
  constructor(private readonly identityService: IdentityService) {}

  /** GET /api/identity/users */
  @Get('users')
  async getUsers() {
    return this.identityService.listUsers();
  }

  /** GET /api/identity/roles */
  @Get('roles')
  async getRoles() {
    return this.identityService.listRoles();
  }

  /** GET /api/identity/directory */
  @Get('directory')
  async getDirectory() {
    return this.identityService.getDirectory();
  }
}
