import { Controller, Get, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { BadRequestException } from '@nestjs/common';
import { ArrService } from './arr.service';

@ApiTags('integrations')
@Controller('integrations')
export class ArrController {
  constructor(private readonly arr: ArrService) {}

  @Post('radarr/test')
  @ApiOperation({ summary: 'Test the Radarr connection' })
  testRadarr() {
    return this.arr.testRadarr();
  }

  @Post('sonarr/test')
  @ApiOperation({ summary: 'Test the Sonarr connection' })
  testSonarr() {
    return this.arr.testSonarr();
  }

  @Get(':kind/quality-profiles')
  @ApiOperation({
    summary: 'List quality profiles configured in Radarr/Sonarr',
    description:
      'Used to pick the "downgrade to" profile in Settings → Integrations.',
  })
  @ApiParam({ name: 'kind', enum: ['radarr', 'sonarr'] })
  async qualityProfiles(@Param('kind') kind: string) {
    if (kind !== 'radarr' && kind !== 'sonarr')
      throw new BadRequestException(`Unknown integration '${kind}'`);
    try {
      return { ok: true, profiles: await this.arr.qualityProfiles(kind) };
    } catch (err) {
      return { ok: false, profiles: [], message: (err as Error).message };
    }
  }
}
