import { addMentions, mentionable, mentionInput, withMentions } from './note-mentions';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { Actor, accessibleJob, office } from '../common/access';
import { mayAddNote, mayChangeNote, mayDeleteNote, mayReadNotes } from '../common/permissions';
import { PrismaService, record } from '../common/prisma';
import { id, parse } from '../common/validation';
import { reachesClient, requireReachableClient } from './client-scope';
import { fieldChanges } from './request-activity';

type Tx = Prisma.TransactionClient;

/**
 * Internal notes on clients, requests, quotes, jobs and invoices. A note is linked downstream by default, so it also
 * shows on the records that follow it: a client's notes on its requests, quotes, jobs and invoices; a request's on
 * the quote or job it became; a quote's on its job; and a job's on the invoices that bill it. Notes are internal:
 * clients never see them. Pinning is for client notes only. Editing keeps when and by whom; deleting hides the note
 * and keeps it for the record.
 */
export const noteTargets = ['CLIENT', 'REQUEST', 'QUOTE', 'JOB', 'INVOICE'] as const;
export type NoteTarget = (typeof noteTargets)[number];
const ownerField = {
  CLIENT: 'clientId',
  REQUEST: 'requestId',
  QUOTE: 'quoteId',
  JOB: 'jobId',
  INVOICE: 'invoiceId',
} as const satisfies Record<NoteTarget, string>;
export const NOTE_PAGE = 100;
/** At most this many files on one note. */
export const NOTE_FILE_LIMIT = 10;
/** "Linked to related": the later records a note on each record can show on, in order. */
export const downstreamOf: Record<NoteTarget, NoteTarget[]> = {
  CLIENT: ['REQUEST', 'QUOTE', 'JOB', 'INVOICE'],
  REQUEST: ['QUOTE', 'JOB', 'INVOICE'],
  QUOTE: ['JOB', 'INVOICE'],
  JOB: ['INVOICE'],
  INVOICE: [],
};
const placeNames: Record<NoteTarget, string> = {
  CLIENT: 'clients',
  REQUEST: 'requests',
  QUOTE: 'quotes',
  JOB: 'jobs',
  INVOICE: 'invoices',
};
const listed = (words: string[]) =>
  words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
/**
 * The places a note shows on: `linkedTo` when given, else every later record (`linked` true, the default) or none.
 * Places a record has no later step for are refused.
 */
export function linkTargets(
  kind: NoteTarget,
  linked: boolean | undefined,
  linkedTo: NoteTarget[] | undefined,
): NoteTarget[] {
  const allowed = downstreamOf[kind];
  if (linkedTo === undefined) return linked === false ? [] : allowed;
  const other = linkedTo.filter((place) => !allowed.includes(place));
  if (other.length)
    throw new BadRequestException(
      allowed.length
        ? `A ${kind.toLowerCase()} note can show on ${listed(allowed.map((place) => placeNames[place]))} only`
        : 'An invoice note shows on no other record',
    );
  const chosen = allowed.filter((place) => linkedTo.includes(place));
  if (linked !== undefined && linked !== chosen.length > 0)
    throw new BadRequestException(linked ? 'Choose where the note shows' : 'An unlinked note shows nowhere else');
  return chosen;
}
/** "Shown on related work", "Shown on quotes and jobs" or "Not shown on related work", for the activity record. */
export const describeLinks = (kind: NoteTarget, places: string[]) =>
  !places.length
    ? 'Not shown on related work'
    : places.length === downstreamOf[kind].length
      ? 'Shown on related work'
      : `Shown on ${listed(places.map((place) => placeNames[place as NoteTarget] ?? place))}`;

const body = z.string().trim().min(1, 'Write a note').max(10000, 'A note is at most 10,000 characters');
const targetQuery = z.object({ entityType: z.enum(noteTargets), entityId: id }).strict();
const places = z.array(z.enum(noteTargets)).max(4);
const createInput = z
  .object({
    entityType: z.enum(noteTargets),
    entityId: id,
    body,
    linked: z.boolean().optional(),
    linkedTo: places.optional(),
    ...mentionInput,
  })
  .strict();
