import { BadRequestException, Body, Controller, Get, Logger, Param, Post, Res, StreamableFile } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { applyJobExclusions, dedupKeyForJob, exclusionSpecFromInput } from '@ever-jobs/common';
import { ScraperInputDto } from '@ever-jobs/models';
import { LinkedInService } from '@ever-jobs/source-linkedin';
import { DEFAULT_MAX_RESULTS_WANTED } from '../config/search-config';
import { clampResultsWanted, dropCallerCaCert, normalizeSearchInput } from './search-input';
import { NDJSON_CONTENT_TYPE, NdjsonWriter } from './ndjson-writer';

@Controller('api/jobs/linkedin')
export class LinkedInController {
  private readonly logger = new Logger(LinkedInController.name);

  constructor(private readonly linkedin: LinkedInService, private readonly config: ConfigService) {}

  @Get('details/:id')
  details(@Param('id') id: string) {
    if (!/^[0-9]{1,24}$/.test(id)) throw new BadRequestException('Expected numeric LinkedIn id');
    return this.linkedin.fetchDetail(id);
  }

  @Post('cards')
  cards(@Body() input: ScraperInputDto, @Res({ passthrough: true }) res: Response) {
    normalizeSearchInput(input);
    dropCallerCaCert(input, false, this.logger);
    clampResultsWanted(input, this.config.get<number>('search.maxResultsWanted', DEFAULT_MAX_RESULTS_WANTED));
    const exclusions = exclusionSpecFromInput(input);
    const writer = new NdjsonWriter();
    res.once('close', () => writer.abort());
    void this.linkedin.streamCards(input, async (job) => {
      if (writer.isClosed) return false;
      if (!applyJobExclusions([job], exclusions).kept.length) return true;
      return writer.writeJob({ ...job, dedupKey: dedupKeyForJob(job) });
    }).then((diagnostics) => writer.write({ type: 'end', diagnostics }))
      .catch((error: unknown) => {
        this.logger.error(String(error));
        writer.writeNow({ type: 'error', message: 'LinkedIn discovery failed' });
      }).finally(() => writer.end());
    return new StreamableFile(writer.stream, { type: NDJSON_CONTENT_TYPE });
  }
}
