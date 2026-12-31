import { Prisma } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';

type Tx = Prisma.TransactionClient;

/** The refusal of an unknown link and of text that is no link at all; it says nothing about any company. */
export const unknownPortalLink = 'Portal link is invalid or expired. Ask the company for a new link.';
export const hashPortalToken = (token: string) => createHash('sha256').update(token).digest('hex');
export const portalWebOrigin = () =>
  (process.env.WEB_ORIGIN ?? 'http://localhost:3100').split(',')[0].replace(/\/$/, '');

/**
 * A fresh client hub link: earlier links stop working (one active link per client), and only the token's hash is
 * stored. Used when staff copy a link and when the login email is composed, so the raw token never sits in the
 * outbox.
 */
export async function rotatePortalLink(tx: Tx, companyId: string, clientId: string, expiresInHours = 168) {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + expiresInHours * 3_600_000);
  await tx.portalAccess.updateMany({
    where: { companyId, clientId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  const access = await tx.portalAccess.create({
    data: { companyId, clientId, tokenHash: hashPortalToken(token), expiresAt },
  });
  return { url: `${portalWebOrigin()}/portal#token=${token}`, expiresAt, accessId: access.id };
}
