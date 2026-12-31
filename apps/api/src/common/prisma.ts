import { Global, Injectable, Module, OnApplicationShutdown, OnModuleInit, ConflictException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
/** How often `serial` runs a transaction that conflicts with others before it answers 409. */
export const serialAttempts = 6;
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnApplicationShutdown {
  async onModuleInit() {
    await this.$connect();
  }
  // The last step of stopping: background work and open requests still need the database until the server has closed.
  async onApplicationShutdown() {
    await this.$disconnect();
  }
  /**
   * A serializable transaction retried on conflicts; 10 s unless a longer timeout is given. A short random pause that
   * grows with each attempt lets requests that arrived together finish one after another.
   */
  async serial<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>, options: { timeout?: number } = {}): Promise<T> {
    for (let attempt = 0; attempt < serialAttempts; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, Math.random() * 10 * 2 ** attempt));
      try {
        return await this.$transaction(fn, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          timeout: options.timeout ?? 10000,
        });
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          (error.code === 'P2034' ||
            error.code === 'P2002' ||
            (error.code === 'P2010' && ['40001', '40P01'].includes(String(error.meta?.code))))
        ) {
          // An identifier that is really taken stays taken, so it gets fewer attempts and a quick answer.
          if (error.code === 'P2002' && attempt === 3) throw error;
          if (attempt === serialAttempts - 1) {
            throw new ConflictException('Concurrent update; retry the request');
          }
          continue;
        }
        throw error;
      }
    }
    throw new ConflictException('Concurrent update');
  }
}
/** An audit entry; a null actor id records an automatic action (an online booking, a scheduled check). */
export async function record(
  tx: Prisma.TransactionClient,
  user: { id: string | null; companyId: string },
  action: string,
  entityType: string,
  entityId: string,
  metadata?: Prisma.InputJsonObject,
) {
  await tx.auditLog.create({
    data: {
      companyId: user.companyId,
      actorId: user.id,
      action,
      entityType,
      entityId,
      metadata,
    },
  });
}
export async function enqueue(
  tx: Prisma.TransactionClient,
  companyId: string,
  type: string,
  payload: Prisma.InputJsonObject,
) {
  return tx.outboxEvent.create({ data: { companyId, type, payload } });
}
@Global()
@Module({ providers: [PrismaService], exports: [PrismaService] })
export class DatabaseModule {}
