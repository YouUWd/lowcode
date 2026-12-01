import { Module } from '@nestjs/common';
import { IdentityService } from './identity.service';
import { IdentityController } from './identity.controller';

/**
 * 身份模块：用户注册表 (sys_user) 与角色 (role) 名录服务。
 */
@Module({
  providers: [IdentityService],
  controllers: [IdentityController],
  exports: [IdentityService],
})
export class IdentityModule {}
