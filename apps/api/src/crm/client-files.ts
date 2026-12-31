import { Prisma } from '@prisma/client';
import { mayReadNotes, viewsArea, type NoteKind } from '../common/permissions';

/**
 * Every file that belongs to a client in one read-only gallery. Open Fieldwork has files on the client itself, files
 * on the client's jobs, and images answering checklists on the client's jobs, visits and request assessments; a
 * checklist image counts only while the form's latest saved answers use it (an image replaced before saving is not
 * the client's file). Signatures are not files. Files on the notes of the client, its requests, quotes, jobs and
 * invoices are the client's too, while the note is not deleted.
 */
export const FILE_PAGE = 500;

export type ClientFileRow = {
  kind: 'ATTACHMENT' | 'CHECKLIST_IMAGE';
  id: string;
  fileName: string;
  contentType: string;
  size: number;
  addedAt: Date;
  addedById: string;
  sourceKind: 'CLIENT' | 'JOB' | 'REQUEST' | 'QUOTE' | 'INVOICE';
  sourceId: string | null;
  number: number | null;
  title: string | null;
  propertyId: string | null;
  formName: string | null;
  /** The note the file is attached to. */
  noteId: string | null;
};

type Actor = { role: string; companyId: string; permissions?: unknown };
/** The records whose own files, and whose notes' files, this person may open (as GET /attachments/:id/download decides). */
function openFiles(actor: Actor) {
  const jobs = viewsArea(actor, 'jobs');
  const own = ['CLIENT', ...(jobs ? ['JOB'] : []), ...(viewsArea(actor, 'requests') ? ['REQUEST'] : [])];
  const notes = (['CLIENT', 'REQUEST', 'QUOTE', 'JOB', 'INVOICE'] satisfies NoteKind[]).filter(
    (kind) => mayReadNotes(actor, kind) && (kind !== 'JOB' || jobs),
  );
  return { own, notes };
}