const updateInput = z
  .object({
    body: body.optional(),
    linked: z.boolean().optional(),
    linkedTo: places.optional(),
    pinned: z.boolean().optional(),
    ...mentionInput,
  })
  .strict()
  .refine(
    (value) =>
      value.body !== undefined ||
      value.linked !== undefined ||
      value.linkedTo !== undefined ||
      value.pinned !== undefined ||
      !!value.mentionUserIds?.length ||
      !!value.mentionAdmins,
    'Nothing to change',
  );

export const noteSelect = {
  id: true,
  jobId: true,
  clientId: true,
  requestId: true,
  quoteId: true,
  invoiceId: true,
  authorId: true,
  body: true,
  linked: true,
  linkedTo: true,
  pinnedAt: true,
  editedAt: true,
  editedById: true,
  createdAt: true,
} as const;
type NoteRow = Prisma.NoteGetPayload<{ select: typeof noteSelect }>;
// A file chosen for a client email shows when it went out.
const noteFileSelect = {
  id: true,
  noteId: true,
  fileName: true,
  contentType: true,
  size: true,
  createdAt: true,
  sentToClientAt: true,
} as const;
type NoteFile = Omit<Prisma.AttachmentGetPayload<{ select: typeof noteFileSelect }>, 'noteId'>;
type Source = { kind: NoteTarget; id: string; number: number | null; title: string | null };

/** The record a note belongs to. */
export function noteOwner(note: Pick<NoteRow, 'jobId' | 'clientId' | 'requestId' | 'quoteId' | 'invoiceId'>): {
  kind: NoteTarget;
  id: string;
} {
  for (const kind of noteTargets) {
    const value = note[ownerField[kind]];
    if (value) return { kind, id: value };
  }
  throw new Error('A note has no record');
}

/** Pinned notes first (newest pin first), then newest first. */
export function orderNotes<T extends { pinnedAt: Date | null; createdAt: Date; id: string }>(notes: T[]) {
  return [...notes].sort(
    (a, b) =>
      (b.pinnedAt?.getTime() ?? -1) - (a.pinnedAt?.getTime() ?? -1) ||
      b.createdAt.getTime() - a.createdAt.getTime() ||
      a.id.localeCompare(b.id),
  );
}

/** The record must exist in the company, and a client be one the person can reach. */
async function recordOf(tx: Tx, actor: Actor, kind: NoteTarget, recordId: string) {
  const where = { id: recordId, companyId: actor.companyId };
  const found =
    kind === 'CLIENT'
      ? await tx.client.findFirst({ where, select: { id: true } })
      : kind === 'REQUEST'
        ? await tx.serviceRequest.findFirst({ where, select: { id: true } })
        : kind === 'QUOTE'
          ? await tx.quote.findFirst({ where, select: { id: true } })
          : kind === 'JOB'
            ? await tx.job.findFirst({ where, select: { id: true } })
            : await tx.invoice.findFirst({ where, select: { id: true } });
  if (!found) throw new NotFoundException('Record not found');
  if (kind === 'CLIENT') await requireReachableClient(tx, actor, recordId, 'Record not found');
}

