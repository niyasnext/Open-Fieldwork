import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { clientListOff } from '../common/permissions';

type Tx = Prisma.TransactionClient;
type ActorLike = { id: string; role: string; companyId: string; permissions?: unknown };

/**
 * Clients and Properties: every client level applies "for their assigned jobs", and "Show clients on their menu"
 * gives "the client list". An office user with clients off the menu reaches the clients of work assigned to them
 * only: a visit of one of the client's jobs, or the assessment of one of the client's requests.
 */
export const assignedClients = (userId: string): Prisma.ClientWhereInput => ({
  OR: [
    { jobs: { some: { visits: { some: { assignments: { some: { userId } } } } } } },
    { requests: { some: { assessment: { is: { assignments: { some: { userId } } } } } } },
  ],
});
/** The same clients in SQL, for a query aliasing "Client" as c. */
export const assignedClientsSql = (
  userId: string,
) => Prisma.sql`(c.id IN (SELECT j."clientId" FROM "Job" j JOIN "Visit" v ON v."jobId" = j.id JOIN "VisitAssignment" va ON va."visitId" = v.id WHERE va."userId" = ${userId})
  OR c.id IN (SELECT r."clientId" FROM "ServiceRequest" r JOIN "RequestAssessment" ra ON ra."requestId" = r.id JOIN "AssessmentAssignment" aa ON aa."assessmentId" = ra.id WHERE aa."userId" = ${userId}))`;

/**
 * The client list's own features: reports that list the client base, bulk actions, imports and creating a client
 * (Open Fieldwork creates clients from the client list only, and a client nobody is assigned to would be
 * unreachable).
 */
const clientListRoutes =
  /^\/(reports\/(clients|client-contacts|properties|client-reengagement|client-balances|client-communications|lead-sources)|clients\/bulk|client-imports|client-exports|clients\/[^/]+\/merge(-preview)?)(\/|$)/;

/** Whether a person reaches this client: every client, or with the client list off the clients of their assigned work. */
export async function reachesClient(tx: Tx, actor: ActorLike, clientId: string) {
  if (!clientListOff(actor)) return true;
  return !!(await tx.client.count({
    where: { id: clientId, companyId: actor.companyId, ...assignedClients(actor.id) },
  }));
}
/** 404 for a client the person does not reach: its page, notes, files and custom fields. */
export async function requireReachableClient(
  tx: Tx,
  actor: ActorLike,
  clientId: string | null,
  message = 'Client not found',
) {
  if (clientId && !(await reachesClient(tx, actor, clientId))) throw new NotFoundException(message);
}
/** The same for a client's property. */
export async function requireReachableProperty(
  tx: Tx,
  actor: ActorLike,
  propertyId: string,
  message = 'Property not found',
) {
  if (!clientListOff(actor)) return;
  const property = await tx.property.findFirst({
    where: { id: propertyId, companyId: actor.companyId },
    select: { clientId: true },
  });
  if (!property) throw new NotFoundException(message);
  await requireReachableClient(tx, actor, property.clientId, message);
}

/** Checked by the auth guard: a client or property outside the user's assigned work is 404; the client list's features are 403. */
export async function requireClientRoute(
  tx: Tx,
  actor: ActorLike,
  method: string,
  route: string,
  recordId: string | null,
) {
  if (!clientListOff(actor)) return;
  if (clientListRoutes.test(route) || (method === 'POST' && route === '/clients'))
    throw new ForbiddenException('Show clients on the menu permission required');
  if (recordId === null) return;
  if (/^\/clients\//.test(route)) await requireReachableClient(tx, actor, recordId);
  if (/^\/properties\//.test(route)) await requireReachableProperty(tx, actor, recordId);
}
