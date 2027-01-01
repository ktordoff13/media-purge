import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Put,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CronTime } from 'cron';
import {
  maskSecret,
  SECRET_MASK,
  SettingsService,
  unmaskSecret,
} from './settings.service';
import {
  AiSettingsDto,
  ArrSettingsDto,
  GeneralSettingsDto,
  MaintenanceSettingsDto,
  PathMappingsDto,
  SecuritySettingsDto,
} from './settings.dto';
import { ActivityService } from '../activity/activity.service';

@ApiTags('settings')
@Controller('settings')
export class SettingsController {
  constructor(
    private readonly settings: SettingsService,
    private readonly activity: ActivityService,
  ) {}

  @Get('general')
  @ApiOperation({
    summary: 'Get general settings (dry-run, recycle bin, retention, schedule)',
  })
  @ApiOkResponse({ type: GeneralSettingsDto })
  getGeneral() {
    return this.settings.get('general');
  }

  @Put('general')
  @ApiOperation({ summary: 'Update general settings' })
  @ApiOkResponse({ type: GeneralSettingsDto })
  async putGeneral(@Body() dto: GeneralSettingsDto) {
    if (dto.scanCron) {
      try {
        new CronTime(dto.scanCron);
      } catch (err) {
        throw new BadRequestException(
          `Invalid scan cron expression '${dto.scanCron}': ${(err as Error).message}`,
        );
      }
    }
    await this.settings.set('general', dto);
    await this.activity.log('settings.updated', 'General settings updated');
    return dto;
  }

  @Get('path-mappings')
  @ApiOperation({
    summary: 'Get path mappings',
    description:
      'Path mappings translate file paths as the media server sees them into paths inside this container. Required whenever the media server and this app mount the same storage at different paths (the norm on unraid).',
  })
  @ApiOkResponse({ type: PathMappingsDto })
  async getPathMappings(): Promise<PathMappingsDto> {
    return { mappings: await this.settings.get('pathMappings') };
  }

  @Put('path-mappings')
  @ApiOperation({ summary: 'Replace path mappings' })
  @ApiOkResponse({ type: PathMappingsDto })
  async putPathMappings(
    @Body() dto: PathMappingsDto,
  ): Promise<PathMappingsDto> {
    await this.settings.set('pathMappings', dto.mappings);
    await this.activity.log('settings.updated', 'Path mappings updated');
    return dto;
  }

  @Get('radarr')
  @ApiOperation({ summary: 'Get Radarr connection settings' })
  @ApiOkResponse({ type: ArrSettingsDto })
  async getRadarr() {
    const s = await this.settings.get('radarr');
    return { ...s, apiKey: maskSecret(s.apiKey) };
  }

  @Put('radarr')
  @ApiOperation({ summary: 'Update Radarr connection settings' })
  @ApiOkResponse({ type: ArrSettingsDto })
  async putRadarr(@Body() dto: ArrSettingsDto) {
    const current = await this.settings.get('radarr');
    const saved = { ...dto, apiKey: unmaskSecret(dto.apiKey, current.apiKey) };
    await this.settings.set('radarr', saved);
    await this.activity.log('settings.updated', 'Radarr settings updated');
    return { ...saved, apiKey: maskSecret(saved.apiKey) };
  }

  @Get('sonarr')
  @ApiOperation({ summary: 'Get Sonarr connection settings' })
  @ApiOkResponse({ type: ArrSettingsDto })
  async getSonarr() {
    const s = await this.settings.get('sonarr');
    return { ...s, apiKey: maskSecret(s.apiKey) };
  }

  @Put('sonarr')
  @ApiOperation({ summary: 'Update Sonarr connection settings' })
  @ApiOkResponse({ type: ArrSettingsDto })
  async putSonarr(@Body() dto: ArrSettingsDto) {
    const current = await this.settings.get('sonarr');
    const saved = { ...dto, apiKey: unmaskSecret(dto.apiKey, current.apiKey) };
    await this.settings.set('sonarr', saved);
    await this.activity.log('settings.updated', 'Sonarr settings updated');
    return { ...saved, apiKey: maskSecret(saved.apiKey) };
  }

  @Get('maintenance')
  @ApiOperation({
    summary: 'Get maintenance settings (per-source appdata paths)',
  })
  @ApiOkResponse({ type: MaintenanceSettingsDto })
  getMaintenance() {
    return this.settings.get('maintenance');
  }

  @Put('maintenance')
  @ApiOperation({ summary: 'Update maintenance settings' })
  @ApiOkResponse({ type: MaintenanceSettingsDto })
  async putMaintenance(@Body() dto: MaintenanceSettingsDto) {
    await this.settings.set('maintenance', dto);
    await this.activity.log('settings.updated', 'Maintenance settings updated');
    return dto;
  }

  @Get('ai')
  @ApiOperation({ summary: 'Get local AI advisor settings' })
  @ApiOkResponse({ type: AiSettingsDto })
  getAi() {
    return this.settings.get('ai');
  }

  @Put('ai')
  @ApiOperation({ summary: 'Update local AI advisor settings' })
  @ApiOkResponse({ type: AiSettingsDto })
  async putAi(@Body() dto: AiSettingsDto) {
    await this.settings.set('ai', dto);
    await this.activity.log('settings.updated', 'AI advisor settings updated');
    return dto;
  }

  @Get('security')
  @ApiOperation({ summary: 'Get security settings' })
  @ApiOkResponse({ type: SecuritySettingsDto })
  async getSecurity() {
    const s = await this.settings.get('security');
    return { apiKey: s.apiKey ? SECRET_MASK : null };
  }

  @Put('security')
  @ApiOperation({ summary: 'Update security settings' })
  @ApiOkResponse({ type: SecuritySettingsDto })
  async putSecurity(@Body() dto: SecuritySettingsDto) {
    const current = await this.settings.get('security');
    const apiKey =
      dto.apiKey === SECRET_MASK ? current.apiKey : dto.apiKey || null;
    await this.settings.set('security', { apiKey });
    await this.activity.log('settings.updated', 'Security settings updated');
    return { apiKey: apiKey ? SECRET_MASK : null };
  }
}
