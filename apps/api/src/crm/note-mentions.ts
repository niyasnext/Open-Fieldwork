import { BadRequestException, Body, Controller, Get, Post, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import type { Actor } from '../common/access';
import { clientListOff, mayReadNotes } from '../common/permissions';
import { PrismaService } from '../common/prisma';
import { id, parse } from '../common/validation';
import { assignedClients } from './client-scope';
import type { NoteTarget } from './record-notes';

type Tx = Prisma.TransactionClient;
type Owner = { kind: NoteTarget; id: string };

/**
 * A note can @mention teammates or
 * @admins (every administrator). Only people who may read the note
 * can be mentioned: administrators, office users whose notes permission reads that kind of record, and field users on job
 * notes of jobs they are assigned to. Each person mentioned has the note in their mentions feed until they read it, and the
 * note shows who has read it. You are not notified of your own mention, the feed shows only notes you can still
 * read, and Open Fieldwork sends no push notice (no native app).
 */
const uniqueIds = z
  .array(id)
  .max(50)
  .refine((value) => new Set(value).size === value.length, 'Duplicate identifier');
export const mentionInput = { mentionUserIds: uniqueIds.optional(), mentionAdmins: z.boolean().optional() };

type Person = { id: string; name: string; role: string; permissions: unknown };
/** Who can read notes on this record: the people who can be mentioned on it. */
export async function readers(tx: Tx, companyId: string, owners: Owner[]) {
  const users: Person[] = await tx.user.findMany({
    where: { companyId, active: true },
    select: { id: true, name: true, role: true, permissions: true },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
  const jobIds = [...new Set(owners.filter((owner) => owner.kind === 'JOB').map((owner) => owner.id))];
  const assignments = jobIds.length
    ? await tx.visitAssignment.findMany({
        where: { visit: { companyId, jobId: { in: jobIds } } },
        select: { userId: true, visit: { select: { jobId: true } } },
      })
    : [];
  const assigned = new Set(assignments.map((row) => `${row.visit.jobId}:${row.userId}`));
  // Office users without the client list read the notes of the clients they reach.
  const clientIds = owners.filter((owner) => owner.kind === 'CLIENT').map((owner) => owner.id);
  const reached = new Set<string>();
  for (const user of clientIds.length ? users.filter(clientListOff) : [])
    for (const client of await tx.client.findMany({
      where: { companyId, id: { in: clientIds }, ...assignedClients(user.id) },
      select: { id: true },
    }))
      reached.add(`${client.id}:${user.id}`);
  return (owner: Owner) =>
    users.filter(
      (user) =>
        user.role === 'ADMIN' ||
        (user.role === 'OFFICE' &&
          mayReadNotes(user, owner.kind) &&
          (owner.kind !== 'CLIENT' || !clientListOff(user) || reached.has(`${owner.id}:${user.id}`))) ||
        (user.role === 'FIELD' && owner.kind === 'JOB' && assigned.has(`${owner.id}:${user.id}`)),
    );
}
export async function mentionable(tx: Tx, companyId: string, owner: Owner) {
  return (await readers(tx, companyId, [owner]))(owner).map((user) => ({
    id: user.id,
    name: user.name,
    role: user.role,
  }));
}

/** Records the mentions given with a new or changed note; returns how many people were newly mentioned. */
export async function addMentions(
  tx: Tx,
  actor: Actor,
  noteId: string,
  owner: Owner,
  input: { mentionUserIds?: string[]; mentionAdmins?: boolean },
) {
  if (!input.mentionUserIds?.length && !input.mentionAdmins) return 0;
  const people = await mentionable(tx, actor.companyId, owner);
  const allowed = new Set(people.map((person) => person.id));
  const refused = (input.mentionUserIds ?? []).filter((userId) => !allowed.has(userId));
  if (refused.length)
    throw new BadRequestException({
      message: "Only teammates who can see this record's notes can be mentioned",
      userIds: refused,
    });
  const direct = input.mentionUserIds ?? [];
  const admins = input.mentionAdmins
    ? people.filter((person) => person.role === 'ADMIN' && !direct.includes(person.id)).map((person) => person.id)
    : [];
  const rows = [
    ...direct.map((userId) => ({ userId, viaAdmins: false })),
    ...admins.map((userId) => ({ userId, viaAdmins: true })),
  ].filter((row) => row.userId !== actor.id);
  if (!rows.length) return 0;
  const result = await tx.noteMention.createMany({
    data: rows.map((row) => ({ companyId: actor.companyId, noteId, mentionedById: actor.id, ...row })),
    skipDuplicates: true,
  });
  return result.count;
}

/** Read receipts for these notes: who was mentioned and whether they have read it, by note. */
export async function noteMentions(tx: Tx, companyId: string, noteIds: string[]) {
  const rows = noteIds.length
    ? await tx.noteMention.findMany({
        where: { companyId, noteId: { in: noteIds } },
        select: { noteId: true, userId: true, viaAdmins: true, readAt: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      })
    : [];
  const people = await tx.user.findMany({
    where: { companyId, id: { in: [...new Set(rows.map((row) => row.userId))] } },
    select: { id: true, name: true },
  });
  const name = new Map(people.map((person) => [person.id, person.name]));
  const byNote = new Map<string, { userId: string; name: string; viaAdmins: boolean; readAt: Date | null }[]>();
  for (const row of rows)
    byNote.set(row.noteId, [
      ...(byNote.get(row.noteId) ?? []),
      { userId: row.userId, name: name.get(row.userId) ?? '', viaAdmins: row.viaAdmins, readAt: row.readAt },
    ]);
  return byNote;
}
export async function withMentions<T extends { id: string }>(tx: Tx, companyId: string, notes: T[]) {
  const mentions = await noteMentions(
    tx,
    companyId,
    notes.map((note) => note.id),
  );
  return notes.map((note) => ({ ...note, mentions: mentions.get(note.id) ?? [] }));
}

const ownerOf = (note: {
  jobId: string | null;
  clientId: string | null;
  requestId: string | null;
  quoteId: string | null;
  invoiceId: string | null;
}): Owner =>
  note.jobId
    ? { kind: 'JOB', id: note.jobId }
    : note.requestId
      ? { kind: 'REQUEST', id: note.requestId }
      : note.quoteId
        ? { kind: 'QUOTE', id: note.quoteId }
        : note.invoiceId
          ? { kind: 'INVOICE', id: note.invoiceId }
          : { kind: 'CLIENT', id: note.clientId! };

export const feedQuery = z.object({ status: z.enum(['UNREAD', 'ALL']).default('ALL') }).strict();
const readInput = z
  .object({ ids: uniqueIds.optional(), all: z.literal(true).optional() })
  .strict()
  .refine((value) => !!value.ids?.length !== !!value.all, 'Give the mentions or all');

@ApiTags('Notes')
@Controller('mentions')
export class MentionsController {
  constructor(private readonly db: PrismaService) {}

  /** The caller's mentions feed (newest first, at most 50): notes they were mentioned in and can still read, and the unread count. */
  @Get() feed(@Req() req: AuthRequest, @Query() query: unknown) {
    const input = parse(feedQuery, query);
    const { companyId, id: userId } = req.actor;
    return this.db.$transaction(async (tx) => {
      const rows = await tx.noteMention.findMany({
        where: { companyId, userId, ...(input.status === 'UNREAD' ? { readAt: null } : {}) },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 200,
      });
      const notes = await tx.note.findMany({
        where: { companyId, id: { in: rows.map((row) => row.noteId) }, deletedAt: null },
        select: {
          id: true,
          body: true,
          jobId: true,
          clientId: true,
          requestId: true,
          quoteId: true,
          invoiceId: true,
          client: { select: { name: true } },
          job: { select: { number: true, title: true, client: { select: { name: true } } } },
          request: { select: { title: true, client: { select: { name: true } } } },
          quote: { select: { number: true, client: { select: { name: true } } } },
          invoice: { select: { number: true, client: { select: { name: true } } } },
        },
      });
      const byId = new Map(notes.map((note) => [note.id, note]));
      const canRead = await readers(tx, companyId, notes.map(ownerOf));
      const visible = rows.filter((row) => {
        const note = byId.get(row.noteId);
        return !!note && canRead(ownerOf(note)).some((user) => user.id === userId);
      });
      const mentioners = await tx.user.findMany({
        where: { companyId, id: { in: [...new Set(visible.map((row) => row.mentionedById))] } },
        select: { id: true, name: true },
      });
      const named = new Map(mentioners.map((person) => [person.id, person.name]));
      const items = visible.slice(0, 50).map((row) => {
        const note = byId.get(row.noteId)!,
          owner = ownerOf(note);
        const clientName =
          note.client?.name ??
          note.job?.client.name ??
          note.request?.client.name ??
          note.quote?.client.name ??
          note.invoice?.client.name ??
          null;
        const label =
          owner.kind === 'JOB'
            ? `Job #${note.job!.number}`
            : owner.kind === 'QUOTE'
              ? `Quote #${note.quote!.number}`
              : owner.kind === 'INVOICE'
                ? `Invoice #${note.invoice!.number}`
                : owner.kind === 'REQUEST'
                  ? `Request “${note.request!.title}”`
                  : 'Client';
        return {
          id: row.id,
          noteId: row.noteId,
          createdAt: row.createdAt,
          readAt: row.readAt,
          viaAdmins: row.viaAdmins,
          mentionedBy: named.get(row.mentionedById) ?? null,
          preview: note.body.length > 200 ? `${note.body.slice(0, 199)}…` : note.body,
          record: { kind: owner.kind, id: owner.id, label, clientName },
        };
      });
      return { unread: visible.filter((row) => !row.readAt).length, items };
    });
  }

  /** Marks the caller's mentions read (`ids`, or `all`); someone else's mention is not touched. */
  @Post('read') read(@Req() req: AuthRequest, @Body() body: unknown) {
    const input = parse(readInput, body);
    const { companyId, id: userId } = req.actor;
    return this.db.serial(async (tx) => {
      const result = await tx.noteMention.updateMany({
        where: { companyId, userId, readAt: null, ...(input.ids ? { id: { in: input.ids } } : {}) },
        data: { readAt: new Date() },
      });
      return { read: result.count };
    });
  }
}
