import { Module } from '@nestjs/common';
import { PermissionsService } from './permissions.service';
import { FieldPermissionsController } from './field-permissions.controller';

/**
 * 权限管理模块
 * 提供列级安全 (Column Level Security) 功能：
 * 基于 field_permission 位掩码 (1=UPDATE, 2=CREATE, 4=READ) 的角色字段权限。
 */
@Module({
  providers: [PermissionsService],
  controllers: [FieldPermissionsController],
  exports: [PermissionsService],
})
export class PermissionsModule {}