/** The records whose linked notes show on this one: earlier steps of the same work. */
export async function upstreamRecords(
  tx: Tx,
  companyId: string,
  kind: NoteTarget,
  recordId: string,
): Promise<{ kind: NoteTarget; id: string }[]> {
  if (kind === 'CLIENT') return [];
  if (kind === 'REQUEST') {
    const request = await tx.serviceRequest.findFirstOrThrow({
      where: { id: recordId, companyId },
      select: { clientId: true },
    });
    return [{ kind: 'CLIENT', id: request.clientId }];
  }
  if (kind === 'QUOTE') {
    const quote = await tx.quote.findFirstOrThrow({ where: { id: recordId, companyId }, select: { clientId: true } });
    const requests = await tx.serviceRequest.findMany({
      where: { companyId, convertedQuoteId: recordId },
      select: { id: true },
    });
    return [
      { kind: 'CLIENT', id: quote.clientId },
      ...requests.map((request) => ({ kind: 'REQUEST' as const, id: request.id })),
    ];
  }
  let clientId: string, jobIds: string[];
  if (kind === 'JOB') {
    clientId = (await tx.job.findFirstOrThrow({ where: { id: recordId, companyId }, select: { clientId: true } }))
      .clientId;
    jobIds = [recordId];
  } else {
    // An invoice bills its own job or, for a combined invoice, several jobs.
    const invoice = await tx.invoice.findFirstOrThrow({
      where: { id: recordId, companyId },
      select: { clientId: true, jobId: true },
    });
    const billed = await tx.invoiceJob.findMany({ where: { companyId, invoiceId: recordId }, select: { jobId: true } });
    clientId = invoice.clientId;
    jobIds = [...new Set([...(invoice.jobId ? [invoice.jobId] : []), ...billed.map((row) => row.jobId)])];
  }
  const jobs = await tx.job.findMany({ where: { companyId, id: { in: jobIds } }, select: { id: true, quoteId: true } });
  const quoteIds = jobs.map((job) => job.quoteId).filter((value): value is string => !!value);
  const requests = await tx.serviceRequest.findMany({
    where: { companyId, OR: [{ convertedJobId: { in: jobIds } }, { convertedQuoteId: { in: quoteIds } }] },
    select: { id: true },
  });
  return [
    { kind: 'CLIENT', id: clientId },
    ...requests.map((request) => ({ kind: 'REQUEST' as const, id: request.id })),
    ...quoteIds.map((quoteId) => ({ kind: 'QUOTE' as const, id: quoteId })),
    ...(kind === 'INVOICE' ? jobs.map((job) => ({ kind: 'JOB' as const, id: job.id })) : []),
  ];
}

/** How a linked note's record is named: "Client", "Request “Hedges”", "Quote #12", "Job #4". */
async function sources(
  tx: Tx,
  companyId: string,
  records: { kind: NoteTarget; id: string }[],
): Promise<Map<string, Source>> {
  const ids = (kind: NoteTarget) => records.filter((row) => row.kind === kind).map((row) => row.id);
  const [requests, quotes, jobs] = await Promise.all([
    tx.serviceRequest.findMany({ where: { companyId, id: { in: ids('REQUEST') } }, select: { id: true, title: true } }),
    tx.quote.findMany({
      where: { companyId, id: { in: ids('QUOTE') } },
      select: { id: true, number: true, title: true },
    }),
    tx.job.findMany({ where: { companyId, id: { in: ids('JOB') } }, select: { id: true, number: true, title: true } }),
  ]);
  const result = new Map<string, Source>();
  for (const row of records.filter((record) => record.kind === 'CLIENT'))
    result.set(`CLIENT:${row.id}`, { kind: 'CLIENT', id: row.id, number: null, title: null });
  for (const row of requests)
    result.set(`REQUEST:${row.id}`, { kind: 'REQUEST', id: row.id, number: null, title: row.title });
  for (const row of quotes)
    result.set(`QUOTE:${row.id}`, { kind: 'QUOTE', id: row.id, number: row.number, title: row.title });
  for (const row of jobs)
    result.set(`JOB:${row.id}`, { kind: 'JOB', id: row.id, number: row.number, title: row.title });
  return result;
}

async function withPeople<T extends { authorId: string; editedById: string | null }>(
  tx: Tx,
  companyId: string,
  notes: T[],
) {
  const people = await tx.user.findMany({
    where: {
      companyId,
      id: { in: [...new Set(notes.flatMap((note) => [note.authorId, note.editedById ?? note.authorId]))] },
    },
    select: { id: true, name: true },
  });
  const name = (userId: string | null) =>
    userId ? (people.find((person) => person.id === userId)?.name ?? null) : null;
  return notes.map((note) => ({ ...note, author: name(note.authorId), editedBy: name(note.editedById) }));
}

/** Refusals for office users; administrators pass every check. */
const notesRefused = () => new ForbiddenException('Notes permission required');
function mustRead(actor: Actor, kind: NoteTarget) {
  if (actor.role === 'OFFICE' && !mayReadNotes(actor, kind)) throw notesRefused();
}
function mustAdd(actor: Actor, kind: NoteTarget) {
  if (actor.role === 'OFFICE' && !mayAddNote(actor, kind)) throw notesRefused();
}
function mustChange(actor: Actor, kind: NoteTarget, authorId: string) {
  if (actor.role === 'OFFICE' && !mayChangeNote(actor, kind, authorId)) throw notesRefused();
}
function mustDelete(actor: Actor, kind: NoteTarget, authorId: string) {
  if (actor.role === 'OFFICE' && !mayDeleteNote(actor, kind, authorId)) throw notesRefused();
}

