import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { ProformasController } from './proformas.controller.js';
import { ProformasService } from './proformas.service.js';

@Module({
  imports: [PrismaModule],
  controllers: [ProformasController],
  providers: [ProformasService],
  exports: [ProformasService],
})
export class ProformasModule {}
