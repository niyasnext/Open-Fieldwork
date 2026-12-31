import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import type { Server } from 'node:http';

/** Docker ends a container 10 seconds after asking it to stop; what is still running then would be cut off anyway. */
const graceMs = 8_000;

/**
 * After a stop signal Nest finishes the background work, closes the server and waits for its connections. The web app
 * keeps its connections open for the next request, so from then on every answer closes its connection and idle ones are
 * closed; whatever is not finished in time is given up. Returns the middleware that goes before all routes.
 */
export function stopInTime(server: Server) {
  let stopping = false;
  const stop = () => {
    stopping = true;
    setInterval(() => server.closeIdleConnections(), 250).unref();
    setTimeout(() => {
      new Logger('Shutdown').warn('Requests or background work did not finish in time and were stopped');
      process.exit(1);
    }, graceMs).unref();
  };
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, stop);
  return (_req: Request, res: Response, next: NextFunction) => {
    if (stopping) res.setHeader('Connection', 'close');
    next();
  };
}