/**
 * The notes shown on a record: its own (newest first, at most 100) and those linked to it from earlier records.
 * Callers check the record and the person's notes level for the record itself; linked notes are filtered by their own
 * record.
 */
export async function notesOn(tx: Tx, actor: Actor, kind: NoteTarget, recordId: string) {
  const companyId = actor.companyId;
  const own = await tx.note.findMany({
    where: { companyId, deletedAt: null, [ownerField[kind]]: recordId },
    select: noteSelect,
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    take: NOTE_PAGE,
  });
  const earlier = await upstreamRecords(tx, companyId, kind, recordId);
  // Notes on a client the person does not reach stay on that client.
  const client = earlier.find((row) => row.kind === 'CLIENT');
  const upstream =
    client && !(await reachesClient(tx, actor, client.id)) ? earlier.filter((row) => row !== client) : earlier;
  // "Linked to related": only notes that chose this kind of record.
  const linkedWhere = upstream.length
    ? {
        companyId,
        deletedAt: null,
        linkedTo: { has: kind },
        OR: upstream.map((row) => ({ [ownerField[row.kind]]: row.id })),
      }
    : null;
  // Linked notes come from earlier records; "jobs and visits only" leaves out those that are not job notes.
  const linked = (
    linkedWhere
      ? await tx.note.findMany({
          where: linkedWhere,
          select: noteSelect,
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
          take: NOTE_PAGE,
        })
      : []
  ).filter((note) => actor.role !== 'OFFICE' || mayReadNotes(actor, noteOwner(note).kind));
  return { own, linked };
}

/** The uploaded files of these notes, oldest first, by note. */
async function noteFiles(tx: Tx, companyId: string, noteIds: string[]) {
  const files = noteIds.length
    ? await tx.attachment.findMany({
        where: { companyId, noteId: { in: noteIds }, status: 'READY', removedAt: null },
        select: noteFileSelect,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      })
    : [];
  const byNote = new Map<string, NoteFile[]>();
  for (const { noteId, ...file } of files) if (noteId) byNote.set(noteId, [...(byNote.get(noteId) ?? []), file]);
  return byNote;
}
async function withFiles<T extends { id: string }>(tx: Tx, companyId: string, notes: T[]) {
  const files = await noteFiles(
    tx,
    companyId,
    notes.map((note) => note.id),
  );
  return notes.map((note) => ({ ...note, attachments: files.get(note.id) ?? [] }));
}

/**
 * Who may reach a note's file. Files follow their note: a job note's files follow the job's access (field users see
 * the files on their jobs' notes), other notes' files are for office users, and a deleted note's files are hidden
 * with it. Adding a file needs editing on the note's record, like editing the note.
 */
export async function noteFileAccess(tx: Tx, actor: Actor, noteId: string, edit: boolean) {
  const note = await tx.note.findFirst({
    where: { id: noteId, companyId: actor.companyId, deletedAt: null },
    select: noteSelect,
  });
  if (!note) throw new NotFoundException(edit ? 'Note not found' : 'Attachment not found');
  const owner = noteOwner(note);
  if (owner.kind === 'JOB') await accessibleJob(tx, actor, owner.id);
  if (owner.kind !== 'JOB' || edit) office(actor);
  mustRead(actor, owner.kind);
  if (edit) mustChange(actor, owner.kind, note.authorId);
  if (owner.kind === 'CLIENT')
    await requireReachableClient(tx, actor, owner.id, edit ? 'Note not found' : 'Attachment not found');
  return owner;
}

@ApiTags('Notes')
@Controller('notes')
export class NotesController {
  constructor(private readonly db: PrismaService) {}

  /** `?entityType=&entityId=`: the record's notes (pinned first, then newest) and the linked notes of earlier records. */
  @Get() async list(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    const input = parse(targetQuery, query);
    const companyId = req.actor.companyId;
    mustRead(req.actor, input.entityType);
    await recordOf(this.db, req.actor, input.entityType, input.entityId);
    const { own, linked } = await notesOn(this.db, req.actor, input.entityType, input.entityId);
    const named = await sources(this.db, companyId, linked.map(noteOwner));
    return {
      // Each note carries who was mentioned and who has read it.
      notes: await withMentions(
        this.db,
        companyId,
        await withFiles(this.db, companyId, await withPeople(this.db, companyId, orderNotes(own))),
      ),
      linked: (
        await withMentions(
          this.db,
          companyId,
          await withFiles(this.db, companyId, await withPeople(this.db, companyId, orderNotes(linked))),
        )
      ).map((note) => ({ ...note, source: named.get(`${noteOwner(note).kind}:${noteOwner(note).id}`) ?? null })),
    };
  }