/** The client's files the person may open, newest first. */
export function clientFilesSql(actor: Actor, clientId: string, limit: number) {
  const companyId = actor.companyId,
    { own, notes } = openFiles(actor);
  return Prisma.sql`
    SELECT f.* FROM (
      SELECT 'ATTACHMENT'::text AS kind, a.id, a."fileName", a."contentType", a.size, COALESCE(a."completedAt", a."createdAt") AS "addedAt", a."uploadedById" AS "addedById",
        'CLIENT'::text AS "sourceKind", NULL::text AS "sourceId", NULL::int AS number, NULL::text AS title, NULL::text AS "propertyId", NULL::text AS "formName", NULL::text AS "noteId"
      -- Removed files are hidden (kept for the record).
      FROM "Attachment" a WHERE a."companyId" = ${companyId} AND a."clientId" = ${clientId} AND a.status = 'READY' AND a."removedAt" IS NULL
      UNION ALL
      SELECT 'ATTACHMENT', a.id, a."fileName", a."contentType", a.size, COALESCE(a."completedAt", a."createdAt"), a."uploadedById", 'JOB', j.id, j.number, j.title, j."propertyId", NULL, NULL
      FROM "Attachment" a JOIN "Job" j ON j.id = a."jobId"
      WHERE a."companyId" = ${companyId} AND j."companyId" = ${companyId} AND j."clientId" = ${clientId} AND a.status = 'READY' AND a."removedAt" IS NULL
      UNION ALL
      SELECT 'CHECKLIST_IMAGE', ca.id, ca."fileName", ca."contentType", ca.size, COALESCE(ca."completedAt", ca."createdAt"), ca."uploadedById",
        CASE WHEN j.id IS NULL THEN 'REQUEST' ELSE 'JOB' END, COALESCE(j.id, r.id), j.number, COALESCE(j.title, r.title), COALESCE(j."propertyId", r."propertyId"), tr.name, NULL
      FROM "ChecklistAsset" ca
        JOIN "ChecklistInstance" ci ON ci.id = ca."instanceId"
        JOIN "ChecklistTemplateRevision" tr ON tr.id = ci."templateRevisionId"
        LEFT JOIN "Visit" v ON v.id = ci."visitId" LEFT JOIN "Job" j ON j.id = COALESCE(ci."jobId", v."jobId")
        LEFT JOIN "RequestAssessment" ra ON ra.id = ci."assessmentId" LEFT JOIN "ServiceRequest" r ON r.id = ra."requestId"
        JOIN LATERAL (SELECT s.answers FROM "ChecklistSubmission" s WHERE s."instanceId" = ci.id ORDER BY s.version DESC LIMIT 1) latest ON true
      WHERE ca."companyId" = ${companyId} AND ci."companyId" = ${companyId} AND ca.kind = 'IMAGE' AND ca.status = 'READY'
        AND COALESCE(j."clientId", r."clientId") = ${clientId}
        AND (latest.answers -> ca."fieldId" -> 'assetIds') @> jsonb_build_array(ca.id)
      UNION ALL
      SELECT 'ATTACHMENT', a.id, a."fileName", a."contentType", a.size, COALESCE(a."completedAt", a."createdAt"), a."uploadedById",
        CASE WHEN n."clientId" IS NOT NULL THEN 'CLIENT' WHEN n."requestId" IS NOT NULL THEN 'REQUEST' WHEN n."quoteId" IS NOT NULL THEN 'QUOTE' WHEN n."jobId" IS NOT NULL THEN 'JOB' ELSE 'INVOICE' END,
        COALESCE(r.id, q.id, j.id, i.id), COALESCE(q.number, j.number, i.number), COALESCE(r.title, q.title, j.title, i.title), COALESCE(r."propertyId", q."propertyId", j."propertyId", i."propertyId"), NULL, n.id
      FROM "Attachment" a JOIN "Note" n ON n.id = a."noteId"
        LEFT JOIN "ServiceRequest" r ON r.id = n."requestId" LEFT JOIN "Quote" q ON q.id = n."quoteId"
        LEFT JOIN "Job" j ON j.id = n."jobId" LEFT JOIN "Invoice" i ON i.id = n."invoiceId"
      WHERE a."companyId" = ${companyId} AND n."companyId" = ${companyId} AND a.status = 'READY' AND a."removedAt" IS NULL AND n."deletedAt" IS NULL
        AND COALESCE(n."clientId", r."clientId", q."clientId", j."clientId", i."clientId") = ${clientId}
    ) f
    WHERE f."sourceKind" = ANY(CASE WHEN f."noteId" IS NULL THEN ${own}::text[] ELSE ${notes}::text[] END)
    ORDER BY f."addedAt" DESC, f.id DESC
    LIMIT ${limit}`;
}

type Person = { id: string; name: string };
type Place = { id: string; name: string; address: string; city: string | null; postalCode: string | null };
const placeLabel = (property: Place) =>
  [property.address, property.city, property.postalCode].filter(Boolean).join(', ');

/** One gallery entry: what it is, where it came from, where and by whom it was added, and how to open it. */
export function presentClientFile(row: ClientFileRow, people: Map<string, Person>, places: Map<string, Place>) {
  const property = row.propertyId ? places.get(row.propertyId) : undefined;
  return {
    id: row.id,
    kind: row.kind,
    fileName: row.fileName,
    contentType: row.contentType,
    size: Number(row.size),
    addedAt: row.addedAt,
    addedBy: people.get(row.addedById)?.name ?? null,
    source: {
      kind: row.sourceKind,
      id: row.sourceId,
      number: row.number,
      title: row.title,
      formName: row.formName,
      note: !!row.noteId,
    },
    property: property ? { id: property.id, name: property.name, address: placeLabel(property) } : null,
    downloadPath: row.kind === 'ATTACHMENT' ? `attachments/${row.id}/download` : `checklist-assets/${row.id}/download`,
  };
}
