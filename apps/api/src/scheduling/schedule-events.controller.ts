import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { Response } from 'express';
import { AuthRequest } from '../auth/auth.module';
import { PrismaService } from '../common/prisma';
import { pageHeaders, parse } from '../common/validation';
import {
  createEvent,
  deleteEvent,
  eventInput,
  eventListQuery,
  eventPatch,
  eventSelect,
  updateEvent,
} from './schedule-events';

/** Events for the whole team; the rules are in schedule-events.ts. */
@ApiTags('Schedule events')
@Controller('schedule-events')
export class ScheduleEventsController {
  constructor(private readonly db: PrismaService) {}
  private timeZone(companyId: string) {
    return this.db.company
      .findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true } })
      .then((company) => company.timeZone);
  }

  /** Everyone's schedule shows every event (they are for the whole team). */
  @Get() async list(@Req() req: AuthRequest, @Query() query: unknown, @Res({ passthrough: true }) res: Response) {
    const input = parse(eventListQuery, query);
    const where: Prisma.ScheduleEventWhereInput = {
      companyId: req.actor.companyId,
      startAt: { lt: new Date(input.to) },
      endAt: { gt: new Date(input.from) },
    };
    const [total, events] = await Promise.all([
      this.db.scheduleEvent.count({ where }),
      this.db.scheduleEvent.findMany({
        where,
        select: eventSelect,
        orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
        skip: input.offset,
        take: input.limit,
      }),
    ]);
    pageHeaders(res, total, input);
    return events;
  }
  @Post() async create(@Req() req: AuthRequest, @Body() body: unknown) {
    const input = parse(eventInput, body);
    const timeZone = await this.timeZone(req.actor.companyId);
    return this.db.serial((tx) => createEvent(tx, req.actor, input, timeZone));
  }
  @Patch(':id') async update(@Req() req: AuthRequest, @Param('id') eventId: string, @Body() body: unknown) {
    const input = parse(eventPatch, body);
    const timeZone = await this.timeZone(req.actor.companyId);
    return this.db.serial((tx) => updateEvent(tx, req.actor, eventId, input, timeZone));
  }
  @Delete(':id') remove(@Req() req: AuthRequest, @Param('id') eventId: string) {
    return this.db.serial((tx) => deleteEvent(tx, req.actor, eventId));
  }
}