  @Post() async create(@Req() req: AuthRequest, @Body() payload: unknown) {
    office(req.actor);
    const input = parse(createInput, payload);
    mustAdd(req.actor, input.entityType);
    return this.db.serial(async (tx) => {
      await recordOf(tx, req.actor, input.entityType, input.entityId);
      const linkedTo = linkTargets(input.entityType, input.linked, input.linkedTo);
      // Invoice notes show nowhere else; they keep the flag they were given.
      const linked = input.entityType === 'INVOICE' ? (input.linked ?? true) : linkedTo.length > 0;
      const note = await tx.note.create({
        data: {
          companyId: req.actor.companyId,
          [ownerField[input.entityType]]: input.entityId,
          authorId: req.actor.id,
          body: input.body,
          linked,
          linkedTo,
        },
        select: noteSelect,
      });
      // The request activity feed shows the note's text.
      const mentioned = await addMentions(
        tx,
        req.actor,
        note.id,
        { kind: input.entityType, id: input.entityId },
        input,
      );
      await record(tx, req.actor, 'note.created', 'note', note.id, {
        entityType: input.entityType,
        entityId: input.entityId,
        linked: note.linked,
        linkedTo: note.linkedTo,
        ...(mentioned ? { mentioned } : {}),
        changes: fieldChanges([['note', null, note.body]]),
      });
      return {
        ...(await withMentions(tx, req.actor.companyId, await withPeople(tx, req.actor.companyId, [note])))[0],
        attachments: [] as NoteFile[],
      };
    });
  }

  /** Change the text (recording when and by whom), where it is linked, or (client notes) whether it is pinned. */
  @Patch(':id') async update(@Req() req: AuthRequest, @Param('id') noteId: string, @Body() payload: unknown) {
    office(req.actor);
    const input = parse(updateInput, payload);
    return this.db.serial(async (tx) => {
      const note = await tx.note.findFirst({
        where: { id: noteId, companyId: req.actor.companyId, deletedAt: null },
        select: noteSelect,
      });
      if (!note) throw new NotFoundException('Note not found');
      const owner = noteOwner(note);
      if (owner.kind === 'CLIENT') await requireReachableClient(tx, req.actor, owner.id, 'Note not found');
      mustChange(req.actor, owner.kind, note.authorId);
      if (input.pinned !== undefined && owner.kind !== 'CLIENT')
        throw new BadRequestException('Only client notes can be pinned');
      const textChanged = input.body !== undefined && input.body !== note.body;
      const relinked = input.linked !== undefined || input.linkedTo !== undefined;
      const linkedTo = relinked
        ? linkTargets(owner.kind, input.linked, input.linkedTo)
        : (note.linkedTo as NoteTarget[]);
      const linked = owner.kind === 'INVOICE' ? (input.linked ?? note.linked) : linkedTo.length > 0;
      const updated = await tx.note.update({
        where: { id: noteId },
        data: {
          ...(textChanged ? { body: input.body, editedAt: new Date(), editedById: req.actor.id } : {}),
          ...(relinked ? { linked, linkedTo } : {}),
          ...(input.pinned !== undefined ? { pinnedAt: input.pinned ? (note.pinnedAt ?? new Date()) : null } : {}),
        },
        select: noteSelect,
      });
      // An edit can mention more teammates; earlier mentions stay.
      const mentioned = await addMentions(tx, req.actor, noteId, owner, input);
      await record(tx, req.actor, 'note.updated', 'note', noteId, {
        entityType: owner.kind,
        entityId: owner.id,
        ...(mentioned ? { mentioned } : {}),
        ...(textChanged ? { edited: true } : {}),
        ...(relinked ? { linked, linkedTo } : {}),
        ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
        changes: fieldChanges([
          ['note', note.body, updated.body],
          ['noteLinked', describeLinks(owner.kind, note.linkedTo), describeLinks(owner.kind, updated.linkedTo)],
          ['notePinned', note.pinnedAt ? 'Pinned' : 'Not pinned', updated.pinnedAt ? 'Pinned' : 'Not pinned'],
        ]),
      });
      return (
        await withMentions(
          tx,
          req.actor.companyId,
          await withFiles(tx, req.actor.companyId, await withPeople(tx, req.actor.companyId, [updated])),
        )
      )[0];
    });
  }

