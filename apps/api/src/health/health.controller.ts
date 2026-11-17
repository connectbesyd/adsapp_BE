import { Controller, Get, HttpStatus, Inject, Res } from '@nestjs/common';
import { ApiOkResponse, ApiServiceUnavailableResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import type Redis from 'ioredis';
import { PrismaService } from '../infra/prisma/prisma.service';
import { REDIS } from '../infra/redis/redis.module';
import { Public } from '../modules/auth/decorators';

type Probe = 'up' | 'down';

export interface HealthResult {
  status: 'ok' | 'error';
  db: Probe;
  valkey: Probe;
}

@ApiTags('health')
@Public()
@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  @Get()
  @ApiOkResponse({ description: 'API, database and Valkey are reachable' })
  @ApiServiceUnavailableResponse({ description: 'A dependency is down' })
  async check(@Res({ passthrough: true }) res: Response): Promise<HealthResult> {
    const [db, valkey] = await Promise.all([this.probeDb(), this.probeValkey()]);
    const ok = db === 'up' && valkey === 'up';
    res.status(ok ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE);
    return { status: ok ? 'ok' : 'error', db, valkey };
  }

  private async probeDb(): Promise<Probe> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return 'up';
    } catch {
      return 'down';
    }
  }

  private async probeValkey(): Promise<Probe> {
    try {
      return (await this.redis.ping()) === 'PONG' ? 'up' : 'down';
    } catch {
      return 'down';
    }
  }
}
