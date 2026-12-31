import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Response } from 'express';
type DatabaseAnswer = { status: number; message: string };
/** The database cannot be reached, answers too late, closed the connection or accepts no more of them. */
const unreachableCodes = ['P1001', 'P1002', 'P1008', 'P1017', 'P2037'];
const unreachable: DatabaseAnswer = {
  status: 503,
  message: 'The server cannot reach its database. Please try again in a moment.',
};
/**
 * What a database error that no code handled tells the caller; undefined when the error is not one a request can cause.
 * A 503 is about the server, not about the request, and devices send their change again after one: the database is out
 * of reach, no connection became free in time (P2024), or a transaction could not start or finish in time (P2028).
 * `sqlState` is PostgreSQL's own code, which is all that a failed raw query (P2010) has.
 */
export function databaseAnswer(code: string, sqlState = ''): DatabaseAnswer | undefined {
  if (code === 'P2025') return { status: 404, message: 'Record not found' };
  if (code === 'P2002') return { status: 409, message: 'A record with this identifier already exists' };
  if (code === 'P2003') return { status: 400, message: 'Invalid record relationship' };
  if (code === 'P2034') return { status: 409, message: 'Concurrent update; retry the request' };
  if (code === 'P2024' || code === 'P2028')
    return { status: 503, message: 'The server is busy. Please try again in a moment.' };
  if (unreachableCodes.includes(code) || /^(08|57P)/.test(sqlState)) return unreachable;
  return undefined;
}
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('API');
  catch(error: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (error instanceof HttpException) {
      res
        .status(error.getStatus())
        .json(typeof error.getResponse() === 'string' ? { message: error.getResponse() } : error.getResponse());
      return;
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      const answer = databaseAnswer(error.code, error.code === 'P2010' ? String(error.meta?.code) : undefined);
      if (!answer) this.logger.error(`${error.code}: ${error.stack}`);
      else if (answer.status === 503) this.logger.warn(`${error.code}: ${error.message}`);
      const { status, message } = answer ?? { status: 400, message: 'Invalid record relationship' };
      res.status(status).json({ message });
      return;
    }
    this.logger.error(error instanceof Error ? error.stack : String(error));
    if (error instanceof Prisma.PrismaClientInitializationError || error instanceof Prisma.PrismaClientRustPanicError) {
      res.status(unreachable.status).json({ message: unreachable.message });
      return;
    }
    res.status(500).json({ message: 'Unexpected server error' });
  }
}