  /** `?entityType=&entityId=`: the teammates who can be mentioned on this record's notes, by name; not the person asking, since the author is never notified. */
  @Get('mentionable') async mentionableList(@Req() req: AuthRequest, @Query() query: unknown) {
    const input = parse(targetQuery, query);
    // Field users write job notes on their jobs, so they may look up who can be mentioned there.
    if (req.actor.role === 'FIELD') {
      if (input.entityType !== 'JOB') throw new ForbiddenException('Office permission required');
      await accessibleJob(this.db, req.actor, input.entityId);
    } else {
      mustRead(req.actor, input.entityType);
      await recordOf(this.db, req.actor, input.entityType, input.entityId);
    }
    const people = await this.db.$transaction((tx) =>
      mentionable(tx, req.actor.companyId, { kind: input.entityType, id: input.entityId }),
    );
    return people.filter((person) => person.id !== req.actor.id);
  }

  /**
   * Take a file off a note. Like a deleted note, the file is hidden everywhere (the note, linked notes, the client's
   * Files and media, downloads) and kept for the record; it cannot be put back. Needs editing on the note's record.
   */
  @Delete(':id/attachments/:fileId') async removeFile(
    @Req() req: AuthRequest,
    @Param('id') noteId: string,
    @Param('fileId') fileId: string,
  ) {
    office(req.actor);
    return this.db.serial(async (tx) => {
      const note = await tx.note.findFirst({
        where: { id: noteId, companyId: req.actor.companyId, deletedAt: null },
        select: noteSelect,
      });
      if (!note) throw new NotFoundException('Note not found');
      const owner = noteOwner(note);
      if (owner.kind === 'CLIENT') await requireReachableClient(tx, req.actor, owner.id, 'Note not found');
      mustChange(req.actor, owner.kind, note.authorId);
      const file = await tx.attachment.findFirst({
        where: { id: fileId, companyId: req.actor.companyId, noteId, status: 'READY' },
        select: { id: true, fileName: true, removedAt: true },
      });
      if (!file) throw new NotFoundException('File not found');
      if (file.removedAt) throw new ConflictException('This file was already removed');
      await tx.attachment.update({ where: { id: fileId }, data: { removedAt: new Date(), removedById: req.actor.id } });
      await record(tx, req.actor, 'note.file_removed', 'note', noteId, {
        entityType: owner.kind,
        entityId: owner.id,
        attachmentId: fileId,
        changes: fieldChanges([['noteFile', file.fileName, null]]),
      });
      return { ...(await withFiles(tx, req.actor.companyId, await withPeople(tx, req.actor.companyId, [note])))[0] };
    });
  }

  /** Hide a note; it is kept for the record and can no longer change. */
  @Delete(':id') async remove(@Req() req: AuthRequest, @Param('id') noteId: string) {
    office(req.actor);
    return this.db.serial(async (tx) => {
      const note = await tx.note.findFirst({
        where: { id: noteId, companyId: req.actor.companyId },
        select: { ...noteSelect, deletedAt: true },
      });
      if (!note) throw new NotFoundException('Note not found');
      if (note.deletedAt) throw new ConflictException('This note was already deleted');
      const owner = noteOwner(note);
      if (owner.kind === 'CLIENT') await requireReachableClient(tx, req.actor, owner.id, 'Note not found');
      mustDelete(req.actor, owner.kind, note.authorId);
      await tx.note.update({
        where: { id: noteId },
        data: { deletedAt: new Date(), deletedById: req.actor.id, pinnedAt: null },
      });
      await record(tx, req.actor, 'note.deleted', 'note', noteId, {
        entityType: owner.kind,
        entityId: owner.id,
        changes: fieldChanges([['note', note.body, null]]),
      });
      return { id: noteId, deleted: true };
    });
  }
}
