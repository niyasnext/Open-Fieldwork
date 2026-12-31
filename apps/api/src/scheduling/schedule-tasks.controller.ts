import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { AuthRequest } from '../auth/auth.module';
import { office } from '../common/access';
import { PrismaService } from '../common/prisma';
import { pageHeaders, parse } from '../common/validation';
import { crewAssignmentFilter } from '../teams/crew-assignments';
import {
  clientTaskQuery,
  clientTasks,
  createTasks,
  deleteTask,
  deleteTaskInput,
  listTasks,
  setTaskDone,
  taskInput,
  taskListQuery,
  taskPatch,
  updateTask,
} from './schedule-tasks';

/** Schedule tasks; the rules are in schedule-tasks.ts. */
@ApiTags('Schedule tasks')
@Controller()
export class ScheduleTasksController {
  constructor(private readonly db: PrismaService) {}

  private timeZone(companyId: string) {
    return this.db.company
      .findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true } })
      .then((company) => company.timeZone);
  }

  @Get('schedule-tasks') async list(
    @Req() req: AuthRequest,
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const input = parse(taskListQuery, query);
    const { total, tasks } = await this.db.serial(async (tx) =>
      listTasks(tx, req.actor, input, await crewAssignmentFilter(tx, req.actor, input.crewId)),
    );
    pageHeaders(res, total, input);
    return tasks;
  }

  /** A client's tasks, for the office (field users work from their schedule, as with the client's visits). */
  @Get('clients/:id/schedule-tasks') async forClient(
    @Req() req: AuthRequest,
    @Param('id') clientId: string,
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    office(req.actor);
    const input = parse(clientTaskQuery, query);
    const { total, tasks } = await this.db.serial(async (tx) => clientTasks(tx, req.actor, clientId, input));
    pageHeaders(res, total, input);
    return tasks;
  }

  @Post('schedule-tasks') async create(@Req() req: AuthRequest, @Body() body: unknown) {
    const input = parse(taskInput, body);
    const timeZone = await this.timeZone(req.actor.companyId);
    return this.db.serial((tx) => createTasks(tx, req.actor, input, timeZone));
  }

  @Patch('schedule-tasks/:id') async update(
    @Req() req: AuthRequest,
    @Param('id') taskId: string,
    @Body() body: unknown,
  ) {
    const input = parse(taskPatch, body);
    const timeZone = await this.timeZone(req.actor.companyId);
    return this.db.serial((tx) => updateTask(tx, req.actor, taskId, input, timeZone));
  }

  @Post('schedule-tasks/:id/complete') complete(@Req() req: AuthRequest, @Param('id') taskId: string) {
    return this.db.serial((tx) => setTaskDone(tx, req.actor, taskId, true));
  }

  @Post('schedule-tasks/:id/reopen') reopen(@Req() req: AuthRequest, @Param('id') taskId: string) {
    return this.db.serial((tx) => setTaskDone(tx, req.actor, taskId, false));
  }

  @Delete('schedule-tasks/:id') remove(@Req() req: AuthRequest, @Param('id') taskId: string, @Body() body: unknown) {
    const input = parse(deleteTaskInput, body ?? {});
    return this.db.serial((tx) => deleteTask(tx, req.actor, taskId, input.scope));
  }
}
