import {
  Body,
  Controller,
  Delete,
  Get,
  Logger,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Put,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { MediaSource } from '../database/entities/media-source.entity';
import { ProviderRegistry } from '../providers/provider-registry.service';
import { maskSecret, unmaskSecret } from '../settings/settings.service';
import {
  ConnectionTestResultDto,
  CreateSourceDto,
  ProviderTypeDto,
  RemoteLibraryDto,
  UpdateSourceDto,
} from './sources.dto';

@ApiTags('sources')
@Controller('sources')
export class SourcesController {
  private readonly logger = new Logger(SourcesController.name);

  constructor(
    @InjectRepository(MediaSource)
    private readonly repo: Repository<MediaSource>,
    private readonly registry: ProviderRegistry,
  ) {}

  @Get('provider-types')
  @ApiOperation({
    summary: 'List supported media server types and their capabilities',
  })
  @ApiOkResponse({ type: [ProviderTypeDto] })
  providerTypes(): ProviderTypeDto[] {
    return this.registry.list().map((p) => ({
      type: p.type,
      displayName: p.displayName,
      capabilities: { ...p.capabilities },
    }));
  }

  @Get()
  @ApiOperation({ summary: 'List configured media sources' })
  async list() {
    const all = await this.repo.find({ order: { id: 'ASC' } });
    return all.map((s) => this.redact(s));
  }

  @Post()
  @ApiOperation({ summary: 'Add a media source (Plex or Jellyfin server)' })
  async create(@Body() dto: CreateSourceDto) {
    this.registry.get(dto.type); // validates the type is registered
    this.logger.log(
      `Adding ${dto.type} source "${dto.name}" at ${dto.baseUrl}`,
    );
    const saved = await this.repo.save(
      this.repo.create({ excludedLibraryIds: [], enabled: true, ...dto }),
    );
    return this.redact(saved);
  }

  @Post('test')
  @ApiOperation({
    summary: 'Test a connection without saving',
    description:
      'Used by the add-source form to validate URL and token before the source exists.',
  })
  @ApiOkResponse({ type: ConnectionTestResultDto })
  testUnsaved(@Body() dto: CreateSourceDto): Promise<ConnectionTestResultDto> {
    const source = this.repo.create({
      excludedLibraryIds: [],
      enabled: true,
      ...dto,
    });
    return this.registry.get(dto.type).testConnection(source);
  }

  @Put(':id')
  @ApiOperation({ summary: 'Update a media source' })
  async update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateSourceDto,
  ) {
    const source = await this.mustFind(id);
    this.registry.get(dto.type);
    this.logger.log(
      `Updating source ${id} ("${source.name}") — enabled: ${dto.enabled}, url: ${dto.baseUrl}`,
    );
    const saved = await this.repo.save({
      ...source,
      ...dto,
      token: unmaskSecret(dto.token, source.token),
    });
    return this.redact(saved);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Remove a media source and its scan snapshots' })
  async remove(@Param('id', ParseIntPipe) id: number) {
    this.logger.log(`Removing media source ${id}`);
    await this.repo.delete(id);
    return { deleted: true };
  }

  @Post(':id/test')
  @ApiOperation({ summary: 'Test connectivity to a media source' })
  @ApiOkResponse({ type: ConnectionTestResultDto })
  async test(
    @Param('id', ParseIntPipe) id: number,
  ): Promise<ConnectionTestResultDto> {
    const source = await this.mustFind(id);
    const result = await this.registry.get(source.type).testConnection(source);
    this.logger.log(
      `Connection test for "${source.name}": ${result.ok ? 'OK' : `FAILED — ${result.message}`}`,
    );
    return result;
  }

  @Get(':id/libraries')
  @ApiOperation({
    summary: 'List libraries on a media source (for scan exclusions)',
  })
  @ApiOkResponse({ type: [RemoteLibraryDto] })
  async libraries(
    @Param('id', ParseIntPipe) id: number,
  ): Promise<RemoteLibraryDto[]> {
    const source = await this.mustFind(id);
    return this.registry.get(source.type).listLibraries(source);
  }

  private redact(source: MediaSource): MediaSource {
    return { ...source, token: maskSecret(source.token) };
  }

  private async mustFind(id: number): Promise<MediaSource> {
    const source = await this.repo.findOneBy({ id });
    if (!source) throw new NotFoundException(`Media source ${id} not found`);
    return source;
  }
}
