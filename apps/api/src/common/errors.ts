import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Response } from 'express';
/**
 * What a database error that no code handled tells the caller. Two of them are about load, not about the request: no
 * connection became free in time (P2024), and a transaction could not start or finish in time (P2028).
 */
export function databaseAnswer(code: string): { status: number; message: string } {
  if (code === 'P2025') return { status: 404, message: 'Record not found' };
  if (code === 'P2002') return { status: 409, message: 'A record with this identifier already exists' };
  if (code === 'P2034') return { status: 409, message: 'Concurrent update; retry the request' };
  if (code === 'P2024' || code === 'P2028')
    return { status: 503, message: 'The server is busy. Please try again in a moment.' };
  return { status: 400, message: 'Invalid record relationship' };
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
      const { status, message } = databaseAnswer(error.code);
      if (status === 503) this.logger.warn(error.message);
      res.status(status).json({ message });
      return;
    }
    this.logger.error(error instanceof Error ? error.stack : String(error));
    res.status(500).json({ message: 'Unexpected server error' });
  }
}
