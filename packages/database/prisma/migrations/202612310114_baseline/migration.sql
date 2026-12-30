-- The complete database schema of Open Fieldwork 0.1.0 in one migration.
--
-- It replaces the 113 migrations 202610150001_initial to 202610200113_email_feedback and was written by pg_dump from a
-- database that had run all of them. A new installation runs this file. A database that already has those migrations
-- does not: `pnpm db:migrate` marks this one as applied there (packages/database/migrate.mjs).
--
-- Like every migration, this file is never edited. A change to the schema is a new migration.

-- Enums

CREATE TYPE "BillingBasis" AS ENUM (
    'MANUAL',
    'PER_VISIT',
    'FIXED_PERIOD'
);

CREATE TYPE "InvoiceStatus" AS ENUM (
    'DRAFT',
    'ISSUED',
    'PARTIALLY_PAID',
    'PAID',
    'VOID',
    'BAD_DEBT'
);

CREATE TYPE "JobStatus" AS ENUM (
    'ACTIVE',
    'COMPLETED',
    'ARCHIVED'
);

CREATE TYPE "QuoteStatus" AS ENUM (
    'DRAFT',
    'AWAITING_RESPONSE',
    'CHANGES_REQUESTED',
    'APPROVED',
    'CONVERTED',
    'ARCHIVED'
);

CREATE TYPE "RequestStatus" AS ENUM (
    'NEW',
    'ASSESSMENT',
    'CONVERTED',
    'ARCHIVED',
    'ASSESSMENT_COMPLETED'
);

CREATE TYPE "Role" AS ENUM (
    'ADMIN',
    'OFFICE',
    'FIELD'
);

CREATE TYPE "TaxKind" AS ENUM (
    'RATE',
    'GROUP'
);

CREATE TYPE "TimeDisplayFormat" AS ENUM (
    'HOURS_MINUTES',
    'DECIMAL'
);

CREATE TYPE "TimeReviewStatus" AS ENUM (
    'UNAPPROVED',
    'APPROVED',
    'PAID'
);

CREATE TYPE "TimeSource" AS ENUM (
    'MANUAL',
    'TIMER'
);

CREATE TYPE "VisitStatus" AS ENUM (
    'SCHEDULED',
    'IN_PROGRESS',
    'COMPLETED',
    'CANCELLED'
);

-- Functions that the CHECK constraints of the tables call

CREATE FUNCTION fieldwork_client_emails_valid(emails jsonb) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    AS $_$
  SELECT jsonb_typeof(emails) = 'array' AND jsonb_array_length(emails) <= 10 AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(emails) AS item
    WHERE jsonb_typeof(item) <> 'object'
       OR (SELECT count(*) FROM jsonb_object_keys(item)) <> 2
       OR jsonb_typeof(item -> 'address') IS DISTINCT FROM 'string'
       OR length(item ->> 'address') NOT BETWEEN 3 AND 320
       OR (item ->> 'address') !~ '^[^@\s]+@[^@\s]+$'
       OR (item ->> 'type') IS NULL OR (item ->> 'type') NOT IN ('MAIN', 'WORK', 'PERSONAL', 'OTHER')
  )
$_$;

CREATE FUNCTION fieldwork_client_phones_valid(phones jsonb) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT jsonb_typeof(phones) = 'array' AND jsonb_array_length(phones) <= 10 AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(phones) AS item
    WHERE jsonb_typeof(item) <> 'object'
       OR (SELECT count(*) FROM jsonb_object_keys(item)) <> 3
       OR jsonb_typeof(item -> 'number') IS DISTINCT FROM 'string'
       OR length(item ->> 'number') NOT BETWEEN 1 AND 50
       OR item ->> 'number' <> btrim(item ->> 'number')
       OR (item ->> 'type') IS NULL OR (item ->> 'type') NOT IN ('MAIN', 'WORK', 'MOBILE', 'HOME', 'FAX', 'OTHER')
       OR jsonb_typeof(item -> 'receivesMessages') IS DISTINCT FROM 'boolean'
  )
$$;

CREATE FUNCTION fieldwork_business_hours_valid(hours jsonb) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    AS $_$
  SELECT jsonb_typeof(hours) = 'object'
    AND (SELECT count(*) FROM jsonb_object_keys(hours)) = 7
    AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(hours) AS day WHERE day NOT IN ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'))
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_each(hours) AS entry(day, value)
      WHERE NOT (
        jsonb_typeof(value) = 'null'
        OR (jsonb_typeof(value) = 'object'
          AND (SELECT count(*) FROM jsonb_object_keys(value)) = 2
          AND value ? 'open' AND value ? 'close'
          AND value->>'open' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
          AND value->>'close' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
          AND value->>'open' < value->>'close')))
$_$;

CREATE FUNCTION fieldwork_tax_components_valid(components jsonb, total integer) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    AS $_$
  SELECT jsonb_typeof(components) = 'array'
    AND jsonb_array_length(components) BETWEEN 1 AND 10
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(components) AS item
      WHERE NOT (jsonb_typeof(item) = 'object'
        AND (SELECT count(*) FROM jsonb_object_keys(item)) = 2
        AND jsonb_typeof(item->'name') = 'string' AND length(item->>'name') BETWEEN 1 AND 60
        AND jsonb_typeof(item->'rateBps') = 'number' AND (item->>'rateBps') ~ '^[0-9]+$' AND (item->>'rateBps')::integer BETWEEN 0 AND 10000))
    AND (SELECT sum((item->>'rateBps')::integer) FROM jsonb_array_elements(components) AS item) = total
$_$;

CREATE FUNCTION fieldwork_activity_feed_hidden_valid(hidden text[]) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT hidden IS NOT NULL
    AND array_position(hidden, NULL) IS NULL
    AND hidden <@ ARRAY['CLIENTS', 'REQUESTS', 'QUOTES', 'JOBS', 'VISITS', 'INVOICES', 'PAYMENTS', 'NOTES', 'JOB_COSTS', 'TIMESHEETS']::TEXT[]
    AND cardinality(hidden) = (SELECT count(DISTINCT value) FROM unnest(hidden) AS value)
$$;

CREATE FUNCTION fieldwork_schedule_settings_valid(settings jsonb) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT settings IS NULL OR (
    jsonb_typeof(settings) = 'object'
    AND settings ?& ARRAY['appointmentLayout', 'completedStyle', 'dayOrientation', 'showWeekends']
    AND (SELECT count(*) FROM jsonb_object_keys(settings)) = 4
    AND settings->>'appointmentLayout' IN ('NESTED', 'STACKED')
    AND settings->>'completedStyle' IN ('GRAYED', 'STRIKETHROUGH')
    AND settings->>'dayOrientation' IN ('VERTICAL', 'HORIZONTAL')
    AND jsonb_typeof(settings->'showWeekends') = 'boolean'
  )
$$;

-- Tables, with their CHECK constraints

CREATE TABLE "AppointmentReminder" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    kind text NOT NULL,
    "visitId" text,
    "assessmentId" text,
    slot integer NOT NULL,
    manual boolean DEFAULT false NOT NULL,
    "appointmentStartAt" timestamp(3) without time zone NOT NULL,
    "dueAt" timestamp(3) without time zone,
    "timeZone" text NOT NULL,
    state text NOT NULL,
    reason text,
    recipients jsonb NOT NULL,
    subject text NOT NULL,
    body text NOT NULL,
    "outboxId" text,
    "sentById" text,
    "configVersion" integer,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "AppointmentReminder_record_check" CHECK (((((kind = 'VISIT'::text) AND ("visitId" IS NOT NULL) AND ("assessmentId" IS NULL)) OR ((kind = 'ASSESSMENT'::text) AND ("assessmentId" IS NOT NULL) AND ("visitId" IS NULL))) AND (state = ANY (ARRAY['QUEUED'::text, 'DELIVERED_LOCAL'::text, 'DELIVERED'::text, 'FAILED'::text, 'CANCELED'::text, 'SKIPPED'::text])) AND ((manual AND (slot = 0) AND ("sentById" IS NOT NULL) AND ("dueAt" IS NULL) AND ("configVersion" IS NULL)) OR ((NOT manual) AND (slot = ANY (ARRAY[1, 2])) AND ("sentById" IS NULL) AND ("dueAt" IS NOT NULL) AND ("configVersion" IS NOT NULL))) AND ((state <> ALL (ARRAY['QUEUED'::text, 'DELIVERED_LOCAL'::text, 'DELIVERED'::text, 'FAILED'::text])) OR ("outboxId" IS NOT NULL)) AND (jsonb_typeof(recipients) = 'array'::text) AND (length(subject) BETWEEN 1 AND 200) AND (length(body) BETWEEN 1 AND 5000) AND ((reason IS NULL) OR (length(reason) BETWEEN 1 AND 60))))
);

CREATE TABLE "AppointmentReminderSettings" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    rules jsonb NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "AppointmentReminderSettings_record_check" CHECK (((version >= 1) AND (jsonb_typeof(rules) = 'object'::text)))
);

CREATE TABLE "AssessmentAssignment" (
    "assessmentId" text NOT NULL,
    "userId" text NOT NULL
);

CREATE TABLE "Attachment" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "jobId" text,
    "uploadedById" text NOT NULL,
    "fileName" text NOT NULL,
    "contentType" text NOT NULL,
    size integer NOT NULL,
    "objectKey" text NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "completedAt" timestamp(3) without time zone,
    fingerprint text,
    "idempotencyKey" text,
    "clientId" text,
    "noteId" text,
    "removedAt" timestamp(3) without time zone,
    "removedById" text,
    "sentToClientAt" timestamp(3) without time zone,
    "removalReason" text,
    CONSTRAINT "Attachment_content_type_check" CHECK (("contentType" = ANY (ARRAY['image/jpeg'::text, 'image/png'::text, 'image/gif'::text, 'image/webp'::text, 'image/avif'::text, 'application/pdf'::text, 'text/csv'::text, 'text/plain'::text, 'application/msword'::text, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'::text, 'application/vnd.ms-excel'::text, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'::text, 'application/vnd.ms-powerpoint'::text, 'application/vnd.openxmlformats-officedocument.presentationml.presentation'::text, 'video/mp4'::text, 'audio/aac'::text, 'audio/mpeg'::text, 'audio/wav'::text]))),
    CONSTRAINT "Attachment_idempotency_check" CHECK (((("idempotencyKey" IS NULL) = (fingerprint IS NULL)) AND COALESCE((length("idempotencyKey") BETWEEN 8 AND 150), true))),
    CONSTRAINT "Attachment_owner_check" CHECK ((num_nonnulls("jobId", "clientId", "noteId") = 1)),
    CONSTRAINT "Attachment_removal_check" CHECK (((("removedAt" IS NULL) = ("removedById" IS NULL)) AND (("removedAt" IS NULL) OR (status = 'READY'::text)) AND (("removalReason" IS NULL) OR (("removedAt" IS NOT NULL) AND ("removalReason" = btrim("removalReason")) AND (length("removalReason") BETWEEN 1 AND 500))) AND (("removedAt" IS NULL) OR ("noteId" IS NOT NULL) OR ("removalReason" IS NOT NULL)))),
    CONSTRAINT "Attachment_sent_check" CHECK ((("sentToClientAt" IS NULL) OR (("noteId" IS NOT NULL) AND (status = 'READY'::text) AND ("sentToClientAt" >= ("createdAt" - '00:01:00'::interval))))),
    CONSTRAINT "Attachment_size_check" CHECK (((size > 0) AND (size <= 500000000)))
);

CREATE TABLE "AuditLog" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "actorId" text,
    action text NOT NULL,
    "entityType" text NOT NULL,
    "entityId" text NOT NULL,
    metadata jsonb,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "AutomationRule" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    title text NOT NULL,
    entity text NOT NULL,
    event text NOT NULL,
    timing text NOT NULL,
    days integer,
    conditions jsonb NOT NULL,
    action text NOT NULL,
    "actionTagId" text,
    subject text,
    message text,
    active boolean DEFAULT true NOT NULL,
    "activatedAt" timestamp(3) without time zone NOT NULL,
    "createdById" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "AutomationRule_content_check" CHECK (((length(title) BETWEEN 1 AND 120) AND (title = btrim(title)) AND ((entity, event) IN (('QUOTE', 'SENT'), ('QUOTE', 'APPROVED'), ('INVOICE', 'DUE'), ('INVOICE', 'PAID'))) AND (timing = ANY (ARRAY['DAYS_AFTER'::text, 'MORNING'::text, 'EVENING'::text])) AND ((timing = 'DAYS_AFTER'::text) = (days IS NOT NULL)) AND ((days IS NULL) OR (days BETWEEN 1 AND 90)) AND (jsonb_typeof(conditions) = 'array'::text) AND (jsonb_array_length(conditions) <= 6) AND (((action = 'NOTIFY'::text) AND ("actionTagId" IS NULL) AND (subject IS NOT NULL) AND (message IS NOT NULL) AND (length(subject) BETWEEN 1 AND 200) AND (subject !~ '[\r\n]'::text) AND (length(message) BETWEEN 1 AND 5000)) OR ((action = 'ADD_TAG'::text) AND ("actionTagId" IS NOT NULL) AND (subject IS NULL) AND (message IS NULL)) OR ((action = 'ARCHIVE_QUOTE'::text) AND (entity = 'QUOTE'::text) AND ("actionTagId" IS NULL) AND (subject IS NULL) AND (message IS NULL)))))
);

CREATE TABLE "AutomationRun" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "ruleId" text NOT NULL,
    "entityId" text NOT NULL,
    "eventAt" timestamp(3) without time zone NOT NULL,
    "triggerAt" timestamp(3) without time zone NOT NULL,
    outcome text NOT NULL,
    detail text,
    "outboxEventId" text,
    "ranAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "AutomationRun_content_check" CHECK (((outcome = ANY (ARRAY['DONE'::text, 'SKIPPED'::text, 'FAILED'::text])) AND (COALESCE(length(detail), 1) BETWEEN 1 AND 200) AND ("triggerAt" >= "eventAt")))
);

CREATE TABLE "ChecklistAsset" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "instanceId" text NOT NULL,
    "fieldId" text NOT NULL,
    kind text NOT NULL,
    "fileName" text NOT NULL,
    "contentType" text NOT NULL,
    size integer NOT NULL,
    "objectKey" text NOT NULL,
    "sealedKey" text,
    sha256 text,
    width integer,
    height integer,
    status text DEFAULT 'PENDING'::text NOT NULL,
    "uploadedById" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "completedAt" timestamp(3) without time zone,
    fingerprint text,
    "idempotencyKey" text,
    CONSTRAINT "ChecklistAsset_idempotency_check" CHECK (((("idempotencyKey" IS NULL) = (fingerprint IS NULL)) AND COALESCE((length("idempotencyKey") BETWEEN 8 AND 150), true))),
    CONSTRAINT "ChecklistAsset_media_check" CHECK (((kind = ANY (ARRAY['IMAGE'::text, 'SIGNATURE'::text])) AND (status = ANY (ARRAY['PENDING'::text, 'READY'::text])) AND ("contentType" = ANY (ARRAY['image/png'::text, 'image/jpeg'::text])) AND (size > 0) AND (size < 50000000) AND ((kind <> 'SIGNATURE'::text) OR (size <= 1048576)) AND ((status = 'PENDING'::text) OR (("sealedKey" IS NOT NULL) AND ("sealedKey" <> "objectKey") AND ("completedAt" IS NOT NULL) AND (sha256 IS NOT NULL) AND (sha256 ~ '^[a-f0-9]{64}$'::text) AND (width IS NOT NULL) AND (height IS NOT NULL) AND (width BETWEEN 1 AND 10000) AND (height BETWEEN 1 AND 10000) AND (((width)::bigint * (height)::bigint) <= 25000000)))))
);

CREATE TABLE "ChecklistEmail" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "instanceId" text NOT NULL,
    "submissionId" text NOT NULL,
    "idempotencyKey" text NOT NULL,
    fingerprint text NOT NULL,
    "outboxId" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "ChecklistInstance" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "templateId" text NOT NULL,
    "templateRevisionId" text NOT NULL,
    "jobId" text,
    "visitId" text,
    "assessmentId" text,
    version integer DEFAULT 1 NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "ChecklistInstance_target_check" CHECK (((("visitId" IS NOT NULL) AND ("assessmentId" IS NULL) AND ("jobId" IS NOT NULL)) OR (("visitId" IS NULL) AND ("assessmentId" IS NOT NULL) AND ("jobId" IS NULL)))),
    CONSTRAINT "ChecklistInstance_version_check" CHECK ((version > 0))
);

CREATE TABLE "ChecklistItem" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "jobId" text NOT NULL,
    label text NOT NULL,
    required boolean DEFAULT false NOT NULL,
    completed boolean DEFAULT false NOT NULL,
    "completedById" text,
    "completedAt" timestamp(3) without time zone,
    "position" integer DEFAULT 0 NOT NULL
);

CREATE TABLE "ChecklistSubmission" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "instanceId" text NOT NULL,
    version integer NOT NULL,
    answers jsonb NOT NULL,
    progress jsonb NOT NULL,
    "savedById" text NOT NULL,
    "savedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "idempotencyKey" text NOT NULL,
    fingerprint text NOT NULL,
    CONSTRAINT "ChecklistSubmission_version_check" CHECK ((version > 1))
);

CREATE TABLE "ChecklistTemplate" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    name text NOT NULL,
    description text,
    active boolean DEFAULT true NOT NULL,
    "autoAttachJobs" boolean DEFAULT false NOT NULL,
    "autoAttachAssessments" boolean DEFAULT false NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    "currentRevisionId" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "ChecklistTemplate_version_check" CHECK ((version > 0))
);

CREATE TABLE "ChecklistTemplateRevision" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "templateId" text NOT NULL,
    version integer NOT NULL,
    name text NOT NULL,
    description text,
    definition jsonb NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "ChecklistTemplateRevision_version_check" CHECK ((version > 0))
);

CREATE TABLE "Chemical" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    name text NOT NULL,
    "registrationNo" text,
    "defaultPest" text,
    active boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "Chemical_content_check" CHECK (((length(name) BETWEEN 1 AND 120) AND (name = btrim(name)) AND (COALESCE(length("registrationNo"), 1) BETWEEN 1 AND 60) AND (COALESCE(length("defaultPest"), 1) BETWEEN 1 AND 120)))
);

CREATE TABLE "ChemicalTreatment" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "clientId" text NOT NULL,
    "propertyId" text,
    "jobId" text,
    "applicatorId" text,
    "applicatorLicenseNo" text,
    "companyLicenseNo" text,
    "appliedOn" text NOT NULL,
    "startTime" text,
    "endTime" text,
    "targetedPest" text,
    "totalApplied" text,
    units text,
    "applicationArea" text,
    "applicationRate" text,
    "windDirection" text,
    "windVelocity" text,
    temperature text,
    "apparatusInfo" text,
    notes text,
    "recordedById" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "deletedAt" timestamp(3) without time zone,
    "deletedById" text,
    CONSTRAINT "ChemicalTreatment_content_check" CHECK ((("appliedOn" ~ '^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$'::text) AND (("startTime" IS NULL) OR ("startTime" ~ '^([01]\d|2[0-3]):[0-5]\d$'::text)) AND (("endTime" IS NULL) OR ("endTime" ~ '^([01]\d|2[0-3]):[0-5]\d$'::text)) AND (("startTime" IS NULL) OR ("endTime" IS NULL) OR ("endTime" >= "startTime")) AND (COALESCE(length("applicatorLicenseNo"), 1) BETWEEN 1 AND 60) AND (COALESCE(length("companyLicenseNo"), 1) BETWEEN 1 AND 60) AND (COALESCE(length("targetedPest"), 1) BETWEEN 1 AND 120) AND (COALESCE(length("totalApplied"), 1) BETWEEN 1 AND 60) AND (COALESCE(length(units), 1) BETWEEN 1 AND 60) AND (COALESCE(length("applicationArea"), 1) BETWEEN 1 AND 120) AND (COALESCE(length("applicationRate"), 1) BETWEEN 1 AND 120) AND (COALESCE(length("windDirection"), 1) BETWEEN 1 AND 60) AND (COALESCE(length("windVelocity"), 1) BETWEEN 1 AND 60) AND (COALESCE(length(temperature), 1) BETWEEN 1 AND 60) AND (COALESCE(length("apparatusInfo"), 1) BETWEEN 1 AND 5000) AND (COALESCE(length(notes), 1) BETWEEN 1 AND 5000) AND (("deletedAt" IS NULL) = ("deletedById" IS NULL))))
);

CREATE TABLE "ChemicalTreatmentItem" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "treatmentId" text NOT NULL,
    "chemicalId" text,
    name text NOT NULL,
    "registrationNo" text,
    concentration text,
    "position" integer NOT NULL,
    CONSTRAINT "ChemicalTreatmentItem_content_check" CHECK ((("position" BETWEEN 0 AND 19) AND (length(name) BETWEEN 1 AND 120) AND (name = btrim(name)) AND (COALESCE(length("registrationNo"), 1) BETWEEN 1 AND 60) AND (COALESCE(length(concentration), 1) BETWEEN 1 AND 60)))
);

CREATE TABLE "Client" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    name text NOT NULL,
    email text,
    phone text,
    "billingAddress" text,
    notes text,
    archived boolean DEFAULT false NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "archivedAt" timestamp(3) without time zone,
    "leadSourceId" text,
    "invoiceRemindersEnabled" boolean DEFAULT true NOT NULL,
    "quoteFollowupsEnabled" boolean DEFAULT true NOT NULL,
    "appointmentRemindersEnabled" boolean DEFAULT true NOT NULL,
    "utmSource" text,
    "utmMedium" text,
    "utmCampaign" text,
    "utmTerm" text,
    "utmContent" text,
    title text,
    "firstName" text,
    "lastName" text,
    "companyName" text,
    "companyNamePrimary" boolean DEFAULT false NOT NULL,
    "phoneType" text DEFAULT 'MAIN'::text NOT NULL,
    "phoneReceivesMessages" boolean DEFAULT false NOT NULL,
    "emailType" text DEFAULT 'MAIN'::text NOT NULL,
    "otherPhones" jsonb DEFAULT '[]'::jsonb NOT NULL,
    "otherEmails" jsonb DEFAULT '[]'::jsonb NOT NULL,
    "paymentTermKey" text,
    "jobFollowUpsEnabled" boolean DEFAULT true NOT NULL,
    CONSTRAINT "Client_contact_methods_check" CHECK ((("phoneType" = ANY (ARRAY['MAIN'::text, 'WORK'::text, 'MOBILE'::text, 'HOME'::text, 'FAX'::text, 'OTHER'::text])) AND ("emailType" = ANY (ARRAY['MAIN'::text, 'WORK'::text, 'PERSONAL'::text, 'OTHER'::text])) AND ((NOT "phoneReceivesMessages") OR (COALESCE(phone, ''::text) <> ''::text)) AND fieldwork_client_phones_valid("otherPhones") AND fieldwork_client_emails_valid("otherEmails") AND ((COALESCE(phone, ''::text) <> ''::text) OR ("otherPhones" = '[]'::jsonb)) AND ((COALESCE(email, ''::text) <> ''::text) OR ("otherEmails" = '[]'::jsonb)))),
    CONSTRAINT "Client_name_parts_check" CHECK ((((title IS NULL) OR (title = ANY (ARRAY['MR'::text, 'MS'::text, 'MRS'::text, 'MISS'::text, 'DR'::text]))) AND (("firstName" IS NULL) OR (("firstName" = btrim("firstName")) AND (length("firstName") BETWEEN 1 AND 200))) AND (("lastName" IS NULL) OR (("lastName" = btrim("lastName")) AND (length("lastName") BETWEEN 1 AND 200))) AND (("companyName" IS NULL) OR (("companyName" = btrim("companyName")) AND (length("companyName") BETWEEN 1 AND 200))) AND ((NOT "companyNamePrimary") OR ("companyName" IS NOT NULL)) AND ((title IS NULL) OR ("firstName" IS NOT NULL) OR ("lastName" IS NOT NULL)) AND ((("firstName" IS NULL) AND ("lastName" IS NULL) AND ("companyName" IS NULL)) OR (name =
CASE
    WHEN "companyNamePrimary" THEN "companyName"
    ELSE COALESCE(NULLIF(concat_ws(' '::text, "firstName", "lastName"), ''::text), "companyName")
END)))),
    CONSTRAINT "Client_payment_term_check" CHECK ((("paymentTermKey" IS NULL) OR ("paymentTermKey" ~ '^(DUE_ON_RECEIPT|NET_(7|15|30|45|60)|END_OF_MONTH|END_OF_NEXT_MONTH|custom:[a-z0-9]{8,64})$'::text))),
    CONSTRAINT "Client_utm_check" CHECK (((("utmSource" IS NULL) OR ((length("utmSource") BETWEEN 1 AND 200) AND ("utmSource" = btrim("utmSource")))) AND (("utmMedium" IS NULL) OR ((length("utmMedium") BETWEEN 1 AND 200) AND ("utmMedium" = btrim("utmMedium")))) AND (("utmCampaign" IS NULL) OR ((length("utmCampaign") BETWEEN 1 AND 200) AND ("utmCampaign" = btrim("utmCampaign")))) AND (("utmTerm" IS NULL) OR ((length("utmTerm") BETWEEN 1 AND 200) AND ("utmTerm" = btrim("utmTerm")))) AND (("utmContent" IS NULL) OR ((length("utmContent") BETWEEN 1 AND 200) AND ("utmContent" = btrim("utmContent"))))))
);

CREATE TABLE "ClientContact" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "clientId" text NOT NULL,
    name text NOT NULL,
    role text,
    email text,
    phone text,
    "isBillingContact" boolean DEFAULT false NOT NULL,
    active boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "invoiceRemindersEnabled" boolean DEFAULT true NOT NULL,
    "quoteFollowupsEnabled" boolean DEFAULT true NOT NULL,
    "appointmentRemindersEnabled" boolean DEFAULT true NOT NULL,
    "jobFollowUpsEnabled" boolean DEFAULT true NOT NULL,
    CONSTRAINT "ClientContact_name_check" CHECK ((length(btrim(name)) BETWEEN 1 AND 500))
);

CREATE TABLE "ClientInitialBalance" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "clientId" text NOT NULL,
    "amountCents" integer NOT NULL,
    details text,
    "idempotencyKey" text NOT NULL,
    "createdById" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "removedAt" timestamp(3) without time zone,
    "removedById" text,
    CONSTRAINT "ClientInitialBalance_record_check" CHECK ((("amountCents" BETWEEN 1 AND 100000000) AND ((details IS NULL) OR ((length(btrim(details)) BETWEEN 1 AND 500) AND (details = btrim(details)))) AND (length("idempotencyKey") BETWEEN 8 AND 150) AND (("removedAt" IS NULL) = ("removedById" IS NULL))))
);

CREATE TABLE "ClientPayment" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "clientId" text NOT NULL,
    "amountCents" integer NOT NULL,
    method text NOT NULL,
    reference text,
    "idempotencyKey" text NOT NULL,
    "recordedById" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "ClientPayment_record_check" CHECK ((("amountCents" > 0) AND (method = ANY (ARRAY['CASH'::text, 'CHECK'::text, 'BANK_TRANSFER'::text, 'CARD'::text, 'OTHER'::text])) AND ((reference IS NULL) OR (length(reference) BETWEEN 1 AND 300)) AND (length("idempotencyKey") BETWEEN 8 AND 100)))
);

CREATE TABLE "ClientTag" (
    "companyId" text NOT NULL,
    "clientId" text NOT NULL,
    "tagId" text NOT NULL
);

CREATE TABLE "Company" (
    id text NOT NULL,
    name text NOT NULL,
    email text,
    phone text,
    address text,
    currency text DEFAULT 'INR'::text NOT NULL,
    "timeZone" text DEFAULT 'Asia/Kolkata'::text NOT NULL,
    "taxBps" integer DEFAULT 0 NOT NULL,
    "nextQuote" integer DEFAULT 1 NOT NULL,
    "nextJob" integer DEFAULT 1 NOT NULL,
    "nextInvoice" integer DEFAULT 1 NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "quoteReplyUserId" text,
    "quoteDisclaimer" text,
    "businessHours" jsonb,
    "dateFormat" text,
    "keepAddressPrivate" boolean DEFAULT false NOT NULL,
    "showBusinessHours" boolean DEFAULT false NOT NULL,
    "taxRegistrationName" text,
    "taxRegistrationNumber" text,
    "timeFormat" text,
    website text,
    "defaultTaxId" text,
    "accentColor" text,
    "brandColor" text,
    "documentHeaderColor" text,
    "logoId" text,
    "logoSize" text DEFAULT 'MEDIUM'::text NOT NULL,
    "pdfShowClientPhone" boolean DEFAULT true NOT NULL,
    "pdfShowCompanyEmail" boolean DEFAULT true NOT NULL,
    "pdfShowCompanyPhone" boolean DEFAULT true NOT NULL,
    "pdfShowWebsite" boolean DEFAULT true NOT NULL,
    "profitAlertBps" integer,
    "profitDigestSentAt" timestamp(3) without time zone,
    "chemicalLicenseNo" text,
    "chemicalTrackingEnabled" boolean DEFAULT false NOT NULL,
    "serviceAreaCodes" text[] DEFAULT ARRAY[]::text[],
    "invoiceShowAccountBalance" boolean DEFAULT false NOT NULL,
    "invoiceShowLateStamp" boolean DEFAULT false NOT NULL,
    "invoiceShowLineTotals" boolean DEFAULT true NOT NULL,
    "invoiceShowPaidDate" boolean DEFAULT false NOT NULL,
    "invoiceShowQuantities" boolean DEFAULT true NOT NULL,
    "invoiceShowUnitPrices" boolean DEFAULT true NOT NULL,
    "jobShowSignatureLine" boolean DEFAULT false NOT NULL,
    "quoteAsEstimate" boolean DEFAULT false NOT NULL,
    "quoteDepositText" text,
    "quoteShowLineTotals" boolean DEFAULT true NOT NULL,
    "quoteShowQuantities" boolean DEFAULT true NOT NULL,
    "quoteShowSignatureLine" boolean DEFAULT false NOT NULL,
    "quoteShowTotals" boolean DEFAULT true NOT NULL,
    "quoteShowUnitPrices" boolean DEFAULT true NOT NULL,
    "documentFooterSize" text DEFAULT 'SMALL'::text NOT NULL,
    "documentHeaderLayout" text DEFAULT 'BASIC'::text NOT NULL,
    "documentHeaderStyle" text DEFAULT 'CLEAN'::text NOT NULL,
    "invoicePaymentStub" boolean DEFAULT false NOT NULL,
    "pdfShowClientCustomFields" boolean DEFAULT false NOT NULL,
    country text,
    "portalQuotesInvoicesMenu" boolean DEFAULT true NOT NULL,
    "portalRequireSignature" boolean DEFAULT true NOT NULL,
    "portalChangeRequests" boolean DEFAULT true NOT NULL,
    "portalAppointmentTimes" boolean DEFAULT true NOT NULL,
    "jobFollowUpAuto" boolean DEFAULT false NOT NULL,
    "jobFollowUpSurvey" boolean DEFAULT true NOT NULL,
    "jobFollowUpQuestion" text DEFAULT 'How likely are you to recommend us to a friend or colleague?'::text NOT NULL,
    "clientHubKey" text DEFAULT replace((gen_random_uuid())::text, '-'::text, ''::text) NOT NULL,
    "acceptOnlinePayments" boolean DEFAULT false NOT NULL,
    CONSTRAINT "Company_branding_check" CHECK (((("brandColor" IS NULL) OR ("brandColor" ~ '^#[0-9A-F]{6}$'::text)) AND (("accentColor" IS NULL) OR ("accentColor" ~ '^#[0-9A-F]{6}$'::text)) AND (("documentHeaderColor" IS NULL) OR ("documentHeaderColor" ~ '^#[0-9A-F]{6}$'::text)) AND ("logoSize" = ANY (ARRAY['SMALL'::text, 'MEDIUM'::text, 'LARGE'::text])))),
    CONSTRAINT "Company_business_hours_check" CHECK (((("businessHours" IS NULL) OR fieldwork_business_hours_valid("businessHours")) AND ((NOT "showBusinessHours") OR ("businessHours" IS NOT NULL)))),
    CONSTRAINT "Company_chemical_license_check" CHECK ((("chemicalLicenseNo" IS NULL) OR ((length("chemicalLicenseNo") BETWEEN 1 AND 60) AND ("chemicalLicenseNo" = btrim("chemicalLicenseNo"))))),
    CONSTRAINT "Company_clientHubKey_format_check" CHECK (("clientHubKey" ~ '^[0-9a-f]{32}$'::text)),
    CONSTRAINT "Company_country_check" CHECK (((country IS NULL) OR (country ~ '^[A-Z]{2}$'::text))),
    CONSTRAINT "Company_document_layout_check" CHECK ((("documentHeaderLayout" = ANY (ARRAY['BASIC'::text, 'COMPACT'::text, 'ENVELOPE_SINGLE'::text, 'ENVELOPE_DUAL'::text])) AND ("documentHeaderStyle" = ANY (ARRAY['CLEAN'::text, 'MODERN'::text])) AND ("documentFooterSize" = ANY (ARRAY['SMALL'::text, 'MEDIUM'::text, 'LARGE'::text])))),
    CONSTRAINT "Company_jobFollowUpQuestion_check" CHECK (((char_length(btrim("jobFollowUpQuestion")) BETWEEN 1 AND 200) AND ("jobFollowUpQuestion" !~ '[\r\n]'::text))),
    CONSTRAINT "Company_profit_alert_check" CHECK ((("profitAlertBps" IS NULL) OR ("profitAlertBps" BETWEEN 1 AND 10000))),
    CONSTRAINT "Company_quote_deposit_text_check" CHECK ((("quoteDepositText" IS NULL) OR ((length("quoteDepositText") BETWEEN 1 AND 1000) AND ("quoteDepositText" = btrim("quoteDepositText"))))),
    CONSTRAINT "Company_quote_disclaimer_check" CHECK ((("quoteDisclaimer" IS NULL) OR (length("quoteDisclaimer") BETWEEN 1 AND 5000))),
    CONSTRAINT "Company_regional_format_check" CHECK (((("dateFormat" IS NULL) OR ("dateFormat" = ANY (ARRAY['MDY'::text, 'DMY'::text, 'MDY_NUMERIC'::text, 'DMY_NUMERIC'::text, 'YMD'::text]))) AND (("timeFormat" IS NULL) OR ("timeFormat" = ANY (ARRAY['12'::text, '24'::text]))))),
    CONSTRAINT "Company_service_area_check" CHECK ((("serviceAreaCodes" IS NOT NULL) AND (cardinality("serviceAreaCodes") <= 500) AND (array_position("serviceAreaCodes", NULL::text) IS NULL) AND (array_to_string("serviceAreaCodes", ','::text) ~ '^([A-Z0-9-]{2,12}\*?(,[A-Z0-9-]{2,12}\*?)*)?$'::text))),
    CONSTRAINT "Company_tax_registration_check" CHECK (((("taxRegistrationName" IS NULL) = ("taxRegistrationNumber" IS NULL)) AND (("taxRegistrationName" IS NULL) OR (length("taxRegistrationName") BETWEEN 1 AND 40)) AND (("taxRegistrationNumber" IS NULL) OR (length("taxRegistrationNumber") BETWEEN 1 AND 60)))),
    CONSTRAINT "Company_website_check" CHECK (((website IS NULL) OR ((length(website) BETWEEN 8 AND 300) AND (website ~* '^https?://[^[:space:]]+$'::text))))
);

CREATE TABLE "CompanyLogo" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "uploadedById" text NOT NULL,
    "fileName" text NOT NULL,
    "contentType" text NOT NULL,
    size integer NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    "objectKey" text NOT NULL,
    "sealedKey" text,
    sha256 text,
    width integer,
    height integer,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "completedAt" timestamp(3) without time zone,
    CONSTRAINT "CompanyLogo_file_check" CHECK ((("contentType" = ANY (ARRAY['image/png'::text, 'image/jpeg'::text])) AND (size BETWEEN 1 AND 5242880) AND (length("fileName") BETWEEN 1 AND 200) AND (status = ANY (ARRAY['PENDING'::text, 'READY'::text])))),
    CONSTRAINT "CompanyLogo_sealed_check" CHECK ((((status = 'PENDING'::text) AND ("sealedKey" IS NULL) AND (sha256 IS NULL) AND (width IS NULL) AND (height IS NULL) AND ("completedAt" IS NULL)) OR ((status = 'READY'::text) AND ("sealedKey" IS NOT NULL) AND (sha256 ~ '^[0-9a-f]{64}$'::text) AND (width > 0) AND (height > 0) AND ("completedAt" IS NOT NULL))))
);

CREATE TABLE "ContactProperty" (
    "contactId" text NOT NULL,
    "propertyId" text NOT NULL
);

CREATE TABLE "Crew" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    name text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "Crew_name_check" CHECK (((length(btrim(name)) BETWEEN 1 AND 80) AND (name = btrim(name))))
);

CREATE TABLE "CrewMember" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "crewId" text NOT NULL,
    "userId" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "CustomField" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    target text NOT NULL,
    name text NOT NULL,
    "valueType" text NOT NULL,
    options jsonb,
    "defaultValue" jsonb,
    transferable boolean DEFAULT false NOT NULL,
    "clientFacing" boolean DEFAULT false NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    "archivedAt" timestamp(3) without time zone,
    "createdById" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "CustomField_definition_check" CHECK (((target = ANY (ARRAY['CLIENT'::text, 'PROPERTY'::text, 'QUOTE'::text, 'JOB'::text, 'INVOICE'::text, 'TEAM'::text])) AND ("valueType" = ANY (ARRAY['BOOLEAN'::text, 'NUMBER'::text, 'AREA'::text, 'DROPDOWN'::text, 'TEXT'::text])) AND (length(btrim(name)) BETWEEN 1 AND 100) AND ("position" >= 0) AND ((("valueType" = 'DROPDOWN'::text) AND (options IS NOT NULL) AND (jsonb_typeof(options) = 'array'::text) AND (jsonb_array_length(options) BETWEEN 1 AND 50)) OR (("valueType" <> 'DROPDOWN'::text) AND (options IS NULL))) AND ((NOT transferable) OR (target = ANY (ARRAY['PROPERTY'::text, 'QUOTE'::text, 'JOB'::text]))) AND (("archivedAt" IS NULL) OR (NOT "clientFacing")) AND ((target <> 'TEAM'::text) OR (NOT "clientFacing"))))
);

CREATE TABLE "CustomFieldValue" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "fieldId" text NOT NULL,
    "entityType" text NOT NULL,
    "entityId" text NOT NULL,
    value jsonb NOT NULL,
    "updatedById" text,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "Deposit" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "clientId" text NOT NULL,
    "quoteId" text,
    "amountCents" integer NOT NULL,
    method text NOT NULL,
    reference text,
    "receivedAt" timestamp(3) without time zone NOT NULL,
    "idempotencyKey" text NOT NULL,
    "voidedAt" timestamp(3) without time zone,
    "voidReason" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    CONSTRAINT "Deposit_record_check" CHECK ((("amountCents" BETWEEN 1 AND 100000000) AND (method = ANY (ARRAY['CASH'::text, 'CHECK'::text, 'BANK_TRANSFER'::text, 'CARD'::text, 'OTHER'::text])) AND (length("idempotencyKey") BETWEEN 8 AND 150) AND ((reference IS NULL) OR (length(reference) <= 300)) AND ((("voidedAt" IS NULL) AND ("voidReason" IS NULL)) OR (("voidedAt" IS NOT NULL) AND ("voidReason" = ANY (ARRAY['RECORDED_IN_ERROR'::text, 'DUPLICATE'::text, 'REFUNDED'::text])))))),
    CONSTRAINT "Deposit_version_check" CHECK ((version >= 1))
);

CREATE TABLE "DepositApplication" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "clientId" text NOT NULL,
    "depositId" text NOT NULL,
    "invoiceId" text NOT NULL,
    "amountCents" integer NOT NULL,
    "idempotencyKey" text NOT NULL,
    "appliedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "releasedAt" timestamp(3) without time zone,
    "releaseReason" text,
    CONSTRAINT "DepositApplication_record_check" CHECK ((("amountCents" > 0) AND (length("idempotencyKey") BETWEEN 8 AND 200) AND ((("releasedAt" IS NULL) AND ("releaseReason" IS NULL)) OR (("releasedAt" IS NOT NULL) AND ("releaseReason" = ANY (ARRAY['INVOICE_VOIDED'::text, 'REMOVED'::text]))))))
);

CREATE TABLE "DepositRefund" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "depositId" text NOT NULL,
    "amountCents" integer NOT NULL,
    method text NOT NULL,
    reference text,
    note text,
    "refundedAt" timestamp(3) without time zone NOT NULL,
    "idempotencyKey" text NOT NULL,
    "createdById" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "DepositRefund_record_check" CHECK ((("amountCents" BETWEEN 1 AND 100000000) AND (method = ANY (ARRAY['CASH'::text, 'CHECK'::text, 'BANK_TRANSFER'::text, 'CARD'::text, 'OTHER'::text])) AND (length("idempotencyKey") BETWEEN 8 AND 150) AND ((reference IS NULL) OR (length(reference) BETWEEN 1 AND 300)) AND ((note IS NULL) OR (length(note) BETWEEN 1 AND 1000))))
);

CREATE TABLE "EmailFeedbackEvent" (
    id text NOT NULL,
    provider text NOT NULL,
    "providerEventId" text NOT NULL,
    kind text NOT NULL,
    detail text,
    recipients text[] DEFAULT ARRAY[]::text[] NOT NULL,
    "companyId" text,
    "outboxEventId" text,
    "occurredAt" timestamp(3) without time zone NOT NULL,
    "receivedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "payloadSha256" text NOT NULL,
    CONSTRAINT "EmailFeedbackEvent_record_check" CHECK (((provider = 'ses'::text) AND (kind = ANY (ARRAY['BOUNCE'::text, 'COMPLAINT'::text, 'DELIVERY'::text, 'SUBSCRIPTION'::text, 'OTHER'::text])) AND (length("providerEventId") BETWEEN 1 AND 200) AND ((detail IS NULL) OR ((detail = btrim(detail)) AND (length(detail) BETWEEN 1 AND 120))) AND (cardinality(recipients) <= 50) AND (array_position(recipients, NULL::text) IS NULL) AND ((recipients)::text = lower((recipients)::text)) AND ("payloadSha256" ~ '^[0-9a-f]{64}$'::text) AND (("outboxEventId" IS NULL) OR ("companyId" IS NOT NULL)) AND ((kind <> 'SUBSCRIPTION'::text) OR (("companyId" IS NULL) AND ("outboxEventId" IS NULL) AND (cardinality(recipients) = 0)))))
);

CREATE TABLE "EmailReplyTo" (
    "companyId" text NOT NULL,
    "itemType" text NOT NULL,
    target text NOT NULL,
    "userId" text,
    "updatedById" text,
    "updatedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "EmailReplyTo_shape_check" CHECK ((("itemType" = ANY (ARRAY['REQUESTS'::text, 'QUOTES'::text, 'JOBS'::text, 'INVOICES'::text])) AND (target = ANY (ARRAY['COMPANY'::text, 'USER'::text])) AND ((target = 'USER'::text) = ("userId" IS NOT NULL))))
);

CREATE TABLE "EmailSuppression" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    address text NOT NULL,
    reason text NOT NULL,
    "feedbackEventId" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "liftedAt" timestamp(3) without time zone,
    "liftedById" text,
    "liftReason" text,
    CONSTRAINT "EmailSuppression_record_check" CHECK (((reason = ANY (ARRAY['HARD_BOUNCE'::text, 'COMPLAINT'::text])) AND (address = lower(btrim(address))) AND (length(address) BETWEEN 3 AND 320) AND (address ~ '^[^[:space:]@<>,;]+@[^[:space:]@<>,;]+$'::text) AND ((("liftedAt" IS NULL) AND ("liftedById" IS NULL) AND ("liftReason" IS NULL)) OR (("liftedAt" IS NOT NULL) AND ("liftedById" IS NOT NULL) AND ("liftReason" IS NOT NULL) AND ("liftReason" = btrim("liftReason")) AND (length("liftReason") BETWEEN 1 AND 500) AND ("liftedAt" >= "createdAt")))))
);

CREATE TABLE "EmailTemplate" (
    "companyId" text NOT NULL,
    kind text NOT NULL,
    subject text NOT NULL,
    body text NOT NULL,
    "updatedById" text NOT NULL,
    "updatedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "EmailTemplate_content_check" CHECK (((kind = ANY (ARRAY['QUOTE'::text, 'INVOICE'::text, 'RECEIPT'::text, 'QUOTE_APPROVED'::text, 'STATEMENT'::text, 'SIGNED_DOCUMENT'::text, 'BOOKING_CONFIRMED'::text, 'REQUEST_RECEIVED'::text, 'CHECKLIST'::text, 'CHEMICAL_TREATMENT'::text, 'JOB_FOLLOW_UP'::text])) AND (char_length(btrim(subject)) BETWEEN 1 AND 200) AND (subject !~ '[\r\n]'::text) AND (char_length(btrim(body)) BETWEEN 1 AND 5000)))
);

CREATE TABLE "Expense" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "jobId" text,
    description text NOT NULL,
    "amountCents" integer NOT NULL,
    "incurredAt" timestamp(3) without time zone NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "accountingCodeId" text,
    "accountingCodeLabel" text,
    "adjustmentReason" text,
    "costBasis" text DEFAULT 'AS_ENTERED'::text NOT NULL,
    "createdById" text,
    "deletedAt" timestamp(3) without time zone,
    "deletedById" text,
    "expenseDate" text NOT NULL,
    name text,
    "originalExpenseId" text,
    "paidAt" timestamp(3) without time zone,
    "paidById" text,
    "payrollBatchId" text,
    "reimbursableToId" text,
    source text DEFAULT 'MANUAL'::text NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    CONSTRAINT "Expense_amount_check" CHECK ((((source = 'LEGACY'::text) AND ("amountCents" <> 0)) OR ((source <> 'LEGACY'::text) AND ("amountCents" <> 0) AND ("amountCents" BETWEEN '-100000000'::integer AND 100000000)))),
    CONSTRAINT "Expense_state_check" CHECK (((version > 0) AND (source = ANY (ARRAY['LEGACY'::text, 'MANUAL'::text, 'ADJUSTMENT'::text])) AND ("costBasis" = ANY (ARRAY['UNKNOWN'::text, 'AS_ENTERED'::text])) AND (((source = 'LEGACY'::text) AND ("costBasis" = 'UNKNOWN'::text)) OR ((source <> 'LEGACY'::text) AND ("costBasis" = 'AS_ENTERED'::text))) AND ("expenseDate" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'::text) AND ((("expenseDate")::date)::text = "expenseDate") AND (("accountingCodeId" IS NULL) = ("accountingCodeLabel" IS NULL)) AND (("reimbursableToId" IS NULL) OR ("amountCents" > 0)) AND (("deletedAt" IS NULL) = ("deletedById" IS NULL)) AND (((source = 'ADJUSTMENT'::text) AND ("originalExpenseId" IS NOT NULL) AND ("originalExpenseId" <> id) AND ("adjustmentReason" IS NOT NULL) AND (length(btrim("adjustmentReason")) > 0)) OR ((source <> 'ADJUSTMENT'::text) AND ("originalExpenseId" IS NULL) AND ("adjustmentReason" IS NULL))) AND ((("paidAt" IS NULL) AND ("paidById" IS NULL) AND ("payrollBatchId" IS NULL)) OR (("paidAt" IS NOT NULL) AND ("paidById" IS NOT NULL) AND ("payrollBatchId" IS NOT NULL) AND ("reimbursableToId" IS NOT NULL) AND ("amountCents" > 0) AND ("deletedAt" IS NULL)))))
);

CREATE TABLE "ExpenseCode" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    label text NOT NULL,
    "normalizedLabel" text NOT NULL,
    active boolean DEFAULT true NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "ExpenseCode_state_check" CHECK (((version > 0) AND (length(btrim(label)) BETWEEN 1 AND 100) AND (length("normalizedLabel") > 0)))
);

CREATE TABLE "ExpenseMutation" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    key text NOT NULL,
    fingerprint text NOT NULL,
    "expenseId" text NOT NULL,
    result jsonb NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "ExpenseReceipt" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "expenseId" text NOT NULL,
    "uploadedById" text NOT NULL,
    "fileName" text NOT NULL,
    "contentType" text NOT NULL,
    size integer NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    "objectKey" text NOT NULL,
    "sealedKey" text,
    sha256 text,
    width integer,
    height integer,
    "pageCount" integer,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "completedAt" timestamp(3) without time zone,
    "deletedAt" timestamp(3) without time zone,
    "deletedById" text,
    CONSTRAINT "ExpenseReceipt_state_check" CHECK (((size BETWEEN 1 AND 20971520) AND ("contentType" = ANY (ARRAY['image/png'::text, 'image/jpeg'::text, 'application/pdf'::text])) AND (status = ANY (ARRAY['PENDING'::text, 'READY'::text])) AND (("deletedAt" IS NULL) = ("deletedById" IS NULL)) AND (((status = 'PENDING'::text) AND ("sealedKey" IS NULL) AND (sha256 IS NULL) AND ("completedAt" IS NULL) AND (width IS NULL) AND (height IS NULL) AND ("pageCount" IS NULL)) OR ((status = 'READY'::text) AND ("sealedKey" IS NOT NULL) AND ("sealedKey" <> "objectKey") AND (sha256 IS NOT NULL) AND (sha256 ~ '^[a-f0-9]{64}$'::text) AND ("completedAt" IS NOT NULL) AND ((("contentType" = 'application/pdf'::text) AND ("pageCount" IS NOT NULL) AND ("pageCount" BETWEEN 1 AND 200) AND (width IS NULL) AND (height IS NULL)) OR (("contentType" = ANY (ARRAY['image/png'::text, 'image/jpeg'::text])) AND ("pageCount" IS NULL) AND (width IS NOT NULL) AND (height IS NOT NULL) AND (width BETWEEN 1 AND 10000) AND (height BETWEEN 1 AND 10000) AND (((width)::bigint * height) <= 25000000)))))))
);

CREATE TABLE "Invoice" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    number integer NOT NULL,
    "clientId" text NOT NULL,
    "propertyId" text,
    "jobId" text,
    title text NOT NULL,
    status "InvoiceStatus" DEFAULT 'DRAFT'::"InvoiceStatus" NOT NULL,
    "taxBps" integer DEFAULT 0 NOT NULL,
    "discountCents" integer DEFAULT 0 NOT NULL,
    "subtotalCents" integer NOT NULL,
    "taxCents" integer NOT NULL,
    "totalCents" integer NOT NULL,
    "paidCents" integer DEFAULT 0 NOT NULL,
    "dueAt" timestamp(3) without time zone,
    "issuedAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "billingBasis" "BillingBasis",
    "billingFingerprint" text,
    "billingKey" text,
    "periodEnd" timestamp(3) without time zone,
    "periodStart" timestamp(3) without time zone,
    "batchId" text,
    "pricingMode" text DEFAULT 'DOCUMENT'::text NOT NULL,
    "badDebtAt" timestamp(3) without time zone,
    "badDebtCents" integer,
    "badDebtReason" text,
    "voidReason" text,
    "voidedAt" timestamp(3) without time zone,
    "depositCents" integer DEFAULT 0 NOT NULL,
    "salespersonId" text,
    "discountBps" integer,
    "taxComponents" jsonb,
    "taxName" text,
    "showAccountBalance" boolean DEFAULT false NOT NULL,
    "showLateStamp" boolean DEFAULT false NOT NULL,
    "showLineTotals" boolean DEFAULT true NOT NULL,
    "showQuantities" boolean DEFAULT true NOT NULL,
    "showUnitPrices" boolean DEFAULT true NOT NULL,
    "paymentTermName" text,
    "allowPartialOnline" boolean DEFAULT false NOT NULL,
    CONSTRAINT "Invoice_bad_debt_check" CHECK (((((status)::text = 'BAD_DEBT'::text) = ("badDebtAt" IS NOT NULL)) AND (("badDebtAt" IS NULL) = ("badDebtCents" IS NULL)) AND (("badDebtCents" IS NULL) OR (("badDebtCents" > 0) AND (("badDebtCents")::bigint = (("totalCents")::bigint - "paidCents")))) AND (("badDebtReason" IS NULL) OR (("badDebtAt" IS NOT NULL) AND (char_length("badDebtReason") BETWEEN 1 AND 500))))),
    CONSTRAINT "Invoice_cycle_identity_check" CHECK ((("billingBasis" IS NULL) OR (("billingKey" IS NOT NULL) AND ("billingFingerprint" IS NOT NULL)))),
    CONSTRAINT "Invoice_deposit_check" CHECK (("depositCents" BETWEEN 0 AND "paidCents")),
    CONSTRAINT "Invoice_discount_percent_check" CHECK ((("discountBps" IS NULL) OR (("discountBps" BETWEEN 1 AND 10000) AND ("discountCents" = (((("subtotalCents")::bigint * "discountBps") + 5000) / 10000))))),
    CONSTRAINT "Invoice_fixed_period_check" CHECK ((("billingBasis" IS DISTINCT FROM 'FIXED_PERIOD'::"BillingBasis") OR (("periodStart" IS NOT NULL) AND ("periodEnd" IS NOT NULL)))),
    CONSTRAINT "Invoice_money_check" CHECK ((("subtotalCents" >= 0) AND ("discountCents" >= 0) AND ("discountCents" <= "subtotalCents") AND ("taxBps" BETWEEN 0 AND 10000) AND ("taxCents" >= 0) AND ("totalCents" = (("subtotalCents" - "discountCents") + "taxCents")) AND ("paidCents" BETWEEN 0 AND "totalCents"))),
    CONSTRAINT "Invoice_partial_online_check" CHECK (COALESCE(((NOT "allowPartialOnline") OR ("pricingMode" <> 'PROGRESS'::text)), false)),
    CONSTRAINT "Invoice_payment_term_check" CHECK ((("paymentTermName" IS NULL) OR (("paymentTermName" = btrim("paymentTermName")) AND (length("paymentTermName") BETWEEN 1 AND 60)))),
    CONSTRAINT "Invoice_period_check" CHECK (((("periodStart" IS NULL) AND ("periodEnd" IS NULL)) OR (("periodStart" IS NOT NULL) AND ("periodEnd" IS NOT NULL) AND ("periodEnd" > "periodStart")))),
    CONSTRAINT "Invoice_pricing_mode_check" CHECK (((("pricingMode" = 'DOCUMENT'::text) AND ("batchId" IS NULL)) OR (("pricingMode" = 'SOURCE_SUM'::text) AND ("batchId" IS NOT NULL) AND ("billingBasis" IS NULL)) OR (("pricingMode" = 'PROGRESS'::text) AND ("batchId" IS NULL) AND ("billingBasis" IS NULL) AND ("discountBps" IS NULL)))),
    CONSTRAINT "Invoice_status_amount_check" CHECK (
CASE (status)::text
    WHEN 'DRAFT'::text THEN ("issuedAt" IS NULL)
    WHEN 'ISSUED'::text THEN (("issuedAt" IS NOT NULL) AND ("paidCents" = 0) AND ("totalCents" > 0))
    WHEN 'PARTIALLY_PAID'::text THEN (("issuedAt" IS NOT NULL) AND ("paidCents" > 0) AND ("paidCents" < "totalCents"))
    WHEN 'PAID'::text THEN (("issuedAt" IS NOT NULL) AND ("paidCents" = "totalCents"))
    WHEN 'BAD_DEBT'::text THEN (("issuedAt" IS NOT NULL) AND ("paidCents" < "totalCents"))
    WHEN 'VOID'::text THEN ("paidCents" = 0)
    ELSE false
END),
    CONSTRAINT "Invoice_tax_snapshot_check" CHECK (((("taxName" IS NULL) = ("taxComponents" IS NULL)) AND (("taxName" IS NULL) OR ((length("taxName") BETWEEN 1 AND 60) AND fieldwork_tax_components_valid("taxComponents", "taxBps"))))),
    CONSTRAINT "Invoice_void_check" CHECK (((("voidedAt" IS NULL) AND ("voidReason" IS NULL)) OR (((status)::text = 'VOID'::text) AND ("voidedAt" IS NOT NULL) AND ("voidReason" = ANY (ARRAY['DUPLICATE'::text, 'CREATED_IN_ERROR'::text, 'CLIENT_REQUEST'::text])) AND ("paidCents" = 0))))
);

CREATE TABLE "InvoiceBatch" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "actorId" text NOT NULL,
    "idempotencyKey" text NOT NULL,
    fingerprint text NOT NULL,
    result jsonb NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "InvoiceBatch_request_check" CHECK (((length("idempotencyKey") BETWEEN 8 AND 150) AND (fingerprint ~ '^[a-f0-9]{64}$'::text) AND (jsonb_typeof(result) = 'object'::text)))
);

CREATE TABLE "InvoiceCharge" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "invoiceId" text NOT NULL,
    "jobId" text NOT NULL,
    "invoiceJobId" text NOT NULL,
    kind text NOT NULL,
    "claimKey" text,
    "taxBps" integer NOT NULL,
    "periodStart" timestamp(3) without time zone,
    "periodEnd" timestamp(3) without time zone,
    "subtotalCents" integer NOT NULL,
    "discountCents" integer NOT NULL,
    "taxCents" integer NOT NULL,
    "totalCents" integer NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "releasedAt" timestamp(3) without time zone,
    "installmentId" text,
    CONSTRAINT "InvoiceCharge_kind_check" CHECK (((kind = ANY (ARRAY['WHOLE_JOB'::text, 'PER_VISIT'::text, 'FIXED_PERIOD'::text, 'LEGACY'::text, 'INSTALLMENT'::text])) AND (((kind = 'WHOLE_JOB'::text) AND ("claimKey" IS NOT NULL) AND ("claimKey" = ('single:'::text || "jobId")) AND ("periodStart" IS NULL) AND ("periodEnd" IS NULL) AND ("installmentId" IS NULL)) OR ((kind = 'INSTALLMENT'::text) AND ("installmentId" IS NOT NULL) AND ("claimKey" = ('installment:'::text || "installmentId")) AND ("periodStart" IS NULL) AND ("periodEnd" IS NULL)) OR ((kind <> ALL (ARRAY['WHOLE_JOB'::text, 'INSTALLMENT'::text])) AND ("claimKey" IS NULL) AND ("installmentId" IS NULL))))),
    CONSTRAINT "InvoiceCharge_money_check" CHECK ((("subtotalCents" >= 0) AND ("discountCents" BETWEEN 0 AND "subtotalCents") AND ("taxCents" >= 0) AND ("taxBps" BETWEEN 0 AND 10000) AND (("totalCents")::bigint = ((("subtotalCents")::bigint - "discountCents") + "taxCents")))),
    CONSTRAINT "InvoiceCharge_period_check" CHECK (((("periodStart" IS NULL) AND ("periodEnd" IS NULL) AND (kind <> 'FIXED_PERIOD'::text)) OR (("periodStart" IS NOT NULL) AND ("periodEnd" IS NOT NULL) AND ("periodStart" < "periodEnd"))))
);

CREATE TABLE "InvoiceCollectionClosure" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "invoiceId" text NOT NULL,
    reason text NOT NULL,
    "closedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "closedById" text NOT NULL,
    "reopenedAt" timestamp(3) without time zone,
    "reopenedById" text,
    "reopenReason" text,
    CONSTRAINT "InvoiceCollectionClosure_record_check" CHECK (((length(btrim(reason)) BETWEEN 1 AND 500) AND (reason = btrim(reason)) AND ((("reopenedAt" IS NULL) AND ("reopenedById" IS NULL) AND ("reopenReason" IS NULL)) OR (("reopenedAt" IS NOT NULL) AND ("reopenedById" IS NOT NULL) AND ("reopenedAt" >= "closedAt") AND (("reopenReason" IS NULL) OR ((length(btrim("reopenReason")) BETWEEN 1 AND 500) AND ("reopenReason" = btrim("reopenReason"))))))))
);

CREATE TABLE "InvoiceDelivery" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "actorId" text NOT NULL,
    method text NOT NULL,
    "attachPdf" boolean DEFAULT false NOT NULL,
    "labelFormat" text,
    "idempotencyKey" text NOT NULL,
    fingerprint text NOT NULL,
    result jsonb NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "InvoiceDelivery_method_check" CHECK ((((method = 'EMAIL'::text) AND ("labelFormat" IS NULL)) OR ((method = 'PRINT'::text) AND (NOT "attachPdf") AND ("labelFormat" = ANY (ARRAY['AVERY_5160'::text, 'AVERY_7160'::text, 'ENVELOPE_10'::text]))))),
    CONSTRAINT "InvoiceDelivery_record_check" CHECK (((char_length("idempotencyKey") BETWEEN 8 AND 150) AND (fingerprint ~ '^[a-f0-9]{64}$'::text) AND (jsonb_typeof(result) = 'object'::text)))
);

CREATE TABLE "InvoiceDeliveryItem" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "deliveryId" text NOT NULL,
    method text NOT NULL,
    "invoiceId" text NOT NULL,
    "clientId" text NOT NULL,
    "position" integer NOT NULL,
    "statusBefore" text NOT NULL,
    outcome text NOT NULL,
    reason text,
    "outboxEventId" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "InvoiceDeliveryItem_outcome_check" CHECK ((("position" BETWEEN 0 AND 99) AND ("statusBefore" = ANY (ARRAY['DRAFT'::text, 'ISSUED'::text, 'PARTIALLY_PAID'::text, 'PAID'::text, 'VOID'::text, 'BAD_DEBT'::text])) AND (((method = 'EMAIL'::text) AND (outcome = ANY (ARRAY['ISSUED_AND_QUEUED'::text, 'QUEUED'::text, 'SKIPPED'::text]))) OR ((method = 'PRINT'::text) AND (outcome = ANY (ARRAY['PRINTED'::text, 'SKIPPED'::text])))) AND ((outcome = 'SKIPPED'::text) = (reason IS NOT NULL)) AND ((outcome = ANY (ARRAY['ISSUED_AND_QUEUED'::text, 'QUEUED'::text])) = ("outboxEventId" IS NOT NULL)) AND ((outcome <> 'ISSUED_AND_QUEUED'::text) OR ("statusBefore" = 'DRAFT'::text)) AND ((outcome <> ALL (ARRAY['QUEUED'::text, 'PRINTED'::text])) OR ("statusBefore" = ANY (ARRAY['ISSUED'::text, 'PARTIALLY_PAID'::text]))) AND ((reason IS NULL) OR (reason ~ '^[A-Z_]{3,60}$'::text))))
);

CREATE TABLE "InvoiceJob" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "clientId" text NOT NULL,
    "invoiceId" text NOT NULL,
    "jobId" text NOT NULL,
    "propertyId" text,
    "jobNumber" integer,
    "serviceAddress" jsonb,
    "snapshotOrigin" text NOT NULL,
    "subtotalCents" integer NOT NULL,
    "discountCents" integer NOT NULL,
    "taxCents" integer NOT NULL,
    "totalCents" integer NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "InvoiceJob_money_check" CHECK ((("subtotalCents" >= 0) AND ("discountCents" BETWEEN 0 AND "subtotalCents") AND ("taxCents" >= 0) AND (("totalCents")::bigint = ((("subtotalCents")::bigint - "discountCents") + "taxCents")))),
    CONSTRAINT "InvoiceJob_snapshot_check" CHECK (((("snapshotOrigin" = 'LEGACY_UNKNOWN'::text) AND ("jobNumber" IS NULL) AND ("serviceAddress" IS NULL)) OR (("snapshotOrigin" = 'CREATION'::text) AND ("jobNumber" IS NOT NULL) AND ("jobNumber" > 0) AND (("serviceAddress" IS NULL) OR (jsonb_typeof("serviceAddress") = 'object'::text)))))
);

CREATE TABLE "InvoiceLineItem" (
    id text NOT NULL,
    "invoiceId" text NOT NULL,
    name text NOT NULL,
    quantity numeric(12,3) NOT NULL,
    "unitPriceCents" integer NOT NULL,
    "unitCostCents" integer DEFAULT 0 NOT NULL,
    "totalCents" integer NOT NULL,
    "position" integer NOT NULL,
    taxable boolean DEFAULT true NOT NULL,
    "serviceDate" timestamp(3) without time zone,
    "sourceVisitId" text,
    "chargeId" text,
    "dueCents" integer,
    CONSTRAINT "InvoiceLineItem_amounts_check" CHECK (((quantity > (0)::numeric) AND ("unitCostCents" >= 0) AND ("unitPriceCents" BETWEEN '-100000000'::integer AND 100000000) AND ((("unitPriceCents" >= 0) AND ("totalCents" >= 0)) OR (("unitPriceCents" < 0) AND ("totalCents" <= 0))))),
    CONSTRAINT "InvoiceLineItem_due_check" CHECK ((("dueCents" IS NULL) OR (("totalCents" >= 0) AND ("dueCents" BETWEEN 0 AND "totalCents")) OR (("totalCents" < 0) AND ("dueCents" BETWEEN "totalCents" AND 0))))
);

CREATE TABLE "InvoiceVisit" (
    "visitId" text NOT NULL,
    "companyId" text NOT NULL,
    "invoiceId" text NOT NULL,
    "serviceDate" timestamp(3) without time zone NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "chargeId" text,
    "jobId" text,
    CONSTRAINT "InvoiceVisit_source_pair_check" CHECK (((("chargeId" IS NULL) AND ("jobId" IS NULL)) OR (("chargeId" IS NOT NULL) AND ("jobId" IS NOT NULL))))
);

CREATE TABLE "InvoiceVisitRelease" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "invoiceId" text NOT NULL,
    "visitId" text NOT NULL,
    "jobId" text,
    "chargeId" text,
    "serviceDate" timestamp(3) without time zone NOT NULL,
    "reservedAt" timestamp(3) without time zone NOT NULL,
    "releasedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "InvoicingMutation" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    key text NOT NULL,
    fingerprint text NOT NULL,
    result jsonb NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "InvoicingMutation_request_check" CHECK (((length(key) BETWEEN 8 AND 150) AND (fingerprint ~ '^[a-f0-9]{64}$'::text) AND (jsonb_typeof(result) = 'object'::text)))
);

CREATE TABLE "InvoicingReminder" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "jobId" text NOT NULL,
    "planId" text,
    "planVersion" integer,
    source text NOT NULL,
    "sourceKey" text NOT NULL,
    "dueDate" text NOT NULL,
    coverage text NOT NULL,
    "visitId" text,
    "coverageStartDate" text,
    "coverageEndDate" text,
    "coverageTimeZone" text,
    "periodStart" timestamp(3) without time zone,
    "periodEnd" timestamp(3) without time zone,
    note text,
    "assigneeId" text,
    state text DEFAULT 'OPEN'::text NOT NULL,
    "manuallyEdited" boolean DEFAULT false NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    "invoiceId" text,
    "resolutionReason" text,
    "resolvedAt" timestamp(3) without time zone,
    "resolvedById" text,
    "createdById" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "InvoicingReminder_coverage_check" CHECK ((((coverage = 'JOB'::text) AND ("visitId" IS NULL) AND ("coverageStartDate" IS NULL) AND ("coverageEndDate" IS NULL) AND ("coverageTimeZone" IS NULL) AND ("periodStart" IS NULL) AND ("periodEnd" IS NULL)) OR ((coverage = 'VISIT'::text) AND ("visitId" IS NOT NULL) AND ("coverageStartDate" IS NULL) AND ("coverageEndDate" IS NULL) AND ("coverageTimeZone" IS NULL) AND ("periodStart" IS NULL) AND ("periodEnd" IS NULL)) OR ((coverage = 'PERIOD'::text) AND ("visitId" IS NULL) AND ("coverageStartDate" IS NOT NULL) AND ("coverageEndDate" IS NOT NULL) AND ("coverageTimeZone" IS NOT NULL) AND (length("coverageTimeZone") > 0) AND ("periodStart" IS NOT NULL) AND ("periodEnd" IS NOT NULL) AND ("periodEnd" > "periodStart") AND (("periodEnd" - "periodStart") <= '366 days'::interval) AND ("coverageStartDate" < "coverageEndDate") AND ("coverageStartDate" ~ '^\d{4}-\d{2}-\d{2}$'::text) AND ("coverageEndDate" ~ '^\d{4}-\d{2}-\d{2}$'::text) AND ((("coverageStartDate")::date)::text = "coverageStartDate") AND ((("coverageEndDate")::date)::text = "coverageEndDate") AND ("coverageStartDate" >= '1900-01-01'::text) AND ("coverageEndDate" <= '2200-12-31'::text)))),
    CONSTRAINT "InvoicingReminder_due_date_check" CHECK ((("dueDate" ~ '^\d{4}-\d{2}-\d{2}$'::text) AND ((("dueDate")::date)::text = "dueDate") AND ("dueDate" BETWEEN '1900-01-01'::text AND '2200-12-31'::text))),
    CONSTRAINT "InvoicingReminder_identity_check" CHECK (((version > 0) AND (source = ANY (ARRAY['MANUAL'::text, 'AFTER_VISIT'::text, 'LATE_VISIT'::text, 'ON_CLOSE'::text, 'CALENDAR'::text])) AND (length("sourceKey") BETWEEN 1 AND 300) AND ((("planId" IS NULL) AND ("planVersion" IS NULL)) OR (("planId" IS NOT NULL) AND ("planVersion" IS NOT NULL) AND ("planVersion" > 0))))),
    CONSTRAINT "InvoicingReminder_resolution_check" CHECK ((((state = 'OPEN'::text) AND ("invoiceId" IS NULL) AND ("resolvedAt" IS NULL) AND ("resolvedById" IS NULL) AND ("resolutionReason" IS NULL)) OR ((state = 'INVOICED'::text) AND ("invoiceId" IS NOT NULL) AND ("resolvedAt" IS NOT NULL) AND ("resolvedById" IS NOT NULL) AND ("resolutionReason" IS NOT NULL) AND (length(btrim("resolutionReason")) > 0)) OR ((state = ANY (ARRAY['DISMISSED'::text, 'CANCELED'::text])) AND ("invoiceId" IS NULL) AND ("resolvedAt" IS NOT NULL) AND ("resolvedById" IS NOT NULL) AND ("resolutionReason" IS NOT NULL) AND (length(btrim("resolutionReason")) > 0)))),
    CONSTRAINT "InvoicingReminder_source_check" CHECK ((((source = 'CALENDAR'::text) AND (coverage = 'PERIOD'::text) AND ("planId" IS NOT NULL)) OR ((source = ANY (ARRAY['AFTER_VISIT'::text, 'LATE_VISIT'::text])) AND (coverage = 'VISIT'::text)) OR (source = ANY (ARRAY['MANUAL'::text, 'ON_CLOSE'::text]))))
);

CREATE TABLE "InvoicingReminderInvoice" (
    "companyId" text NOT NULL,
    "reminderId" text NOT NULL,
    "jobId" text NOT NULL,
    "invoiceId" text NOT NULL
);

CREATE TABLE "InvoicingSettings" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    "defaultAssigneeId" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "residentialTermKey" text DEFAULT 'DUE_ON_RECEIPT'::text NOT NULL,
    "commercialTermKey" text DEFAULT 'NET_30'::text NOT NULL,
    "statementOrder" text DEFAULT 'NEWEST_FIRST'::text NOT NULL,
    "statementDisclaimer" text,
    CONSTRAINT "InvoicingSettings_statement_check" CHECK ((("statementOrder" = ANY (ARRAY['NEWEST_FIRST'::text, 'OLDEST_FIRST'::text])) AND (("statementDisclaimer" IS NULL) OR (("statementDisclaimer" = btrim("statementDisclaimer")) AND (length("statementDisclaimer") BETWEEN 1 AND 5000))))),
    CONSTRAINT "InvoicingSettings_term_keys_check" CHECK ((("residentialTermKey" ~ '^(DUE_ON_RECEIPT|NET_(7|15|30|45|60)|END_OF_MONTH|END_OF_NEXT_MONTH|custom:[a-z0-9]{8,64})$'::text) AND ("commercialTermKey" ~ '^(DUE_ON_RECEIPT|NET_(7|15|30|45|60)|END_OF_MONTH|END_OF_NEXT_MONTH|custom:[a-z0-9]{8,64})$'::text))),
    CONSTRAINT "InvoicingSettings_version_check" CHECK ((version > 0))
);

CREATE TABLE "ItemImage" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "uploadedById" text NOT NULL,
    "fileName" text NOT NULL,
    "contentType" text NOT NULL,
    size integer NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    "objectKey" text NOT NULL,
    "sealedKey" text,
    sha256 text,
    width integer,
    height integer,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "completedAt" timestamp(3) without time zone,
    CONSTRAINT "ItemImage_file_check" CHECK ((("contentType" = ANY (ARRAY['image/png'::text, 'image/jpeg'::text])) AND (size BETWEEN 1 AND 10485760) AND (length("fileName") BETWEEN 1 AND 200) AND (status = ANY (ARRAY['PENDING'::text, 'READY'::text])))),
    CONSTRAINT "ItemImage_sealed_check" CHECK ((((status = 'PENDING'::text) AND ("sealedKey" IS NULL) AND (sha256 IS NULL) AND (width IS NULL) AND (height IS NULL) AND ("completedAt" IS NULL)) OR ((status = 'READY'::text) AND ("sealedKey" IS NOT NULL) AND (sha256 ~ '^[0-9a-f]{64}$'::text) AND (width > 0) AND (height > 0) AND ("completedAt" IS NOT NULL))))
);

CREATE TABLE "Job" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    number integer NOT NULL,
    "clientId" text NOT NULL,
    "propertyId" text,
    "quoteId" text,
    title text NOT NULL,
    description text,
    status "JobStatus" DEFAULT 'ACTIVE'::"JobStatus" NOT NULL,
    "recurringRule" text,
    "taxBps" integer DEFAULT 0 NOT NULL,
    "discountCents" integer DEFAULT 0 NOT NULL,
    "subtotalCents" integer NOT NULL,
    "taxCents" integer NOT NULL,
    "totalCents" integer NOT NULL,
    "completedAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "billingBasis" "BillingBasis" DEFAULT 'MANUAL'::"BillingBasis" NOT NULL,
    "salespersonId" text,
    "discountBps" integer,
    "taxComponents" jsonb,
    "taxName" text,
    "bookedAt" timestamp(3) without time zone,
    CONSTRAINT "Job_discount_percent_check" CHECK ((("discountBps" IS NULL) OR (("discountBps" BETWEEN 1 AND 10000) AND ("discountCents" = (((("subtotalCents")::bigint * "discountBps") + 5000) / 10000))))),
    CONSTRAINT "Job_money_check" CHECK ((("subtotalCents" >= 0) AND ("discountCents" >= 0) AND ("discountCents" <= "subtotalCents") AND ("taxBps" BETWEEN 0 AND 10000) AND ("taxCents" >= 0) AND ("totalCents" = (("subtotalCents" - "discountCents") + "taxCents")))),
    CONSTRAINT "Job_tax_snapshot_check" CHECK (((("taxName" IS NULL) = ("taxComponents" IS NULL)) AND (("taxName" IS NULL) OR ((length("taxName") BETWEEN 1 AND 60) AND fieldwork_tax_components_valid("taxComponents", "taxBps")))))
);

CREATE TABLE "JobChecklistBinding" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "jobId" text NOT NULL,
    "templateId" text NOT NULL,
    "templateRevisionId" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "JobFollowUp" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "jobId" text NOT NULL,
    "outboxId" text NOT NULL,
    automatic boolean NOT NULL,
    "sentById" text,
    survey boolean NOT NULL,
    question text,
    "tokenHash" text,
    "tokenExpiresAt" timestamp(3) without time zone,
    score integer,
    comment text,
    "respondedAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "JobFollowUp_shape_check" CHECK (((automatic = ("sentById" IS NULL)) AND (survey = (question IS NOT NULL)) AND ((question IS NULL) OR ((char_length(btrim(question)) BETWEEN 1 AND 200) AND (question !~ '[\r\n]'::text))) AND (("tokenHash" IS NULL) = ("tokenExpiresAt" IS NULL)) AND (("tokenHash" IS NULL) OR (survey AND ("tokenHash" ~ '^[0-9a-f]{64}$'::text))) AND ((score IS NULL) = ("respondedAt" IS NULL)) AND ((score IS NULL) OR (("tokenHash" IS NOT NULL) AND (score BETWEEN 0 AND 10))) AND ((comment IS NULL) OR ((score IS NOT NULL) AND (char_length(btrim(comment)) BETWEEN 1 AND 2000)))))
);

CREATE TABLE "JobInstallment" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "jobId" text NOT NULL,
    "position" integer NOT NULL,
    description text NOT NULL,
    kind text NOT NULL,
    value integer NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "JobInstallment_definition_check" CHECK ((("position" BETWEEN 1 AND 20) AND (length(btrim(description)) BETWEEN 1 AND 200) AND (((kind = 'PERCENT'::text) AND (value BETWEEN 1 AND 9999)) OR ((kind = 'FIXED'::text) AND (value BETWEEN 1 AND 2000000000)))))
);

CREATE TABLE "JobInvoicingPlan" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "jobId" text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    origin text DEFAULT 'EXPLICIT'::text NOT NULL,
    mode text NOT NULL,
    "startDate" text,
    "endDate" text,
    custom jsonb,
    "timeZone" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "JobInvoicingPlan_custom_check" CHECK ((((mode = 'CUSTOM'::text) AND (custom IS NOT NULL) AND (jsonb_typeof(custom) = 'object'::text)) OR ((mode <> 'CUSTOM'::text) AND (custom IS NULL)))),
    CONSTRAINT "JobInvoicingPlan_dates_check" CHECK (((("startDate" IS NULL) OR (("startDate" ~ '^\d{4}-\d{2}-\d{2}$'::text) AND ((("startDate")::date)::text = "startDate") AND ("startDate" BETWEEN '1900-01-01'::text AND '2200-12-31'::text))) AND (("endDate" IS NULL) OR (("endDate" ~ '^\d{4}-\d{2}-\d{2}$'::text) AND ((("endDate")::date)::text = "endDate") AND ("endDate" BETWEEN '1900-01-01'::text AND '2200-12-31'::text))) AND (((mode = ANY (ARRAY['MONTH_END'::text, 'CUSTOM'::text])) AND ("startDate" IS NOT NULL) AND (("endDate" IS NULL) OR (("endDate" >= "startDate") AND (("endDate")::date <= ((("startDate")::date + '5 years'::interval))::date)))) OR ((mode = 'ON_CLOSE'::text) AND ("endDate" IS NULL)) OR ((mode = ANY (ARRAY['NONE'::text, 'AFTER_VISIT'::text])) AND ("startDate" IS NULL) AND ("endDate" IS NULL))))),
    CONSTRAINT "JobInvoicingPlan_identity_check" CHECK (((version > 0) AND (origin = ANY (ARRAY['DEFAULT'::text, 'EXPLICIT'::text])) AND (mode = ANY (ARRAY['NONE'::text, 'AFTER_VISIT'::text, 'ON_CLOSE'::text, 'MONTH_END'::text, 'CUSTOM'::text])) AND (length("timeZone") > 0)))
);

CREATE TABLE "JobLineItem" (
    id text NOT NULL,
    "jobId" text NOT NULL,
    name text NOT NULL,
    quantity numeric(12,3) NOT NULL,
    "unitPriceCents" integer NOT NULL,
    "unitCostCents" integer DEFAULT 0 NOT NULL,
    "totalCents" integer NOT NULL,
    "position" integer NOT NULL,
    taxable boolean DEFAULT true NOT NULL,
    "imageId" text,
    CONSTRAINT "JobLineItem_amounts_check" CHECK (((quantity > (0)::numeric) AND ("unitCostCents" >= 0) AND ("unitPriceCents" BETWEEN '-100000000'::integer AND 100000000) AND ((("unitPriceCents" >= 0) AND ("totalCents" >= 0)) OR (("unitPriceCents" < 0) AND ("totalCents" <= 0)))))
);

CREATE TABLE "JobProfitFlag" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "jobId" text NOT NULL,
    "marginBps" integer NOT NULL,
    "thresholdBps" integer NOT NULL,
    "flaggedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "JobProfitFlag_margin_check" CHECK ((("thresholdBps" BETWEEN 1 AND 10000) AND ("marginBps" < "thresholdBps")))
);

CREATE TABLE "JobSignature" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "jobId" text NOT NULL,
    "signerName" text NOT NULL,
    image bytea NOT NULL,
    "imageType" text NOT NULL,
    snapshot jsonb NOT NULL,
    "signedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "recordedById" text NOT NULL,
    CONSTRAINT "JobSignature_content_check" CHECK (((length(btrim("signerName")) BETWEEN 1 AND 120) AND ("signerName" = btrim("signerName")) AND ("imageType" = 'image/png'::text) AND (octet_length(image) BETWEEN 67 AND 1048576) AND (SUBSTRING(image FROM 1 FOR 8) = '\x89504e470d0a1a0a'::bytea) AND (jsonb_typeof(snapshot) = 'object'::text)))
);

CREATE TABLE "LeadSource" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    name text NOT NULL,
    "normalizedName" text NOT NULL,
    active boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "LeadSource_name_check" CHECK (((length(btrim(name)) BETWEEN 1 AND 100) AND (length("normalizedName") > 0)))
);

CREATE TABLE "LegalAcknowledgment" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "versionId" text NOT NULL,
    "clientId" text NOT NULL,
    "portalAccessId" text NOT NULL,
    "acknowledgedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "LegalDocumentVersion" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    kind text NOT NULL,
    version integer NOT NULL,
    status text DEFAULT 'DRAFT'::text NOT NULL,
    title text NOT NULL,
    body text NOT NULL,
    "effectiveDate" text,
    "requiresAcknowledgment" boolean DEFAULT false NOT NULL,
    "changeSummary" text,
    "startedFrom" text NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "createdById" text NOT NULL,
    "updatedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedById" text NOT NULL,
    "publishedAt" timestamp(3) without time zone,
    "publishedById" text,
    CONSTRAINT "LegalDocumentVersion_record_check" CHECK (((kind = ANY (ARRAY['PRIVACY_POLICY'::text, 'CLIENT_HUB_TERMS'::text, 'DATA_RETENTION_POLICY'::text])) AND (status = ANY (ARRAY['DRAFT'::text, 'PUBLISHED'::text])) AND ("startedFrom" = ANY (ARRAY['STARTER'::text, 'BLANK'::text, 'PREVIOUS'::text])) AND (version >= 1) AND (revision >= 1) AND (title = btrim(title)) AND (length(title) BETWEEN 1 AND 200) AND (length(body) <= 60000) AND (("effectiveDate" IS NULL) OR ("effectiveDate" ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'::text)) AND (("changeSummary" IS NULL) OR (("changeSummary" = btrim("changeSummary")) AND (length("changeSummary") BETWEEN 1 AND 500))) AND (("requiresAcknowledgment" = false) OR (kind = 'CLIENT_HUB_TERMS'::text)))),
    CONSTRAINT "LegalDocumentVersion_status_check" CHECK ((((status = 'DRAFT'::text) AND ("publishedAt" IS NULL) AND ("publishedById" IS NULL)) OR ((status = 'PUBLISHED'::text) AND ("publishedAt" IS NOT NULL) AND ("publishedById" IS NOT NULL) AND ("effectiveDate" IS NOT NULL) AND (length(btrim(body)) >= 1) AND (POSITION(('[['::text) IN (title)) = 0) AND (POSITION(('[['::text) IN (body)) = 0))))
);

CREATE TABLE "MfaChallenge" (
    id text NOT NULL,
    "userId" text NOT NULL,
    "tokenHash" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "expiresAt" timestamp(3) without time zone NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    "usedAt" timestamp(3) without time zone,
    CONSTRAINT "MfaChallenge_state_check" CHECK ((("tokenHash" ~ '^[0-9a-f]{64}$'::text) AND ("expiresAt" > "createdAt") AND ("expiresAt" <= ("createdAt" + '00:10:00'::interval)) AND (attempts BETWEEN 0 AND 5)))
);

CREATE TABLE "MfaRecoveryCode" (
    id text NOT NULL,
    "userId" text NOT NULL,
    "codeHash" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "usedAt" timestamp(3) without time zone,
    CONSTRAINT "MfaRecoveryCode_hash_check" CHECK (("codeHash" ~ '^[0-9a-f]{64}$'::text))
);

CREATE TABLE "Note" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "jobId" text,
    "authorId" text NOT NULL,
    body text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    fingerprint text,
    "idempotencyKey" text,
    "clientId" text,
    "deletedAt" timestamp(3) without time zone,
    "deletedById" text,
    "editedAt" timestamp(3) without time zone,
    "editedById" text,
    "invoiceId" text,
    linked boolean DEFAULT true NOT NULL,
    "pinnedAt" timestamp(3) without time zone,
    "quoteId" text,
    "requestId" text,
    "linkedTo" text[] DEFAULT '{}'::text[] NOT NULL,
    CONSTRAINT "Note_body_check" CHECK ((length(btrim(body)) BETWEEN 1 AND 10000)),
    CONSTRAINT "Note_idempotency_check" CHECK (((("idempotencyKey" IS NULL) = (fingerprint IS NULL)) AND COALESCE((length("idempotencyKey") BETWEEN 8 AND 150), true))),
    CONSTRAINT "Note_linked_to_check" CHECK (((array_position("linkedTo", NULL::text) IS NULL) AND (cardinality("linkedTo") <= 4) AND ((("clientId" IS NOT NULL) AND ("linkedTo" <@ ARRAY['REQUEST'::text, 'QUOTE'::text, 'JOB'::text, 'INVOICE'::text])) OR (("requestId" IS NOT NULL) AND ("linkedTo" <@ ARRAY['QUOTE'::text, 'JOB'::text, 'INVOICE'::text])) OR (("quoteId" IS NOT NULL) AND ("linkedTo" <@ ARRAY['JOB'::text, 'INVOICE'::text])) OR (("jobId" IS NOT NULL) AND ("linkedTo" <@ ARRAY['INVOICE'::text])) OR (("invoiceId" IS NOT NULL) AND (cardinality("linkedTo") = 0))) AND (("invoiceId" IS NOT NULL) OR ("deletedAt" IS NOT NULL) OR (linked = (cardinality("linkedTo") > 0))))),
    CONSTRAINT "Note_owner_check" CHECK ((num_nonnulls("jobId", "clientId", "requestId", "quoteId", "invoiceId") = 1)),
    CONSTRAINT "Note_state_check" CHECK (((("editedAt" IS NULL) = ("editedById" IS NULL)) AND (("deletedAt" IS NULL) = ("deletedById" IS NULL)) AND (("pinnedAt" IS NULL) OR (("clientId" IS NOT NULL) AND ("deletedAt" IS NULL)))))
);

CREATE TABLE "NoteMention" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "noteId" text NOT NULL,
    "userId" text NOT NULL,
    "viaAdmins" boolean DEFAULT false NOT NULL,
    "mentionedById" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "readAt" timestamp(3) without time zone,
    CONSTRAINT "NoteMention_read_check" CHECK ((("readAt" IS NULL) OR ("readAt" >= ("createdAt" - '00:01:00'::interval))))
);

CREATE TABLE "OnlinePayment" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "invoiceId" text,
    "clientId" text NOT NULL,
    provider text NOT NULL,
    "sessionId" text NOT NULL,
    "amountCents" integer NOT NULL,
    currency text NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    method text,
    "providerPaymentId" text,
    "failureCode" text,
    "reviewReason" text,
    "paymentId" text,
    "expiresAt" timestamp(3) without time zone NOT NULL,
    "completedAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "quoteId" text,
    "depositId" text,
    CONSTRAINT "OnlinePayment_state_check" CHECK (COALESCE(((status = ANY (ARRAY['PENDING'::text, 'SUCCEEDED'::text, 'REVIEW'::text, 'FAILED'::text, 'CANCELED'::text, 'EXPIRED'::text])) AND ("amountCents" > 0) AND ("amountCents" <= 100000000) AND (currency ~ '^[A-Z]{3}$'::text) AND (provider ~ '^[a-z][a-z0-9_]{1,30}$'::text) AND (length("sessionId") BETWEEN 8 AND 200) AND ((status = 'SUCCEEDED'::text) = (("paymentId" IS NOT NULL) OR ("depositId" IS NOT NULL))) AND ((status = 'PENDING'::text) = ("completedAt" IS NULL)) AND ((status = 'REVIEW'::text) = ("reviewReason" IS NOT NULL)) AND (("failureCode" IS NULL) OR (status = 'FAILED'::text)) AND ((method IS NULL) OR (method ~ '^[A-Z_]{2,20}$'::text)) AND (("providerPaymentId" IS NULL) OR (length("providerPaymentId") BETWEEN 1 AND 200))), false)),
    CONSTRAINT "OnlinePayment_target_check" CHECK (COALESCE(((("invoiceId" IS NULL) <> ("quoteId" IS NULL)) AND (("paymentId" IS NULL) OR ("invoiceId" IS NOT NULL)) AND (("depositId" IS NULL) OR ("quoteId" IS NOT NULL))), false))
);

CREATE TABLE "OpportunityTask" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "requestId" text,
    "quoteId" text,
    title text NOT NULL,
    instructions text,
    "ownerId" text,
    "dueOn" text,
    "completedAt" timestamp(3) without time zone,
    "completedById" text,
    "createdById" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "OpportunityTask_content_check" CHECK (((("requestId" IS NULL) <> ("quoteId" IS NULL)) AND (length(title) BETWEEN 1 AND 120) AND (title = btrim(title)) AND (COALESCE(length(instructions), 1) BETWEEN 1 AND 2000) AND (("dueOn" IS NULL) OR ("dueOn" ~ '^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$'::text)) AND (("completedAt" IS NULL) = ("completedById" IS NULL))))
);

CREATE TABLE "OutboxEvent" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    type text NOT NULL,
    payload jsonb NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    "leaseToken" text,
    "leaseUntil" timestamp(3) without time zone,
    "lastError" text,
    "availableAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "processedAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "PasswordReset" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "userId" text NOT NULL,
    "requestedById" text,
    "tokenHash" text,
    "requestedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "expiresAt" timestamp(3) without time zone NOT NULL,
    "tokenIssuedAt" timestamp(3) without time zone,
    "usedAt" timestamp(3) without time zone,
    "revokedAt" timestamp(3) without time zone,
    CONSTRAINT "PasswordReset_state_check" CHECK ((("expiresAt" > "requestedAt") AND ("expiresAt" <= ("requestedAt" + '24:00:00'::interval)) AND (("tokenHash" IS NULL) OR ("tokenHash" ~ '^[0-9a-f]{64}$'::text)) AND (("tokenHash" IS NULL) = ("tokenIssuedAt" IS NULL)) AND (("usedAt" IS NULL) OR ("tokenHash" IS NOT NULL)) AND (NOT (("usedAt" IS NOT NULL) AND ("revokedAt" IS NOT NULL))) AND (("requestedById" IS NULL) OR ("requestedById" <> "userId"))))
);

CREATE TABLE "Payment" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "invoiceId" text NOT NULL,
    "amountCents" integer NOT NULL,
    method text NOT NULL,
    reference text,
    "idempotencyKey" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "clientPaymentId" text,
    CONSTRAINT "Payment_amount_check" CHECK (("amountCents" > 0))
);

CREATE TABLE "PaymentProviderEvent" (
    id text NOT NULL,
    provider text NOT NULL,
    "eventId" text NOT NULL,
    type text NOT NULL,
    "onlinePaymentId" text,
    outcome text NOT NULL,
    "payloadSha256" text NOT NULL,
    "receivedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "PaymentProviderEvent_check" CHECK (COALESCE(((provider ~ '^[a-z][a-z0-9_]{1,30}$'::text) AND (length("eventId") BETWEEN 1 AND 200) AND (type ~ '^[a-z_.]{3,60}$'::text) AND (outcome = ANY (ARRAY['APPLIED'::text, 'REVIEW'::text, 'FAILED'::text, 'CANCELED'::text, 'EXPIRED'::text, 'IGNORED'::text, 'UNKNOWN_SESSION'::text])) AND ("payloadSha256" ~ '^[0-9a-f]{64}$'::text)), false))
);

CREATE TABLE "PaymentRefund" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "paymentId" text NOT NULL,
    "invoiceId" text NOT NULL,
    "amountCents" integer NOT NULL,
    method text NOT NULL,
    reference text,
    note text,
    "refundedAt" timestamp(3) without time zone NOT NULL,
    "idempotencyKey" text NOT NULL,
    "createdById" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "PaymentRefund_record_check" CHECK ((("amountCents" BETWEEN 1 AND 100000000) AND (method = ANY (ARRAY['CASH'::text, 'CHECK'::text, 'BANK_TRANSFER'::text, 'CARD'::text, 'OTHER'::text])) AND (length("idempotencyKey") BETWEEN 8 AND 150) AND ((reference IS NULL) OR (length(reference) BETWEEN 1 AND 300)) AND ((note IS NULL) OR (length(note) BETWEEN 1 AND 1000))))
);

CREATE TABLE "PaymentTerm" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    name text NOT NULL,
    days integer NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "PaymentTerm_record_check" CHECK (((name = btrim(name)) AND (length(name) BETWEEN 1 AND 60) AND (days BETWEEN 0 AND 365)))
);

CREATE TABLE "PayrollBatch" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "actorId" text NOT NULL,
    "actorName" text NOT NULL,
    "idempotencyKey" text NOT NULL,
    "throughDate" text NOT NULL,
    "cutoffAt" timestamp(3) without time zone NOT NULL,
    "includeTime" boolean NOT NULL,
    "userIds" jsonb NOT NULL,
    "timeEntries" jsonb NOT NULL,
    "expenseItems" jsonb NOT NULL,
    "timeCostCents" double precision NOT NULL,
    "payableSeconds" double precision NOT NULL,
    "expenseCents" double precision NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "PayrollBatch_selection_check" CHECK (((length("actorName") > 0) AND (jsonb_typeof("userIds") = 'array'::text) AND (jsonb_array_length("userIds") BETWEEN 1 AND 100) AND (jsonb_typeof("timeEntries") = 'array'::text) AND (jsonb_typeof("expenseItems") = 'array'::text) AND (jsonb_array_length("expenseItems") <= 500) AND ("includeTime" OR ((jsonb_array_length("timeEntries") = 0) AND ("timeCostCents" = (0)::double precision) AND ("payableSeconds" = (0)::double precision))) AND ("throughDate" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'::text) AND ((("throughDate")::date)::text = "throughDate"))),
    CONSTRAINT "PayrollBatch_totals_check" CHECK ((("timeCostCents" BETWEEN (0)::double precision AND ('9007199254740991'::bigint)::double precision) AND ("timeCostCents" = trunc("timeCostCents")) AND ("expenseCents" BETWEEN (0)::double precision AND ('9007199254740991'::bigint)::double precision) AND ("expenseCents" = trunc("expenseCents")) AND ("payableSeconds" BETWEEN (0)::double precision AND ('9007199254740991'::bigint)::double precision) AND ("payableSeconds" = trunc("payableSeconds"))))
);

CREATE TABLE "PipelineCustomStage" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    section text NOT NULL,
    name text NOT NULL,
    "afterStage" text NOT NULL,
    "position" integer NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "PipelineCustomStage_after_check" CHECK ((((section = 'REQUEST'::text) AND ("afterStage" = ANY (ARRAY['NEW_REQUEST'::text, 'ASSESSMENT_UNSCHEDULED'::text, 'ASSESSMENT_SCHEDULED'::text, 'ASSESSMENT_COMPLETED'::text]))) OR ((section = 'QUOTE'::text) AND ("afterStage" = ANY (ARRAY['DRAFT_QUOTE'::text, 'AWAITING_RESPONSE'::text, 'CHANGES_REQUESTED'::text]))))),
    CONSTRAINT "PipelineCustomStage_name_check" CHECK (((name = btrim(name)) AND (length(name) BETWEEN 1 AND 40))),
    CONSTRAINT "PipelineCustomStage_position_check" CHECK (("position" >= 0)),
    CONSTRAINT "PipelineCustomStage_section_check" CHECK ((section = ANY (ARRAY['REQUEST'::text, 'QUOTE'::text])))
);

CREATE TABLE "PipelinePlacement" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "requestId" text,
    "quoteId" text,
    "stageId" text NOT NULL,
    "systemStage" text NOT NULL,
    "placedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "placedById" text NOT NULL,
    CONSTRAINT "PipelinePlacement_one_target_check" CHECK ((("requestId" IS NULL) <> ("quoteId" IS NULL))),
    CONSTRAINT "PipelinePlacement_system_stage_check" CHECK (("systemStage" = ANY (ARRAY['NEW_REQUEST'::text, 'ASSESSMENT_UNSCHEDULED'::text, 'ASSESSMENT_SCHEDULED'::text, 'ASSESSMENT_COMPLETED'::text, 'DRAFT_QUOTE'::text, 'AWAITING_RESPONSE'::text, 'CHANGES_REQUESTED'::text])))
);

CREATE TABLE "PortalAccess" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "clientId" text NOT NULL,
    "tokenHash" text NOT NULL,
    "expiresAt" timestamp(3) without time zone NOT NULL,
    "revokedAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "Product" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    name text NOT NULL,
    description text,
    type text DEFAULT 'SERVICE'::text NOT NULL,
    "unitPriceCents" integer NOT NULL,
    "unitCostCents" integer DEFAULT 0 NOT NULL,
    active boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    taxable boolean DEFAULT true NOT NULL,
    "imageId" text,
    "allowQuantity" boolean DEFAULT false NOT NULL,
    bookable boolean DEFAULT false NOT NULL,
    "bookingMinutes" integer,
    "maxQuantity" integer DEFAULT 1 NOT NULL,
    "minQuantity" integer DEFAULT 1 NOT NULL,
    CONSTRAINT "Product_amounts_check" CHECK ((("unitPriceCents" >= 0) AND ("unitCostCents" >= 0))),
    CONSTRAINT "Product_booking_check" CHECK (((("bookingMinutes" IS NULL) OR (("bookingMinutes" BETWEEN 15 AND 720) AND (("bookingMinutes" % 15) = 0))) AND ((NOT bookable) OR ("bookingMinutes" IS NOT NULL)) AND (("allowQuantity" AND ("minQuantity" BETWEEN 1 AND 99) AND ("maxQuantity" BETWEEN "minQuantity" AND 99)) OR ((NOT "allowQuantity") AND ("minQuantity" = 1) AND ("maxQuantity" = 1)))))
);

CREATE TABLE "Property" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "clientId" text NOT NULL,
    name text NOT NULL,
    address text NOT NULL,
    city text,
    "postalCode" text,
    "accessNotes" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "taxId" text,
    latitude double precision,
    longitude double precision,
    "locationSource" text,
    "locatedAt" timestamp(3) without time zone,
    "locationPlaceId" text,
    CONSTRAINT "Property_location_check" CHECK (COALESCE(((("locationSource" IS NULL) AND (latitude IS NULL) AND (longitude IS NULL) AND ("locatedAt" IS NULL) AND ("locationPlaceId" IS NULL)) OR (("locationSource" IS NOT NULL) AND ("locationSource" = 'NOT_FOUND'::text) AND (latitude IS NULL) AND (longitude IS NULL) AND ("locatedAt" IS NOT NULL) AND ("locationPlaceId" IS NULL)) OR (("locationSource" IS NOT NULL) AND ("locationSource" = ANY (ARRAY['MANUAL'::text, 'GEOCODED'::text])) AND (latitude IS NOT NULL) AND (longitude IS NOT NULL) AND (latitude BETWEEN ('-90'::integer)::double precision AND (90)::double precision) AND (longitude BETWEEN ('-180'::integer)::double precision AND (180)::double precision) AND ("locatedAt" IS NOT NULL) AND (("locationPlaceId" IS NULL) OR (("locationSource" = 'GEOCODED'::text) AND (length("locationPlaceId") BETWEEN 1 AND 512))))), false))
);

CREATE TABLE "Quote" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    number integer NOT NULL,
    "clientId" text NOT NULL,
    "propertyId" text,
    title text NOT NULL,
    description text,
    status "QuoteStatus" DEFAULT 'DRAFT'::"QuoteStatus" NOT NULL,
    "taxBps" integer DEFAULT 0 NOT NULL,
    "discountCents" integer DEFAULT 0 NOT NULL,
    "subtotalCents" integer NOT NULL,
    "taxCents" integer NOT NULL,
    "totalCents" integer NOT NULL,
    "dueAt" timestamp(3) without time zone,
    "sentAt" timestamp(3) without time zone,
    "approvedAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "depositCents" integer DEFAULT 0 NOT NULL,
    "depositKind" text DEFAULT 'NONE'::text NOT NULL,
    "depositValue" integer DEFAULT 0 NOT NULL,
    "changeRequest" text,
    "changesRequestedAt" timestamp(3) without time zone,
    "clientMessage" text,
    disclaimer text,
    "salespersonId" text,
    "showLineTotals" boolean DEFAULT true NOT NULL,
    "showQuantities" boolean DEFAULT true NOT NULL,
    "showTotals" boolean DEFAULT true NOT NULL,
    "showUnitPrices" boolean DEFAULT true NOT NULL,
    "discountBps" integer,
    "taxComponents" jsonb,
    "taxName" text,
    "scheduleDeposit" boolean DEFAULT false NOT NULL,
    "lostAt" timestamp(3) without time zone,
    "lostById" text,
    "lostReason" text,
    "showSignatureLine" boolean DEFAULT false NOT NULL,
    CONSTRAINT "Quote_change_request_check" CHECK (((("changeRequest" IS NULL) = ("changesRequestedAt" IS NULL)) AND (("changeRequest" IS NULL) OR (length("changeRequest") BETWEEN 1 AND 2000)))),
    CONSTRAINT "Quote_client_details_check" CHECK (((("clientMessage" IS NULL) OR (length("clientMessage") BETWEEN 1 AND 4000)) AND ((disclaimer IS NULL) OR (length(disclaimer) BETWEEN 1 AND 5000)))),
    CONSTRAINT "Quote_deposit_check" CHECK (((("depositKind" = 'NONE'::text) AND ("depositValue" = 0) AND ("depositCents" = 0)) OR (("depositKind" = 'FIXED'::text) AND ("depositValue" BETWEEN 1 AND 100000000) AND ("depositCents" = LEAST("depositValue", "totalCents"))) OR (("depositKind" = 'PERCENT'::text) AND ("depositValue" BETWEEN 1 AND 10000) AND ("depositCents" = (((("totalCents")::bigint * "depositValue") + 5000) / 10000))))),
    CONSTRAINT "Quote_discount_percent_check" CHECK ((("discountBps" IS NULL) OR (("discountBps" BETWEEN 1 AND 10000) AND ("discountCents" = (((("subtotalCents")::bigint * "discountBps") + 5000) / 10000))))),
    CONSTRAINT "Quote_lost_check" CHECK (((("lostAt" IS NULL) = ("lostById" IS NULL)) AND (("lostReason" IS NULL) OR ("lostAt" IS NOT NULL)) AND (("lostAt" IS NULL) OR (status = 'ARCHIVED'::"QuoteStatus")) AND (COALESCE(length("lostReason"), 1) BETWEEN 1 AND 200))),
    CONSTRAINT "Quote_money_check" CHECK ((("subtotalCents" >= 0) AND ("discountCents" >= 0) AND ("discountCents" <= "subtotalCents") AND ("taxBps" BETWEEN 0 AND 10000) AND ("taxCents" >= 0) AND ("totalCents" = (("subtotalCents" - "discountCents") + "taxCents")))),
    CONSTRAINT "Quote_tax_snapshot_check" CHECK (((("taxName" IS NULL) = ("taxComponents" IS NULL)) AND (("taxName" IS NULL) OR ((length("taxName") BETWEEN 1 AND 60) AND fieldwork_tax_components_valid("taxComponents", "taxBps")))))
);

CREATE TABLE "QuoteInstallment" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "quoteId" text NOT NULL,
    "position" integer NOT NULL,
    description text NOT NULL,
    kind text NOT NULL,
    value integer NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "QuoteInstallment_definition_check" CHECK ((("position" BETWEEN 1 AND 20) AND (length(btrim(description)) BETWEEN 1 AND 200) AND (((kind = 'PERCENT'::text) AND (value BETWEEN 1 AND 9999)) OR ((kind = 'FIXED'::text) AND (value BETWEEN 1 AND 2000000000)))))
);

CREATE TABLE "QuoteLineItem" (
    id text NOT NULL,
    "quoteId" text NOT NULL,
    name text NOT NULL,
    quantity numeric(12,3) NOT NULL,
    "unitPriceCents" integer NOT NULL,
    "unitCostCents" integer DEFAULT 0 NOT NULL,
    "totalCents" integer NOT NULL,
    "position" integer NOT NULL,
    taxable boolean DEFAULT true NOT NULL,
    optional boolean DEFAULT false NOT NULL,
    selected boolean DEFAULT true NOT NULL,
    "imageId" text,
    CONSTRAINT "QuoteLineItem_amounts_check" CHECK (((quantity > (0)::numeric) AND ("unitCostCents" >= 0) AND ("unitPriceCents" BETWEEN '-100000000'::integer AND 100000000) AND ((("unitPriceCents" >= 0) AND ("totalCents" >= 0)) OR (("unitPriceCents" < 0) AND ("totalCents" <= 0))))),
    CONSTRAINT "QuoteLineItem_discount_line_check" CHECK ((("unitPriceCents" >= 0) OR ((NOT optional) AND selected))),
    CONSTRAINT "QuoteLineItem_optional_selection_check" CHECK ((optional OR selected))
);

CREATE TABLE "QuoteTemplate" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    name text NOT NULL,
    title text NOT NULL,
    "clientMessage" text,
    disclaimer text,
    "depositKind" text DEFAULT 'NONE'::text NOT NULL,
    "depositValue" integer DEFAULT 0 NOT NULL,
    "createdById" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "QuoteTemplate_fields_check" CHECK (((length(btrim(name)) BETWEEN 1 AND 100) AND (length(btrim(title)) BETWEEN 1 AND 500) AND (("clientMessage" IS NULL) OR (length("clientMessage") BETWEEN 1 AND 4000)) AND ((disclaimer IS NULL) OR (length(disclaimer) BETWEEN 1 AND 5000)) AND ((("depositKind" = 'NONE'::text) AND ("depositValue" = 0)) OR (("depositKind" = 'FIXED'::text) AND ("depositValue" BETWEEN 1 AND 100000000)) OR (("depositKind" = 'PERCENT'::text) AND ("depositValue" BETWEEN 1 AND 10000)))))
);

CREATE TABLE "QuoteTemplateLine" (
    id text NOT NULL,
    "templateId" text NOT NULL,
    name text NOT NULL,
    quantity numeric(12,3) NOT NULL,
    "unitPriceCents" integer NOT NULL,
    "unitCostCents" integer DEFAULT 0 NOT NULL,
    taxable boolean DEFAULT true NOT NULL,
    optional boolean DEFAULT false NOT NULL,
    selected boolean DEFAULT true NOT NULL,
    "position" integer NOT NULL,
    CONSTRAINT "QuoteTemplateLine_amounts_check" CHECK (((quantity > (0)::numeric) AND ("unitCostCents" >= 0) AND ("unitPriceCents" BETWEEN '-100000000'::integer AND 100000000) AND (length(btrim(name)) BETWEEN 1 AND 500) AND ("position" >= 0) AND (optional OR selected) AND (("unitPriceCents" >= 0) OR (NOT optional))))
);

CREATE TABLE "QuoteVersion" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "quoteId" text NOT NULL,
    version integer NOT NULL,
    snapshot jsonb NOT NULL,
    "acceptedAt" timestamp(3) without time zone NOT NULL,
    "acceptanceMethod" text NOT NULL,
    "typedName" text,
    "portalAccessId" text,
    "acceptedById" text,
    "supersededAt" timestamp(3) without time zone,
    "supersededById" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "signatureImage" bytea,
    "signatureType" text,
    CONSTRAINT "QuoteVersion_record_check" CHECK (((version >= 1) AND (jsonb_typeof(snapshot) = 'object'::text) AND ((("acceptanceMethod" = 'PORTAL_TYPED_NAME'::text) AND ("typedName" IS NOT NULL) AND (length("typedName") BETWEEN 1 AND 200) AND ("portalAccessId" IS NOT NULL) AND ("acceptedById" IS NULL)) OR (("acceptanceMethod" = 'PORTAL_APPROVED'::text) AND ("typedName" IS NULL) AND ("portalAccessId" IS NOT NULL) AND ("acceptedById" IS NULL)) OR (("acceptanceMethod" = 'STAFF_RECORDED'::text) AND ("acceptedById" IS NOT NULL) AND ("typedName" IS NULL) AND ("portalAccessId" IS NULL)) OR (("acceptanceMethod" = 'RECORDED_BEFORE_VERSIONING'::text) AND ("typedName" IS NULL) AND ("portalAccessId" IS NULL) AND ("acceptedById" IS NULL))) AND (("supersededById" IS NULL) OR ("supersededAt" IS NOT NULL)) AND ((("signatureImage" IS NULL) AND ("signatureType" IS NULL)) OR (("acceptanceMethod" = 'PORTAL_TYPED_NAME'::text) AND ("signatureImage" IS NOT NULL) AND ("signatureType" IS NOT NULL) AND ("signatureType" = 'image/png'::text) AND (octet_length("signatureImage") BETWEEN 1 AND 1048576)))))
);

CREATE TABLE "ReminderAttempt" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "occurrenceId" text NOT NULL,
    "outboxId" text NOT NULL,
    "leaseToken" text NOT NULL,
    "authorizedAt" timestamp(3) without time zone NOT NULL,
    "finishedAt" timestamp(3) without time zone,
    recipients jsonb NOT NULL,
    subject text NOT NULL,
    body text NOT NULL,
    "documentStatus" text NOT NULL,
    "balanceCents" integer NOT NULL,
    result text DEFAULT 'AUTHORIZED'::text NOT NULL,
    error text,
    CONSTRAINT "ReminderAttempt_state_check" CHECK (((result = ANY (ARRAY['AUTHORIZED'::text, 'DELIVERED_LOCAL'::text, 'DELIVERED'::text, 'FAILED'::text])) AND ("balanceCents" >= 0) AND (jsonb_typeof(recipients) = 'array'::text) AND (jsonb_array_length(recipients) > 0) AND (length(subject) BETWEEN 1 AND 1000) AND (subject !~ '[\r\n]'::text) AND (length(body) BETWEEN 1 AND 20000) AND (((result = 'AUTHORIZED'::text) AND ("finishedAt" IS NULL)) OR ((result <> 'AUTHORIZED'::text) AND ("finishedAt" IS NOT NULL)))))
);

CREATE TABLE "ReminderEpisode" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    kind text NOT NULL,
    "quoteId" text,
    "invoiceId" text,
    "originalOutboxId" text NOT NULL,
    "requestedAt" timestamp(3) without time zone NOT NULL,
    "timeZone" text NOT NULL,
    "originalRecipients" jsonb NOT NULL,
    "acceptedRecipients" jsonb,
    "capturedAt" timestamp(3) without time zone,
    paused boolean DEFAULT false NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    "supersededAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "ReminderEpisode_state_check" CHECK (((version > 0) AND (length("timeZone") > 0) AND (((kind = 'QUOTE'::text) AND ("quoteId" IS NOT NULL) AND ("invoiceId" IS NULL)) OR ((kind = 'INVOICE'::text) AND ("invoiceId" IS NOT NULL) AND ("quoteId" IS NULL))) AND (jsonb_typeof("originalRecipients") = 'array'::text) AND ((("acceptedRecipients" IS NULL) AND ("capturedAt" IS NULL)) OR (("acceptedRecipients" IS NOT NULL) AND ("capturedAt" IS NOT NULL) AND (jsonb_typeof("acceptedRecipients") = 'array'::text) AND (jsonb_array_length("acceptedRecipients") > 0)))))
);

CREATE TABLE "ReminderMutation" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    key text NOT NULL,
    fingerprint text NOT NULL,
    result jsonb NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "ReminderOccurrence" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "episodeId" text NOT NULL,
    slot integer NOT NULL,
    "configVersion" integer NOT NULL,
    "dueAt" timestamp(3) without time zone NOT NULL,
    "checkAfter" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "dueLocal" text NOT NULL,
    "timeZone" text NOT NULL,
    rule jsonb NOT NULL,
    state text DEFAULT 'SCHEDULED'::text NOT NULL,
    reason text,
    "userCanceled" boolean DEFAULT false NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    "outboxId" text,
    "deliveredAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "ReminderOccurrence_state_check" CHECK (((slot = ANY (ARRAY[1, 2])) AND (version > 0) AND ("configVersion" > 0) AND (length("timeZone") > 0) AND (state = ANY (ARRAY['SCHEDULED'::text, 'QUEUED'::text, 'DELIVERED_LOCAL'::text, 'DELIVERED'::text, 'FAILED'::text, 'NEEDS_CONFIGURATION'::text, 'CANCELED'::text, 'SKIPPED'::text])) AND ((NOT "userCanceled") OR (state = 'CANCELED'::text)) AND (((state = ANY (ARRAY['DELIVERED_LOCAL'::text, 'DELIVERED'::text])) AND ("deliveredAt" IS NOT NULL) AND ("outboxId" IS NOT NULL)) OR ((state <> ALL (ARRAY['DELIVERED_LOCAL'::text, 'DELIVERED'::text])) AND ("deliveredAt" IS NULL))) AND ((state <> ALL (ARRAY['QUEUED'::text, 'FAILED'::text, 'NEEDS_CONFIGURATION'::text])) OR ("outboxId" IS NOT NULL)) AND ((state <> 'SCHEDULED'::text) OR ("outboxId" IS NULL)) AND COALESCE(((jsonb_typeof(rule) = 'object'::text) AND (((rule ->> 'slot'::text))::integer = slot) AND (jsonb_typeof((rule -> 'enabled'::text)) = 'boolean'::text) AND (((rule ->> 'daysAfter'::text))::integer BETWEEN 0 AND 90)), false)))
);

CREATE TABLE "ReminderSettings" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    "timeZone" text NOT NULL,
    rules jsonb NOT NULL,
    "reconcilePending" boolean DEFAULT false NOT NULL,
    "reconcileVersion" integer DEFAULT 1 NOT NULL,
    "reconcileCursor" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "ReminderSettings_state_check" CHECK (((version > 0) AND ("reconcileVersion" > 0) AND ("reconcileVersion" <= version) AND (length("timeZone") > 0) AND COALESCE(((jsonb_typeof(rules) = 'object'::text) AND (jsonb_typeof((rules -> 'quoteRules'::text)) = 'array'::text) AND (jsonb_array_length((rules -> 'quoteRules'::text)) = 2) AND (jsonb_typeof((rules -> 'invoiceRules'::text)) = 'array'::text) AND (jsonb_array_length((rules -> 'invoiceRules'::text)) = 2)), false)))
);

CREATE TABLE "RequestAssessment" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "requestId" text NOT NULL,
    "startAt" timestamp(3) without time zone,
    "endAt" timestamp(3) without time zone,
    status "VisitStatus" DEFAULT 'SCHEDULED'::"VisitStatus" NOT NULL,
    "completedAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    anytime boolean DEFAULT false NOT NULL,
    instructions text,
    "clientConfirmedAt" timestamp(3) without time zone,
    "teamReminderMinutes" integer,
    CONSTRAINT "RequestAssessment_anytime_day_check" CHECK (((NOT anytime) OR (("endAt" - "startAt") BETWEEN '23:00:00'::interval AND '25:00:00'::interval))),
    CONSTRAINT "RequestAssessment_confirmation_check" CHECK ((("clientConfirmedAt" IS NULL) OR ("startAt" IS NOT NULL))),
    CONSTRAINT "RequestAssessment_dates_check" CHECK (("endAt" > "startAt")),
    CONSTRAINT "RequestAssessment_instructions_check" CHECK (((instructions IS NULL) OR (char_length(instructions) BETWEEN 1 AND 5000))),
    CONSTRAINT "RequestAssessment_schedule_check" CHECK (((("startAt" IS NULL) = ("endAt" IS NULL)) AND ((NOT anytime) OR ("startAt" IS NOT NULL)) AND (("startAt" IS NOT NULL) OR ((status)::text = ANY (ARRAY['SCHEDULED'::text, 'CANCELLED'::text]))))),
    CONSTRAINT "RequestAssessment_team_reminder_check" CHECK ((("teamReminderMinutes" IS NULL) OR ("teamReminderMinutes" = ANY (ARRAY[0, 30, 60, 120, 300, 1440]))))
);

CREATE TABLE "RequestForm" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    slug text NOT NULL,
    title text NOT NULL,
    description text,
    sections jsonb NOT NULL,
    pages boolean DEFAULT true NOT NULL,
    active boolean DEFAULT true NOT NULL,
    "isDefault" boolean DEFAULT false NOT NULL,
    "confirmationTitle" text,
    "confirmationMessage" text,
    "confirmationUrl" text,
    "createdById" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "bookingApproval" boolean DEFAULT false NOT NULL,
    "bookingBuffer" integer,
    "bookingEarliestDays" integer,
    "bookingInterval" integer,
    "bookingKind" text,
    "bookingMinutes" integer,
    "serviceAreaOnly" boolean DEFAULT false NOT NULL,
    CONSTRAINT "RequestForm_booking_check" CHECK (((("bookingKind" IS NULL) AND ("bookingMinutes" IS NULL) AND ("bookingInterval" IS NULL) AND ("bookingEarliestDays" IS NULL) AND ("bookingBuffer" IS NULL) AND (NOT "bookingApproval")) OR ((COALESCE("bookingKind", ''::text) = ANY (ARRAY['ASSESSMENT'::text, 'JOB'::text])) AND
CASE
    WHEN ("bookingKind" = 'ASSESSMENT'::text) THEN (("bookingMinutes" IS NOT NULL) AND ("bookingMinutes" BETWEEN 15 AND 720) AND (("bookingMinutes" % 15) = 0))
    ELSE (("bookingMinutes" IS NULL) AND (NOT "bookingApproval"))
END AND ("bookingInterval" IS NOT NULL) AND ("bookingInterval" = ANY (ARRAY[30, 60, 120, 180, 240])) AND ("bookingEarliestDays" IS NOT NULL) AND ("bookingEarliestDays" BETWEEN 0 AND 30) AND ("bookingBuffer" IS NOT NULL) AND ("bookingBuffer" = ANY (ARRAY[0, 30, 60]))))),
    CONSTRAINT "RequestForm_content_check" CHECK (((length(title) BETWEEN 1 AND 120) AND (title = btrim(title)) AND (slug ~ '^[a-z0-9]{10,32}$'::text) AND (COALESCE(length(description), 1) BETWEEN 1 AND 1000) AND (jsonb_typeof(sections) = 'array'::text) AND (jsonb_array_length(sections) <= 10) AND (COALESCE(length("confirmationTitle"), 1) BETWEEN 1 AND 120) AND (COALESCE(length("confirmationMessage"), 1) BETWEEN 1 AND 1000) AND (("confirmationUrl" IS NULL) OR ((length("confirmationUrl") <= 500) AND ("confirmationUrl" ~ '^https://'::text)))))
);

CREATE TABLE "RequestFormBookable" (
    "companyId" text NOT NULL,
    "formId" text NOT NULL,
    "userId" text NOT NULL
);

CREATE TABLE "RequestFormImage" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "formId" text,
    "questionId" text NOT NULL,
    "requestId" text,
    "fileName" text NOT NULL,
    "contentType" text NOT NULL,
    size integer NOT NULL,
    "objectKey" text NOT NULL,
    "sealedKey" text,
    sha256 text,
    width integer,
    height integer,
    status text DEFAULT 'PENDING'::text NOT NULL,
    "tokenHash" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "completedAt" timestamp(3) without time zone,
    "claimedAt" timestamp(3) without time zone,
    CONSTRAINT "RequestFormImage_content_check" CHECK (((status = ANY (ARRAY['PENDING'::text, 'READY'::text])) AND ("contentType" = ANY (ARRAY['image/jpeg'::text, 'image/png'::text])) AND (size BETWEEN 1 AND 10485760) AND (length("fileName") BETWEEN 1 AND 200) AND ("questionId" ~ '^[a-z0-9]{4,24}$'::text) AND ("tokenHash" ~ '^[a-f0-9]{64}$'::text))),
    CONSTRAINT "RequestFormImage_state_check" CHECK ((((status = 'PENDING'::text) AND ("sealedKey" IS NULL) AND (sha256 IS NULL) AND (width IS NULL) AND (height IS NULL) AND ("completedAt" IS NULL) AND ("requestId" IS NULL) AND ("claimedAt" IS NULL)) OR ((status = 'READY'::text) AND ("sealedKey" IS NOT NULL) AND (sha256 IS NOT NULL) AND (sha256 ~ '^[a-f0-9]{64}$'::text) AND (width IS NOT NULL) AND (height IS NOT NULL) AND (width BETWEEN 1 AND 10000) AND (height BETWEEN 1 AND 10000) AND ((width * height) <= 25000000) AND ("completedAt" IS NOT NULL) AND ((("requestId" IS NULL) AND ("claimedAt" IS NULL)) OR (("requestId" IS NOT NULL) AND ("claimedAt" IS NOT NULL))))))
);

CREATE TABLE "RequestFormService" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "formId" text NOT NULL,
    "productId" text,
    name text NOT NULL,
    description text,
    minutes integer NOT NULL,
    "unitPriceCents" integer NOT NULL,
    "unitCostCents" integer DEFAULT 0 NOT NULL,
    taxable boolean DEFAULT true NOT NULL,
    "allowQuantity" boolean DEFAULT false NOT NULL,
    "minQuantity" integer DEFAULT 1 NOT NULL,
    "maxQuantity" integer DEFAULT 1 NOT NULL,
    "position" integer NOT NULL,
    CONSTRAINT "RequestFormService_content_check" CHECK (((length(name) BETWEEN 1 AND 200) AND (name = btrim(name)) AND (COALESCE(length(description), 1) BETWEEN 1 AND 2000) AND (minutes BETWEEN 15 AND 720) AND ((minutes % 15) = 0) AND ("unitPriceCents" BETWEEN 0 AND 100000000) AND ("unitCostCents" BETWEEN 0 AND 100000000) AND ("position" BETWEEN 0 AND 99) AND (("allowQuantity" AND ("minQuantity" BETWEEN 1 AND 99) AND ("maxQuantity" BETWEEN "minQuantity" AND 99)) OR ((NOT "allowQuantity") AND ("minQuantity" = 1) AND ("maxQuantity" = 1)))))
);

CREATE TABLE "RevenueGoal" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    year integer NOT NULL,
    "amountCents" integer NOT NULL,
    "createdById" text NOT NULL,
    "updatedById" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "RevenueGoal_amount_check" CHECK ((("amountCents" > 0) AND (year BETWEEN 2000 AND 2200)))
);

CREATE TABLE "ScheduleEvent" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    title text NOT NULL,
    details text,
    "startAt" timestamp(3) without time zone NOT NULL,
    "endAt" timestamp(3) without time zone NOT NULL,
    anytime boolean DEFAULT false NOT NULL,
    "createdById" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "ScheduleEvent_record_check" CHECK (((length(title) BETWEEN 1 AND 200) AND (title = btrim(title)) AND ((details IS NULL) OR (length(btrim(details)) BETWEEN 1 AND 5000)) AND ("endAt" > "startAt") AND (("endAt" - "startAt") <= '7 days'::interval)))
);

CREATE TABLE "ScheduleTask" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "clientId" text,
    title text NOT NULL,
    instructions text,
    "startAt" timestamp(3) without time zone NOT NULL,
    "endAt" timestamp(3) without time zone NOT NULL,
    anytime boolean DEFAULT false NOT NULL,
    "seriesId" text,
    "teamReminderMinutes" integer,
    "completedAt" timestamp(3) without time zone,
    "completedById" text,
    "createdById" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "ScheduleTask_record_check" CHECK (((length(title) BETWEEN 1 AND 200) AND (title = btrim(title)) AND ((instructions IS NULL) OR (length(btrim(instructions)) BETWEEN 1 AND 5000)) AND ("endAt" > "startAt") AND (("endAt" - "startAt") <= '7 days'::interval) AND (("seriesId" IS NULL) OR (length("seriesId") BETWEEN 1 AND 100)) AND (("teamReminderMinutes" IS NULL) OR (("teamReminderMinutes" = ANY (ARRAY[0, 30, 60, 120, 300, 1440])) AND (NOT anytime))) AND (("completedAt" IS NULL) = ("completedById" IS NULL))))
);

CREATE TABLE "ScheduleTaskAssignment" (
    "companyId" text NOT NULL,
    "taskId" text NOT NULL,
    "userId" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "SentEmail" (
    "outboxId" text NOT NULL,
    "companyId" text NOT NULL,
    subject text NOT NULL,
    body text NOT NULL,
    recipients jsonb NOT NULL,
    copies jsonb DEFAULT '[]'::jsonb NOT NULL,
    attachments jsonb DEFAULT '[]'::jsonb NOT NULL,
    "sentAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "SentEmail_shape_check" CHECK (((char_length(subject) BETWEEN 1 AND 300) AND (char_length(body) <= 20000) AND (jsonb_typeof(recipients) = 'array'::text) AND (jsonb_array_length(recipients) BETWEEN 1 AND 120) AND (jsonb_typeof(copies) = 'array'::text) AND (jsonb_array_length(copies) <= 5) AND (jsonb_typeof(attachments) = 'array'::text) AND (jsonb_array_length(attachments) <= 20)))
);

CREATE TABLE "ServiceRequest" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "clientId" text NOT NULL,
    "propertyId" text,
    title text NOT NULL,
    description text,
    status "RequestStatus" DEFAULT 'NEW'::"RequestStatus" NOT NULL,
    "fromPortal" boolean DEFAULT false NOT NULL,
    "requestedAt" timestamp(3) without time zone,
    "convertedQuoteId" text,
    "convertedJobId" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "lostAt" timestamp(3) without time zone,
    "lostById" text,
    "lostReason" text,
    "salespersonId" text,
    answers jsonb,
    "consentGiven" boolean,
    "formId" text,
    "submissionKey" text,
    "approvalPending" boolean DEFAULT false NOT NULL,
    "approvedAt" timestamp(3) without time zone,
    "approvedById" text,
    "bookedAt" timestamp(3) without time zone,
    CONSTRAINT "ServiceRequest_booking_check" CHECK (((("bookedAt" IS NOT NULL) OR ((NOT "approvalPending") AND ("approvedAt" IS NULL))) AND (("bookedAt" IS NULL) OR (answers IS NOT NULL)) AND (("approvedAt" IS NULL) = ("approvedById" IS NULL)) AND ((NOT "approvalPending") OR (("approvedAt" IS NULL) AND (status = 'ASSESSMENT'::"RequestStatus"))))),
    CONSTRAINT "ServiceRequest_conversion_check" CHECK (((((status)::text = 'CONVERTED'::text) = (("convertedQuoteId" IS NOT NULL) OR ("convertedJobId" IS NOT NULL))) AND (NOT (("convertedQuoteId" IS NOT NULL) AND ("convertedJobId" IS NOT NULL))))),
    CONSTRAINT "ServiceRequest_form_answers_check" CHECK ((((answers IS NULL) OR (jsonb_typeof(answers) = 'array'::text)) AND ((answers IS NULL) = ("consentGiven" IS NULL)) AND (("submissionKey" IS NULL) OR ((answers IS NOT NULL) AND ("submissionKey" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text))))),
    CONSTRAINT "ServiceRequest_lost_check" CHECK (((("lostAt" IS NULL) = ("lostById" IS NULL)) AND (("lostReason" IS NULL) OR ("lostAt" IS NOT NULL)) AND (("lostAt" IS NULL) OR (status = 'ARCHIVED'::"RequestStatus")) AND (COALESCE(length("lostReason"), 1) BETWEEN 1 AND 200)))
);

CREATE TABLE "Session" (
    id text NOT NULL,
    "tokenHash" text NOT NULL,
    "userId" text NOT NULL,
    "expiresAt" timestamp(3) without time zone NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "Tag" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    name text NOT NULL,
    "normalizedName" text NOT NULL,
    active boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "Tag_name_check" CHECK (((length(btrim(name)) BETWEEN 1 AND 100) AND (length("normalizedName") > 0)))
);

CREATE TABLE "TankMixture" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    name text NOT NULL,
    active boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "TankMixture_content_check" CHECK (((length(name) BETWEEN 1 AND 120) AND (name = btrim(name))))
);

CREATE TABLE "TankMixtureItem" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "mixtureId" text NOT NULL,
    "chemicalId" text NOT NULL,
    concentration text,
    "position" integer NOT NULL,
    CONSTRAINT "TankMixtureItem_content_check" CHECK ((("position" BETWEEN 0 AND 19) AND (COALESCE(length(concentration), 1) BETWEEN 1 AND 60)))
);

CREATE TABLE "Tax" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    name text NOT NULL,
    kind "TaxKind" NOT NULL,
    "rateBps" integer,
    archived boolean DEFAULT false NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "Tax_kind_check" CHECK (((((kind)::text = 'RATE'::text) AND ("rateBps" IS NOT NULL) AND ("rateBps" BETWEEN 0 AND 10000)) OR (((kind)::text = 'GROUP'::text) AND ("rateBps" IS NULL)))),
    CONSTRAINT "Tax_name_check" CHECK (((length(name) BETWEEN 1 AND 60) AND (name = btrim(name))))
);

CREATE TABLE "TaxGroupMember" (
    "companyId" text NOT NULL,
    "groupId" text NOT NULL,
    "rateId" text NOT NULL,
    "position" integer NOT NULL,
    CONSTRAINT "TaxGroupMember_position_check" CHECK ((("position" BETWEEN 0 AND 19) AND ("groupId" <> "rateId")))
);

CREATE TABLE "TimeCategory" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    payable boolean DEFAULT true NOT NULL,
    "builtIn" boolean DEFAULT false NOT NULL,
    active boolean DEFAULT true NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    description text,
    icon text,
    CONSTRAINT "TimeCategory_details_check" CHECK ((((description IS NULL) OR ((char_length(description) BETWEEN 1 AND 200) AND (btrim(description) <> ''::text))) AND ((icon IS NULL) OR (icon = ANY (ARRAY['briefcase'::text, 'wrench'::text, 'truck'::text, 'package'::text, 'phone'::text, 'clipboard'::text, 'leaf'::text, 'hammer'::text, 'coffee'::text, 'users'::text, 'droplets'::text, 'sprout'::text]))) AND ((NOT "builtIn") OR ((description IS NULL) AND (icon IS NULL)))))
);

CREATE TABLE "TimeEntry" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "userId" text NOT NULL,
    "jobId" text,
    "visitId" text,
    "startedAt" timestamp(3) without time zone NOT NULL,
    "endedAt" timestamp(3) without time zone,
    "durationMinutes" double precision NOT NULL,
    "durationSeconds" double precision NOT NULL,
    "hourlyCostCents" integer NOT NULL,
    note text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "approvedAt" timestamp(3) without time zone,
    "approvedById" text,
    "assessmentId" text,
    "categoryCode" text NOT NULL,
    "categoryId" text NOT NULL,
    "categoryName" text NOT NULL,
    "deletedAt" timestamp(3) without time zone,
    "deletedById" text,
    "paidAt" timestamp(3) without time zone,
    "paidById" text,
    payable boolean DEFAULT true NOT NULL,
    source "TimeSource" DEFAULT 'MANUAL'::"TimeSource" NOT NULL,
    status "TimeReviewStatus" DEFAULT 'UNAPPROVED'::"TimeReviewStatus" NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    "breakMinutes" integer,
    CONSTRAINT "TimeEntry_activity_check" CHECK (((("categoryCode" = 'JOB'::text) AND ("jobId" IS NOT NULL) AND ("visitId" IS NULL) AND ("assessmentId" IS NULL)) OR (("categoryCode" = 'VISIT'::text) AND ("jobId" IS NOT NULL) AND ("visitId" IS NOT NULL) AND ("assessmentId" IS NULL)) OR (("categoryCode" = 'ASSESSMENT'::text) AND ("assessmentId" IS NOT NULL) AND ("jobId" IS NULL) AND ("visitId" IS NULL)) OR (("categoryCode" <> ALL (ARRAY['JOB'::text, 'VISIT'::text, 'ASSESSMENT'::text])) AND ("jobId" IS NULL) AND ("visitId" IS NULL) AND ("assessmentId" IS NULL)))),
    CONSTRAINT "TimeEntry_break_minutes_check" CHECK (COALESCE((("breakMinutes" IS NULL) OR (("categoryCode" = 'BREAK'::text) AND ("breakMinutes" BETWEEN 1 AND 240))), false)),
    CONSTRAINT "TimeEntry_dates_check" CHECK ((("hourlyCostCents" >= 0) AND ("durationSeconds" >= (0)::double precision) AND ("durationSeconds" < ('9007199254740991'::bigint)::double precision) AND ("durationSeconds" = floor("durationSeconds")) AND ("durationMinutes" >= (0)::double precision) AND ("durationMinutes" < ('9007199254740991'::bigint)::double precision) AND ("durationMinutes" = floor("durationMinutes")) AND ((("endedAt" IS NULL) AND (source = 'TIMER'::"TimeSource") AND ("durationSeconds" = (0)::double precision) AND ("durationMinutes" = (0)::double precision) AND ("deletedAt" IS NULL) AND (status = 'UNAPPROVED'::"TimeReviewStatus")) OR (("endedAt" IS NOT NULL) AND ("endedAt" >= "startedAt") AND ((source = 'TIMER'::"TimeSource") OR (("endedAt" > "startedAt") AND ("durationSeconds" > (0)::double precision))))))),
    CONSTRAINT "TimeEntry_review_check" CHECK (((version > 0) AND ((status = 'UNAPPROVED'::"TimeReviewStatus") OR (("approvedAt" IS NOT NULL) AND ("approvedById" IS NOT NULL))) AND ((status <> 'PAID'::"TimeReviewStatus") OR (("paidAt" IS NOT NULL) AND ("paidById" IS NOT NULL)))))
);

CREATE TABLE "TimeMutation" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    key text NOT NULL,
    fingerprint text NOT NULL,
    result jsonb NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "TimeSettings" (
    "companyId" text NOT NULL,
    "weekStartsOn" integer DEFAULT 1 NOT NULL,
    "displayFormat" "TimeDisplayFormat" DEFAULT 'HOURS_MINUTES'::"TimeDisplayFormat" NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    "recordTimerLocation" boolean DEFAULT false NOT NULL,
    CONSTRAINT "TimeSettings_week_check" CHECK ((("weekStartsOn" BETWEEN 0 AND 6) AND (version > 0)))
);

CREATE TABLE "TimeWaypoint" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "entryId" text NOT NULL,
    kind text NOT NULL,
    latitude double precision NOT NULL,
    longitude double precision NOT NULL,
    "accuracyMeters" double precision NOT NULL,
    "capturedAt" timestamp(3) without time zone NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "TimeWaypoint_check" CHECK (COALESCE(((kind = ANY (ARRAY['START'::text, 'STOP'::text])) AND (latitude BETWEEN ('-90'::integer)::double precision AND (90)::double precision) AND (longitude BETWEEN ('-180'::integer)::double precision AND (180)::double precision) AND ("accuracyMeters" > (0)::double precision) AND ("accuracyMeters" <= (100000)::double precision)), false))
);

CREATE TABLE "User" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    email text NOT NULL,
    name text NOT NULL,
    "passwordHash" text NOT NULL,
    role "Role" DEFAULT 'FIELD'::"Role" NOT NULL,
    active boolean DEFAULT true NOT NULL,
    "hourlyCostCents" integer DEFAULT 0 NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    permissions jsonb,
    "chemicalLicenseNo" text,
    "bookingHours" jsonb,
    "scheduleSettings" jsonb,
    "activityFeedHidden" text[] DEFAULT ARRAY[]::text[] NOT NULL,
    "activityFeedSeenAt" timestamp(3) without time zone,
    CONSTRAINT "User_activity_feed_hidden_check" CHECK (fieldwork_activity_feed_hidden_valid("activityFeedHidden")),
    CONSTRAINT "User_booking_hours_check" CHECK ((("bookingHours" IS NULL) OR (jsonb_typeof("bookingHours") = 'object'::text))),
    CONSTRAINT "User_chemical_license_check" CHECK ((("chemicalLicenseNo" IS NULL) OR ((length("chemicalLicenseNo") BETWEEN 1 AND 60) AND ("chemicalLicenseNo" = btrim("chemicalLicenseNo"))))),
    CONSTRAINT "User_cost_check" CHECK (("hourlyCostCents" >= 0)),
    CONSTRAINT "User_permissions_check" CHECK (((permissions IS NULL) OR ((role = 'OFFICE'::"Role") AND (jsonb_typeof(permissions) = 'object'::text) AND (permissions ?& ARRAY['clients'::text, 'requests'::text, 'quotes'::text, 'jobs'::text, 'invoices'::text, 'schedule'::text, 'timesheets'::text, 'expenses'::text, 'showPricing'::text, 'payments'::text, 'jobCosting'::text, 'reports'::text, 'clientCommunications'::text, 'filesAndMedia'::text, 'notes'::text, 'menu'::text]) AND ((permissions - ARRAY['clients'::text, 'requests'::text, 'quotes'::text, 'jobs'::text, 'invoices'::text, 'schedule'::text, 'timesheets'::text, 'expenses'::text, 'showPricing'::text, 'payments'::text, 'jobCosting'::text, 'reports'::text, 'clientCommunications'::text, 'filesAndMedia'::text, 'notes'::text, 'menu'::text]) = '{}'::jsonb) AND ((permissions ->> 'clients'::text) = ANY (ARRAY['NAME_ADDRESS'::text, 'VIEW'::text, 'EDIT'::text, 'DELETE'::text])) AND ((permissions ->> 'requests'::text) = ANY (ARRAY['NONE'::text, 'VIEW'::text, 'EDIT'::text, 'DELETE'::text])) AND ((permissions ->> 'quotes'::text) = ANY (ARRAY['NONE'::text, 'VIEW'::text, 'EDIT'::text, 'DELETE'::text])) AND ((permissions ->> 'jobs'::text) = ANY (ARRAY['NONE'::text, 'VIEW'::text, 'EDIT'::text, 'DELETE'::text])) AND ((permissions ->> 'invoices'::text) = ANY (ARRAY['NONE'::text, 'VIEW'::text, 'EDIT'::text, 'DELETE'::text])) AND ((permissions ->> 'schedule'::text) = ANY (ARRAY['VIEW_OWN'::text, 'COMPLETE_OWN'::text, 'EDIT_OWN'::text, 'VIEW_ALL'::text, 'EDIT_ALL'::text, 'DELETE_ALL'::text])) AND ((permissions ->> 'timesheets'::text) = ANY (ARRAY['TIMERS'::text, 'OWN'::text, 'ALL'::text])) AND ((permissions ->> 'expenses'::text) = ANY (ARRAY['NONE'::text, 'OWN'::text, 'ALL'::text])) AND (jsonb_typeof((permissions -> 'showPricing'::text)) = 'boolean'::text) AND (jsonb_typeof((permissions -> 'payments'::text)) = 'boolean'::text) AND (jsonb_typeof((permissions -> 'jobCosting'::text)) = 'boolean'::text) AND (jsonb_typeof((permissions -> 'reports'::text)) = 'boolean'::text) AND (jsonb_typeof((permissions -> 'clientCommunications'::text)) = 'boolean'::text) AND (jsonb_typeof((permissions -> 'filesAndMedia'::text)) = 'boolean'::text) AND ((permissions ->> 'notes'::text) = ANY (ARRAY['RECORDS'::text, 'JOBS'::text, 'VIEW_ALL'::text, 'EDIT_ALL'::text, 'DELETE_ALL'::text])) AND (jsonb_typeof((permissions -> 'menu'::text)) = 'object'::text) AND ((permissions -> 'menu'::text) ?& ARRAY['clients'::text, 'requests'::text, 'quotes'::text, 'jobs'::text, 'invoices'::text]) AND (((permissions -> 'menu'::text) - ARRAY['clients'::text, 'requests'::text, 'quotes'::text, 'jobs'::text, 'invoices'::text]) = '{}'::jsonb) AND (jsonb_typeof(((permissions -> 'menu'::text) -> 'clients'::text)) = 'boolean'::text) AND (jsonb_typeof(((permissions -> 'menu'::text) -> 'requests'::text)) = 'boolean'::text) AND (jsonb_typeof(((permissions -> 'menu'::text) -> 'quotes'::text)) = 'boolean'::text) AND (jsonb_typeof(((permissions -> 'menu'::text) -> 'jobs'::text)) = 'boolean'::text) AND (jsonb_typeof(((permissions -> 'menu'::text) -> 'invoices'::text)) = 'boolean'::text) AND (((permissions ->> 'quotes'::text) = ANY (ARRAY['NONE'::text, 'VIEW'::text])) OR ((permissions ->> 'showPricing'::text))::boolean) AND (((permissions ->> 'invoices'::text) = ANY (ARRAY['NONE'::text, 'VIEW'::text])) OR ((permissions ->> 'showPricing'::text))::boolean) AND (((permissions ->> 'jobs'::text) = ANY (ARRAY['NONE'::text, 'VIEW'::text])) OR ((permissions ->> 'schedule'::text) = ANY (ARRAY['EDIT_OWN'::text, 'EDIT_ALL'::text, 'DELETE_ALL'::text]))) AND ((NOT ((permissions ->> 'payments'::text))::boolean) OR (((permissions ->> 'showPricing'::text))::boolean AND ((permissions ->> 'clients'::text) = ANY (ARRAY['EDIT'::text, 'DELETE'::text])) AND (((permissions ->> 'quotes'::text) = ANY (ARRAY['EDIT'::text, 'DELETE'::text])) OR ((permissions ->> 'invoices'::text) = ANY (ARRAY['EDIT'::text, 'DELETE'::text]))))) AND ((NOT ((permissions ->> 'jobCosting'::text))::boolean) OR (((permissions ->> 'showPricing'::text))::boolean AND ((permissions ->> 'timesheets'::text) = 'ALL'::text) AND ((permissions ->> 'expenses'::text) = 'ALL'::text) AND ((permissions ->> 'jobs'::text) <> 'NONE'::text))) AND ((NOT ((permissions ->> 'reports'::text))::boolean) OR ((permissions ->> 'showPricing'::text))::boolean) AND (((permissions ->> 'clients'::text) <> 'NAME_ADDRESS'::text) OR (((permissions ->> 'requests'::text) = 'NONE'::text) AND ((permissions ->> 'quotes'::text) = 'NONE'::text) AND ((permissions ->> 'jobs'::text) = 'NONE'::text) AND ((permissions ->> 'invoices'::text) = 'NONE'::text) AND ((permissions ->> 'schedule'::text) = ANY (ARRAY['VIEW_OWN'::text, 'COMPLETE_OWN'::text, 'EDIT_OWN'::text])) AND ((permissions ->> 'timesheets'::text) <> 'ALL'::text) AND ((permissions ->> 'expenses'::text) <> 'ALL'::text) AND ((permissions ->> 'notes'::text) = 'JOBS'::text) AND (NOT (((permissions -> 'menu'::text) ->> 'clients'::text))::boolean) AND (NOT ((permissions ->> 'showPricing'::text))::boolean) AND (NOT ((permissions ->> 'clientCommunications'::text))::boolean) AND (NOT ((permissions ->> 'filesAndMedia'::text))::boolean)))))),
    CONSTRAINT "User_schedule_settings_check" CHECK (fieldwork_schedule_settings_valid("scheduleSettings"))
);

CREATE TABLE "UserMfa" (
    "userId" text NOT NULL,
    "companyId" text NOT NULL,
    "secretSealed" text,
    "enabledAt" timestamp(3) without time zone,
    "lastUsedStep" integer,
    "pendingSecretSealed" text,
    "pendingExpiresAt" timestamp(3) without time zone,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "UserMfa_state_check" CHECK (((("secretSealed" IS NULL) = ("enabledAt" IS NULL)) AND (("pendingSecretSealed" IS NULL) = ("pendingExpiresAt" IS NULL)) AND (("secretSealed" IS NULL) OR ("secretSealed" ~ '^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$'::text)) AND (("pendingSecretSealed" IS NULL) OR ("pendingSecretSealed" ~ '^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$'::text)) AND (("pendingExpiresAt" IS NULL) OR ("pendingExpiresAt" <= ("updatedAt" + '00:10:00'::interval))) AND (("lastUsedStep" IS NULL) OR ("lastUsedStep" > 0)) AND (("lastUsedStep" IS NULL) OR ("secretSealed" IS NOT NULL))))
);

CREATE TABLE "Visit" (
    id text NOT NULL,
    "companyId" text NOT NULL,
    "jobId" text NOT NULL,
    "startAt" timestamp(3) without time zone,
    "endAt" timestamp(3) without time zone,
    status "VisitStatus" DEFAULT 'SCHEDULED'::"VisitStatus" NOT NULL,
    "completedAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "pricingCapturedAt" timestamp(3) without time zone,
    "pricingCustomized" boolean DEFAULT false NOT NULL,
    "taxBps" integer DEFAULT 0 NOT NULL,
    "clientConfirmedAt" timestamp(3) without time zone,
    anytime boolean DEFAULT false NOT NULL,
    "completedById" text,
    "queuePosition" integer,
    "teamReminderMinutes" integer,
    CONSTRAINT "Visit_anytime_day_check" CHECK (((NOT anytime) OR (("endAt" - "startAt") BETWEEN '23:00:00'::interval AND '25:00:00'::interval))),
    CONSTRAINT "Visit_completed_by_check" CHECK ((("completedById" IS NULL) OR ((status)::text = 'COMPLETED'::text))),
    CONSTRAINT "Visit_dates_check" CHECK (("endAt" > "startAt")),
    CONSTRAINT "Visit_queue_position_check" CHECK ((("queuePosition" IS NULL) OR (("startAt" IS NULL) AND (status = 'SCHEDULED'::"VisitStatus") AND ("queuePosition" BETWEEN 0 AND 9999)))),
    CONSTRAINT "Visit_schedule_check" CHECK (((("startAt" IS NULL) = ("endAt" IS NULL)) AND ((NOT anytime) OR ("startAt" IS NOT NULL)) AND (("startAt" IS NOT NULL) OR ((status)::text = ANY (ARRAY['SCHEDULED'::text, 'CANCELLED'::text]))))),
    CONSTRAINT "Visit_tax_check" CHECK (("taxBps" BETWEEN 0 AND 10000)),
    CONSTRAINT "Visit_team_reminder_check" CHECK ((("teamReminderMinutes" IS NULL) OR ("teamReminderMinutes" = ANY (ARRAY[0, 30, 60, 120, 300, 1440]))))
);

CREATE TABLE "VisitAssignment" (
    "visitId" text NOT NULL,
    "userId" text NOT NULL
);

CREATE TABLE "VisitLineItem" (
    id text NOT NULL,
    "visitId" text NOT NULL,
    name text NOT NULL,
    quantity numeric(12,3) NOT NULL,
    "unitPriceCents" integer NOT NULL,
    "unitCostCents" integer DEFAULT 0 NOT NULL,
    taxable boolean DEFAULT true NOT NULL,
    "totalCents" integer NOT NULL,
    "position" integer NOT NULL,
    CONSTRAINT "VisitLineItem_amounts_check" CHECK (((quantity > (0)::numeric) AND ("unitCostCents" >= 0) AND ("unitPriceCents" BETWEEN '-100000000'::integer AND 100000000) AND ((("unitPriceCents" >= 0) AND ("totalCents" >= 0)) OR (("unitPriceCents" < 0) AND ("totalCents" <= 0)))))
);

-- Primary keys and unique constraints

ALTER TABLE ONLY "AppointmentReminderSettings"
    ADD CONSTRAINT "AppointmentReminderSettings_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "AppointmentReminder"
    ADD CONSTRAINT "AppointmentReminder_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "AssessmentAssignment"
    ADD CONSTRAINT "AssessmentAssignment_pkey" PRIMARY KEY ("assessmentId", "userId");

ALTER TABLE ONLY "Attachment"
    ADD CONSTRAINT "Attachment_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "AuditLog"
    ADD CONSTRAINT "AuditLog_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "AutomationRule"
    ADD CONSTRAINT "AutomationRule_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "AutomationRun"
    ADD CONSTRAINT "AutomationRun_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "ChecklistAsset"
    ADD CONSTRAINT "ChecklistAsset_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "ChecklistEmail"
    ADD CONSTRAINT "ChecklistEmail_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "ChecklistInstance"
    ADD CONSTRAINT "ChecklistInstance_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "ChecklistItem"
    ADD CONSTRAINT "ChecklistItem_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "ChecklistSubmission"
    ADD CONSTRAINT "ChecklistSubmission_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "ChecklistTemplateRevision"
    ADD CONSTRAINT "ChecklistTemplateRevision_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "ChecklistTemplate"
    ADD CONSTRAINT "ChecklistTemplate_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "ChemicalTreatmentItem"
    ADD CONSTRAINT "ChemicalTreatmentItem_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "ChemicalTreatment"
    ADD CONSTRAINT "ChemicalTreatment_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "Chemical"
    ADD CONSTRAINT "Chemical_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "ClientContact"
    ADD CONSTRAINT "ClientContact_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "ClientInitialBalance"
    ADD CONSTRAINT "ClientInitialBalance_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "ClientPayment"
    ADD CONSTRAINT "ClientPayment_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "ClientTag"
    ADD CONSTRAINT "ClientTag_pkey" PRIMARY KEY ("clientId", "tagId");

ALTER TABLE ONLY "Client"
    ADD CONSTRAINT "Client_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "CompanyLogo"
    ADD CONSTRAINT "CompanyLogo_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "Company"
    ADD CONSTRAINT "Company_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "ContactProperty"
    ADD CONSTRAINT "ContactProperty_pkey" PRIMARY KEY ("contactId", "propertyId");

ALTER TABLE ONLY "CrewMember"
    ADD CONSTRAINT "CrewMember_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "Crew"
    ADD CONSTRAINT "Crew_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "CustomFieldValue"
    ADD CONSTRAINT "CustomFieldValue_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "CustomField"
    ADD CONSTRAINT "CustomField_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "DepositApplication"
    ADD CONSTRAINT "DepositApplication_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "DepositRefund"
    ADD CONSTRAINT "DepositRefund_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "Deposit"
    ADD CONSTRAINT "Deposit_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "Deposit"
    ADD CONSTRAINT "Deposit_refund_scope_key" UNIQUE (id, "companyId");

ALTER TABLE ONLY "EmailFeedbackEvent"
    ADD CONSTRAINT "EmailFeedbackEvent_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "EmailReplyTo"
    ADD CONSTRAINT "EmailReplyTo_pkey" PRIMARY KEY ("companyId", "itemType");

ALTER TABLE ONLY "EmailSuppression"
    ADD CONSTRAINT "EmailSuppression_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "EmailTemplate"
    ADD CONSTRAINT "EmailTemplate_pkey" PRIMARY KEY ("companyId", kind);

ALTER TABLE ONLY "ExpenseCode"
    ADD CONSTRAINT "ExpenseCode_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "ExpenseMutation"
    ADD CONSTRAINT "ExpenseMutation_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "ExpenseReceipt"
    ADD CONSTRAINT "ExpenseReceipt_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "Expense"
    ADD CONSTRAINT "Expense_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "InvoiceBatch"
    ADD CONSTRAINT "InvoiceBatch_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "InvoiceCharge"
    ADD CONSTRAINT "InvoiceCharge_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "InvoiceCollectionClosure"
    ADD CONSTRAINT "InvoiceCollectionClosure_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "InvoiceDeliveryItem"
    ADD CONSTRAINT "InvoiceDeliveryItem_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "InvoiceDelivery"
    ADD CONSTRAINT "InvoiceDelivery_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "InvoiceJob"
    ADD CONSTRAINT "InvoiceJob_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "InvoiceLineItem"
    ADD CONSTRAINT "InvoiceLineItem_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "InvoiceVisitRelease"
    ADD CONSTRAINT "InvoiceVisitRelease_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "InvoiceVisit"
    ADD CONSTRAINT "InvoiceVisit_pkey" PRIMARY KEY ("visitId");

ALTER TABLE ONLY "Invoice"
    ADD CONSTRAINT "Invoice_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "InvoicingMutation"
    ADD CONSTRAINT "InvoicingMutation_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "InvoicingReminderInvoice"
    ADD CONSTRAINT "InvoicingReminderInvoice_pkey" PRIMARY KEY ("reminderId", "invoiceId");

ALTER TABLE ONLY "InvoicingReminder"
    ADD CONSTRAINT "InvoicingReminder_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "InvoicingSettings"
    ADD CONSTRAINT "InvoicingSettings_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "ItemImage"
    ADD CONSTRAINT "ItemImage_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "JobChecklistBinding"
    ADD CONSTRAINT "JobChecklistBinding_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "JobFollowUp"
    ADD CONSTRAINT "JobFollowUp_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "JobInstallment"
    ADD CONSTRAINT "JobInstallment_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "JobInvoicingPlan"
    ADD CONSTRAINT "JobInvoicingPlan_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "JobLineItem"
    ADD CONSTRAINT "JobLineItem_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "JobProfitFlag"
    ADD CONSTRAINT "JobProfitFlag_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "JobSignature"
    ADD CONSTRAINT "JobSignature_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "Job"
    ADD CONSTRAINT "Job_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "LeadSource"
    ADD CONSTRAINT "LeadSource_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "LegalAcknowledgment"
    ADD CONSTRAINT "LegalAcknowledgment_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "LegalDocumentVersion"
    ADD CONSTRAINT "LegalDocumentVersion_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "MfaChallenge"
    ADD CONSTRAINT "MfaChallenge_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "MfaRecoveryCode"
    ADD CONSTRAINT "MfaRecoveryCode_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "NoteMention"
    ADD CONSTRAINT "NoteMention_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "Note"
    ADD CONSTRAINT "Note_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "OnlinePayment"
    ADD CONSTRAINT "OnlinePayment_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "OpportunityTask"
    ADD CONSTRAINT "OpportunityTask_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "OutboxEvent"
    ADD CONSTRAINT "OutboxEvent_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "PasswordReset"
    ADD CONSTRAINT "PasswordReset_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "PaymentProviderEvent"
    ADD CONSTRAINT "PaymentProviderEvent_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "PaymentRefund"
    ADD CONSTRAINT "PaymentRefund_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "PaymentTerm"
    ADD CONSTRAINT "PaymentTerm_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "Payment"
    ADD CONSTRAINT "Payment_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "Payment"
    ADD CONSTRAINT "Payment_refund_scope_key" UNIQUE (id, "invoiceId", "companyId");

ALTER TABLE ONLY "PayrollBatch"
    ADD CONSTRAINT "PayrollBatch_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "PipelineCustomStage"
    ADD CONSTRAINT "PipelineCustomStage_order_key" UNIQUE ("companyId", "afterStage", "position") DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY "PipelineCustomStage"
    ADD CONSTRAINT "PipelineCustomStage_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "PipelinePlacement"
    ADD CONSTRAINT "PipelinePlacement_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "PortalAccess"
    ADD CONSTRAINT "PortalAccess_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "Product"
    ADD CONSTRAINT "Product_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "Property"
    ADD CONSTRAINT "Property_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "QuoteInstallment"
    ADD CONSTRAINT "QuoteInstallment_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "QuoteLineItem"
    ADD CONSTRAINT "QuoteLineItem_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "QuoteTemplateLine"
    ADD CONSTRAINT "QuoteTemplateLine_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "QuoteTemplate"
    ADD CONSTRAINT "QuoteTemplate_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "QuoteVersion"
    ADD CONSTRAINT "QuoteVersion_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "Quote"
    ADD CONSTRAINT "Quote_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "ReminderAttempt"
    ADD CONSTRAINT "ReminderAttempt_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "ReminderEpisode"
    ADD CONSTRAINT "ReminderEpisode_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "ReminderMutation"
    ADD CONSTRAINT "ReminderMutation_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "ReminderOccurrence"
    ADD CONSTRAINT "ReminderOccurrence_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "ReminderSettings"
    ADD CONSTRAINT "ReminderSettings_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "RequestAssessment"
    ADD CONSTRAINT "RequestAssessment_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "RequestFormBookable"
    ADD CONSTRAINT "RequestFormBookable_pkey" PRIMARY KEY ("formId", "userId");

ALTER TABLE ONLY "RequestFormImage"
    ADD CONSTRAINT "RequestFormImage_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "RequestFormService"
    ADD CONSTRAINT "RequestFormService_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "RequestForm"
    ADD CONSTRAINT "RequestForm_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "RevenueGoal"
    ADD CONSTRAINT "RevenueGoal_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "ScheduleEvent"
    ADD CONSTRAINT "ScheduleEvent_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "ScheduleTaskAssignment"
    ADD CONSTRAINT "ScheduleTaskAssignment_pkey" PRIMARY KEY ("taskId", "userId");

ALTER TABLE ONLY "ScheduleTask"
    ADD CONSTRAINT "ScheduleTask_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "SentEmail"
    ADD CONSTRAINT "SentEmail_pkey" PRIMARY KEY ("outboxId");

ALTER TABLE ONLY "ServiceRequest"
    ADD CONSTRAINT "ServiceRequest_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "Session"
    ADD CONSTRAINT "Session_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "Tag"
    ADD CONSTRAINT "Tag_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "TankMixtureItem"
    ADD CONSTRAINT "TankMixtureItem_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "TankMixture"
    ADD CONSTRAINT "TankMixture_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "TaxGroupMember"
    ADD CONSTRAINT "TaxGroupMember_pkey" PRIMARY KEY ("groupId", "rateId");

ALTER TABLE ONLY "Tax"
    ADD CONSTRAINT "Tax_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "TimeCategory"
    ADD CONSTRAINT "TimeCategory_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "TimeEntry"
    ADD CONSTRAINT "TimeEntry_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "TimeMutation"
    ADD CONSTRAINT "TimeMutation_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "TimeSettings"
    ADD CONSTRAINT "TimeSettings_pkey" PRIMARY KEY ("companyId");

ALTER TABLE ONLY "TimeWaypoint"
    ADD CONSTRAINT "TimeWaypoint_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "UserMfa"
    ADD CONSTRAINT "UserMfa_pkey" PRIMARY KEY ("userId");

ALTER TABLE ONLY "User"
    ADD CONSTRAINT "User_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "VisitAssignment"
    ADD CONSTRAINT "VisitAssignment_pkey" PRIMARY KEY ("visitId", "userId");

ALTER TABLE ONLY "VisitLineItem"
    ADD CONSTRAINT "VisitLineItem_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY "Visit"
    ADD CONSTRAINT "Visit_pkey" PRIMARY KEY (id);

-- Indexes

CREATE UNIQUE INDEX "AppointmentReminderSettings_companyId_key" ON "AppointmentReminderSettings" USING btree ("companyId");

CREATE UNIQUE INDEX "AppointmentReminder_assessment_slot_key" ON "AppointmentReminder" USING btree ("assessmentId", slot, "appointmentStartAt") WHERE ((NOT manual) AND ("assessmentId" IS NOT NULL));

CREATE INDEX "AppointmentReminder_companyId_assessmentId_idx" ON "AppointmentReminder" USING btree ("companyId", "assessmentId");

CREATE INDEX "AppointmentReminder_companyId_state_idx" ON "AppointmentReminder" USING btree ("companyId", state);

CREATE INDEX "AppointmentReminder_companyId_visitId_idx" ON "AppointmentReminder" USING btree ("companyId", "visitId");

CREATE UNIQUE INDEX "AppointmentReminder_outboxId_key" ON "AppointmentReminder" USING btree ("outboxId");

CREATE UNIQUE INDEX "AppointmentReminder_visit_slot_key" ON "AppointmentReminder" USING btree ("visitId", slot, "appointmentStartAt") WHERE ((NOT manual) AND ("visitId" IS NOT NULL));

CREATE INDEX "Attachment_companyId_clientId_idx" ON "Attachment" USING btree ("companyId", "clientId");

CREATE UNIQUE INDEX "Attachment_companyId_idempotencyKey_key" ON "Attachment" USING btree ("companyId", "idempotencyKey");

CREATE INDEX "Attachment_companyId_jobId_idx" ON "Attachment" USING btree ("companyId", "jobId");

CREATE INDEX "Attachment_companyId_noteId_idx" ON "Attachment" USING btree ("companyId", "noteId");

CREATE UNIQUE INDEX "Attachment_objectKey_key" ON "Attachment" USING btree ("objectKey");

CREATE INDEX "AuditLog_companyId_createdAt_idx" ON "AuditLog" USING btree ("companyId", "createdAt");

CREATE INDEX "AutomationRule_companyId_active_idx" ON "AutomationRule" USING btree ("companyId", active);

CREATE UNIQUE INDEX "AutomationRule_company_id_key" ON "AutomationRule" USING btree ("companyId", id);

CREATE INDEX "AutomationRun_companyId_ranAt_idx" ON "AutomationRun" USING btree ("companyId", "ranAt");

CREATE UNIQUE INDEX "AutomationRun_ruleId_entityId_eventAt_key" ON "AutomationRun" USING btree ("ruleId", "entityId", "eventAt");

CREATE UNIQUE INDEX "ChecklistAsset_companyId_idempotencyKey_key" ON "ChecklistAsset" USING btree ("companyId", "idempotencyKey");

CREATE INDEX "ChecklistAsset_companyId_instanceId_idx" ON "ChecklistAsset" USING btree ("companyId", "instanceId");

CREATE UNIQUE INDEX "ChecklistAsset_objectKey_key" ON "ChecklistAsset" USING btree ("objectKey");

CREATE UNIQUE INDEX "ChecklistAsset_sealedKey_key" ON "ChecklistAsset" USING btree ("sealedKey");

CREATE UNIQUE INDEX "ChecklistEmail_companyId_idempotencyKey_key" ON "ChecklistEmail" USING btree ("companyId", "idempotencyKey");

CREATE UNIQUE INDEX "ChecklistEmail_outboxId_key" ON "ChecklistEmail" USING btree ("outboxId");

CREATE UNIQUE INDEX "ChecklistInstance_assessmentId_templateId_key" ON "ChecklistInstance" USING btree ("assessmentId", "templateId");

CREATE INDEX "ChecklistInstance_companyId_jobId_idx" ON "ChecklistInstance" USING btree ("companyId", "jobId");

CREATE UNIQUE INDEX "ChecklistInstance_visitId_templateId_key" ON "ChecklistInstance" USING btree ("visitId", "templateId");

CREATE INDEX "ChecklistItem_companyId_jobId_idx" ON "ChecklistItem" USING btree ("companyId", "jobId");

CREATE UNIQUE INDEX "ChecklistSubmission_companyId_idempotencyKey_key" ON "ChecklistSubmission" USING btree ("companyId", "idempotencyKey");

CREATE INDEX "ChecklistSubmission_companyId_savedAt_idx" ON "ChecklistSubmission" USING btree ("companyId", "savedAt");

CREATE UNIQUE INDEX "ChecklistSubmission_instanceId_version_key" ON "ChecklistSubmission" USING btree ("instanceId", version);

CREATE UNIQUE INDEX "ChecklistTemplateRevision_templateId_version_key" ON "ChecklistTemplateRevision" USING btree ("templateId", version);

CREATE INDEX "ChecklistTemplate_companyId_active_idx" ON "ChecklistTemplate" USING btree ("companyId", active);

CREATE UNIQUE INDEX "ChecklistTemplate_currentRevisionId_key" ON "ChecklistTemplate" USING btree ("currentRevisionId");

CREATE INDEX "ChemicalTreatmentItem_companyId_chemicalId_idx" ON "ChemicalTreatmentItem" USING btree ("companyId", "chemicalId");

CREATE UNIQUE INDEX "ChemicalTreatmentItem_treatmentId_position_key" ON "ChemicalTreatmentItem" USING btree ("treatmentId", "position");

CREATE INDEX "ChemicalTreatment_companyId_appliedOn_idx" ON "ChemicalTreatment" USING btree ("companyId", "appliedOn");

CREATE INDEX "ChemicalTreatment_companyId_clientId_idx" ON "ChemicalTreatment" USING btree ("companyId", "clientId");

CREATE UNIQUE INDEX "ChemicalTreatment_company_id_key" ON "ChemicalTreatment" USING btree ("companyId", id);

CREATE INDEX "Chemical_companyId_idx" ON "Chemical" USING btree ("companyId");

CREATE UNIQUE INDEX "Chemical_company_id_key" ON "Chemical" USING btree ("companyId", id);

CREATE UNIQUE INDEX "Chemical_company_name_key" ON "Chemical" USING btree ("companyId", lower(name));

CREATE INDEX "ClientContact_companyId_clientId_active_idx" ON "ClientContact" USING btree ("companyId", "clientId", active);

CREATE INDEX "ClientInitialBalance_companyId_clientId_idx" ON "ClientInitialBalance" USING btree ("companyId", "clientId");

CREATE UNIQUE INDEX "ClientInitialBalance_companyId_idempotencyKey_key" ON "ClientInitialBalance" USING btree ("companyId", "idempotencyKey");

CREATE INDEX "ClientPayment_companyId_clientId_createdAt_idx" ON "ClientPayment" USING btree ("companyId", "clientId", "createdAt");

CREATE UNIQUE INDEX "ClientPayment_companyId_idempotencyKey_key" ON "ClientPayment" USING btree ("companyId", "idempotencyKey");

CREATE UNIQUE INDEX "ClientPayment_company_id_key" ON "ClientPayment" USING btree ("companyId", id);

CREATE INDEX "ClientTag_companyId_tagId_idx" ON "ClientTag" USING btree ("companyId", "tagId");

CREATE INDEX "Client_companyId_archived_leadSourceId_idx" ON "Client" USING btree ("companyId", archived, "leadSourceId");

CREATE INDEX "Client_companyId_name_idx" ON "Client" USING btree ("companyId", name);

CREATE UNIQUE INDEX "Client_company_id_key" ON "Client" USING btree ("companyId", id);

CREATE INDEX "CompanyLogo_companyId_idx" ON "CompanyLogo" USING btree ("companyId");

CREATE UNIQUE INDEX "CompanyLogo_objectKey_key" ON "CompanyLogo" USING btree ("objectKey");

CREATE UNIQUE INDEX "CompanyLogo_sealedKey_key" ON "CompanyLogo" USING btree ("sealedKey");

CREATE UNIQUE INDEX "Company_clientHubKey_key" ON "Company" USING btree ("clientHubKey");

CREATE UNIQUE INDEX "Company_logoId_key" ON "Company" USING btree ("logoId");

CREATE INDEX "ContactProperty_propertyId_idx" ON "ContactProperty" USING btree ("propertyId");

CREATE UNIQUE INDEX "CrewMember_crewId_userId_key" ON "CrewMember" USING btree ("crewId", "userId");

CREATE UNIQUE INDEX "CrewMember_userId_key" ON "CrewMember" USING btree ("userId");

CREATE INDEX "Crew_companyId_idx" ON "Crew" USING btree ("companyId");

CREATE UNIQUE INDEX "Crew_company_name_key" ON "Crew" USING btree ("companyId", lower(name));

CREATE UNIQUE INDEX "Crew_scope_key" ON "Crew" USING btree ("companyId", id);

CREATE INDEX "CustomFieldValue_companyId_entityType_entityId_idx" ON "CustomFieldValue" USING btree ("companyId", "entityType", "entityId");

CREATE UNIQUE INDEX "CustomFieldValue_fieldId_entityType_entityId_key" ON "CustomFieldValue" USING btree ("fieldId", "entityType", "entityId");

CREATE INDEX "CustomField_companyId_target_idx" ON "CustomField" USING btree ("companyId", target);

CREATE UNIQUE INDEX "CustomField_companyId_target_name_key" ON "CustomField" USING btree ("companyId", target, name);

CREATE INDEX "DepositApplication_companyId_depositId_idx" ON "DepositApplication" USING btree ("companyId", "depositId");

CREATE UNIQUE INDEX "DepositApplication_companyId_idempotencyKey_key" ON "DepositApplication" USING btree ("companyId", "idempotencyKey");

CREATE INDEX "DepositApplication_companyId_invoiceId_idx" ON "DepositApplication" USING btree ("companyId", "invoiceId");

CREATE INDEX "DepositRefund_companyId_depositId_idx" ON "DepositRefund" USING btree ("companyId", "depositId");

CREATE UNIQUE INDEX "DepositRefund_companyId_idempotencyKey_key" ON "DepositRefund" USING btree ("companyId", "idempotencyKey");

CREATE INDEX "Deposit_companyId_clientId_idx" ON "Deposit" USING btree ("companyId", "clientId");

CREATE UNIQUE INDEX "Deposit_companyId_idempotencyKey_key" ON "Deposit" USING btree ("companyId", "idempotencyKey");

CREATE INDEX "Deposit_companyId_quoteId_idx" ON "Deposit" USING btree ("companyId", "quoteId");

CREATE UNIQUE INDEX "Deposit_company_client_id_key" ON "Deposit" USING btree ("companyId", "clientId", id);

CREATE INDEX "EmailFeedbackEvent_companyId_receivedAt_idx" ON "EmailFeedbackEvent" USING btree ("companyId", "receivedAt");

CREATE INDEX "EmailFeedbackEvent_outboxEventId_idx" ON "EmailFeedbackEvent" USING btree ("outboxEventId");

CREATE UNIQUE INDEX "EmailFeedbackEvent_provider_providerEventId_key" ON "EmailFeedbackEvent" USING btree (provider, "providerEventId");

CREATE UNIQUE INDEX "EmailSuppression_active_key" ON "EmailSuppression" USING btree ("companyId", address) WHERE ("liftedAt" IS NULL);

CREATE INDEX "EmailSuppression_companyId_createdAt_idx" ON "EmailSuppression" USING btree ("companyId", "createdAt");

CREATE UNIQUE INDEX "ExpenseCode_companyId_normalizedLabel_key" ON "ExpenseCode" USING btree ("companyId", "normalizedLabel");

CREATE UNIQUE INDEX "ExpenseMutation_companyId_key_key" ON "ExpenseMutation" USING btree ("companyId", key);

CREATE INDEX "ExpenseReceipt_companyId_expenseId_idx" ON "ExpenseReceipt" USING btree ("companyId", "expenseId");

CREATE UNIQUE INDEX "ExpenseReceipt_objectKey_key" ON "ExpenseReceipt" USING btree ("objectKey");

CREATE UNIQUE INDEX "ExpenseReceipt_sealedKey_key" ON "ExpenseReceipt" USING btree ("sealedKey");

CREATE INDEX "Expense_companyId_createdById_idx" ON "Expense" USING btree ("companyId", "createdById");

CREATE INDEX "Expense_companyId_expenseDate_idx" ON "Expense" USING btree ("companyId", "expenseDate");

CREATE INDEX "Expense_companyId_jobId_idx" ON "Expense" USING btree ("companyId", "jobId");

CREATE INDEX "Expense_companyId_reimbursableToId_paidAt_idx" ON "Expense" USING btree ("companyId", "reimbursableToId", "paidAt");

CREATE UNIQUE INDEX "InvoiceBatch_companyId_idempotencyKey_key" ON "InvoiceBatch" USING btree ("companyId", "idempotencyKey");

CREATE UNIQUE INDEX "InvoiceBatch_company_id_key" ON "InvoiceBatch" USING btree ("companyId", id);

CREATE UNIQUE INDEX "InvoiceCharge_active_claim_key" ON "InvoiceCharge" USING btree ("companyId", "claimKey") WHERE (("claimKey" IS NOT NULL) AND ("releasedAt" IS NULL));

CREATE INDEX "InvoiceCharge_companyId_claimKey_idx" ON "InvoiceCharge" USING btree ("companyId", "claimKey");

CREATE INDEX "InvoiceCharge_companyId_jobId_kind_periodStart_periodEnd_idx" ON "InvoiceCharge" USING btree ("companyId", "jobId", kind, "periodStart", "periodEnd");

CREATE UNIQUE INDEX "InvoiceCharge_invoice_id_key" ON "InvoiceCharge" USING btree ("invoiceId", id);

CREATE UNIQUE INDEX "InvoiceCharge_scope_id_key" ON "InvoiceCharge" USING btree ("companyId", "invoiceId", "jobId", id);

CREATE INDEX "InvoiceCollectionClosure_companyId_invoiceId_idx" ON "InvoiceCollectionClosure" USING btree ("companyId", "invoiceId");

CREATE UNIQUE INDEX "InvoiceCollectionClosure_one_open_key" ON "InvoiceCollectionClosure" USING btree ("invoiceId") WHERE ("reopenedAt" IS NULL);

CREATE INDEX "InvoiceDeliveryItem_companyId_invoiceId_idx" ON "InvoiceDeliveryItem" USING btree ("companyId", "invoiceId");

CREATE UNIQUE INDEX "InvoiceDeliveryItem_deliveryId_invoiceId_key" ON "InvoiceDeliveryItem" USING btree ("deliveryId", "invoiceId");

CREATE UNIQUE INDEX "InvoiceDeliveryItem_deliveryId_position_key" ON "InvoiceDeliveryItem" USING btree ("deliveryId", "position");

CREATE UNIQUE INDEX "InvoiceDeliveryItem_outboxEventId_key" ON "InvoiceDeliveryItem" USING btree ("outboxEventId");

CREATE UNIQUE INDEX "InvoiceDelivery_companyId_idempotencyKey_key" ON "InvoiceDelivery" USING btree ("companyId", "idempotencyKey");

CREATE UNIQUE INDEX "InvoiceDelivery_company_id_method_key" ON "InvoiceDelivery" USING btree ("companyId", id, method);

CREATE UNIQUE INDEX "InvoiceJob_companyId_jobId_invoiceId_key" ON "InvoiceJob" USING btree ("companyId", "jobId", "invoiceId");

CREATE INDEX "InvoiceJob_companyId_propertyId_idx" ON "InvoiceJob" USING btree ("companyId", "propertyId");

CREATE UNIQUE INDEX "InvoiceJob_scope_id_key" ON "InvoiceJob" USING btree ("companyId", "invoiceId", "jobId", id);

CREATE INDEX "InvoiceVisitRelease_companyId_visitId_idx" ON "InvoiceVisitRelease" USING btree ("companyId", "visitId");

CREATE UNIQUE INDEX "InvoiceVisitRelease_invoiceId_visitId_key" ON "InvoiceVisitRelease" USING btree ("invoiceId", "visitId");

CREATE INDEX "InvoiceVisit_companyId_invoiceId_idx" ON "InvoiceVisit" USING btree ("companyId", "invoiceId");

CREATE UNIQUE INDEX "Invoice_companyId_billingKey_key" ON "Invoice" USING btree ("companyId", "billingKey");

CREATE UNIQUE INDEX "Invoice_companyId_jobId_id_key" ON "Invoice" USING btree ("companyId", "jobId", id);

CREATE INDEX "Invoice_companyId_jobId_periodStart_periodEnd_idx" ON "Invoice" USING btree ("companyId", "jobId", "periodStart", "periodEnd");

CREATE UNIQUE INDEX "Invoice_companyId_number_key" ON "Invoice" USING btree ("companyId", number);

CREATE INDEX "Invoice_companyId_status_idx" ON "Invoice" USING btree ("companyId", status);

CREATE UNIQUE INDEX "Invoice_company_client_id_key" ON "Invoice" USING btree ("companyId", "clientId", id);

CREATE UNIQUE INDEX "Invoice_company_id_reminder_owner" ON "Invoice" USING btree ("companyId", id);

CREATE UNIQUE INDEX "InvoicingMutation_companyId_key_key" ON "InvoicingMutation" USING btree ("companyId", key);

CREATE INDEX "InvoicingReminderInvoice_companyId_jobId_idx" ON "InvoicingReminderInvoice" USING btree ("companyId", "jobId");

CREATE INDEX "InvoicingReminder_companyId_assigneeId_idx" ON "InvoicingReminder" USING btree ("companyId", "assigneeId");

CREATE UNIQUE INDEX "InvoicingReminder_companyId_jobId_sourceKey_key" ON "InvoicingReminder" USING btree ("companyId", "jobId", "sourceKey");

CREATE INDEX "InvoicingReminder_companyId_jobId_state_idx" ON "InvoicingReminder" USING btree ("companyId", "jobId", state);

CREATE INDEX "InvoicingReminder_companyId_state_dueDate_idx" ON "InvoicingReminder" USING btree ("companyId", state, "dueDate");

CREATE UNIQUE INDEX "InvoicingReminder_scope_id_key" ON "InvoicingReminder" USING btree ("companyId", "jobId", id);

CREATE UNIQUE INDEX "InvoicingSettings_companyId_key" ON "InvoicingSettings" USING btree ("companyId");

CREATE INDEX "ItemImage_companyId_createdAt_idx" ON "ItemImage" USING btree ("companyId", "createdAt");

CREATE UNIQUE INDEX "ItemImage_objectKey_key" ON "ItemImage" USING btree ("objectKey");

CREATE UNIQUE INDEX "ItemImage_sealedKey_key" ON "ItemImage" USING btree ("sealedKey");

CREATE UNIQUE INDEX "JobChecklistBinding_jobId_templateId_key" ON "JobChecklistBinding" USING btree ("jobId", "templateId");

CREATE INDEX "JobFollowUp_companyId_jobId_idx" ON "JobFollowUp" USING btree ("companyId", "jobId");

CREATE UNIQUE INDEX "JobFollowUp_outboxId_key" ON "JobFollowUp" USING btree ("outboxId");

CREATE UNIQUE INDEX "JobFollowUp_tokenHash_key" ON "JobFollowUp" USING btree ("tokenHash");

CREATE INDEX "JobInstallment_companyId_jobId_idx" ON "JobInstallment" USING btree ("companyId", "jobId");

CREATE UNIQUE INDEX "JobInstallment_jobId_position_key" ON "JobInstallment" USING btree ("jobId", "position");

CREATE UNIQUE INDEX "JobInstallment_scope_key" ON "JobInstallment" USING btree ("companyId", "jobId", id);

CREATE UNIQUE INDEX "JobInvoicingPlan_companyId_jobId_id_key" ON "JobInvoicingPlan" USING btree ("companyId", "jobId", id);

CREATE INDEX "JobInvoicingPlan_companyId_jobId_idx" ON "JobInvoicingPlan" USING btree ("companyId", "jobId");

CREATE UNIQUE INDEX "JobInvoicingPlan_jobId_key" ON "JobInvoicingPlan" USING btree ("jobId");

CREATE INDEX "JobProfitFlag_companyId_flaggedAt_idx" ON "JobProfitFlag" USING btree ("companyId", "flaggedAt");

CREATE UNIQUE INDEX "JobProfitFlag_jobId_key" ON "JobProfitFlag" USING btree ("jobId");

CREATE INDEX "JobSignature_companyId_jobId_idx" ON "JobSignature" USING btree ("companyId", "jobId");

CREATE UNIQUE INDEX "Job_companyId_id_key" ON "Job" USING btree ("companyId", id);

CREATE UNIQUE INDEX "Job_companyId_number_key" ON "Job" USING btree ("companyId", number);

CREATE INDEX "Job_companyId_status_idx" ON "Job" USING btree ("companyId", status);

CREATE UNIQUE INDEX "Job_company_client_id_key" ON "Job" USING btree ("companyId", "clientId", id);

CREATE UNIQUE INDEX "Job_quoteId_key" ON "Job" USING btree ("quoteId");

CREATE UNIQUE INDEX "LeadSource_companyId_normalizedName_key" ON "LeadSource" USING btree ("companyId", "normalizedName");

CREATE INDEX "LegalAcknowledgment_companyId_clientId_idx" ON "LegalAcknowledgment" USING btree ("companyId", "clientId");

CREATE INDEX "LegalAcknowledgment_versionId_clientId_idx" ON "LegalAcknowledgment" USING btree ("versionId", "clientId");

CREATE UNIQUE INDEX "LegalDocumentVersion_companyId_kind_version_key" ON "LegalDocumentVersion" USING btree ("companyId", kind, version);

CREATE UNIQUE INDEX "LegalDocumentVersion_one_draft_key" ON "LegalDocumentVersion" USING btree ("companyId", kind) WHERE (status = 'DRAFT'::text);

CREATE UNIQUE INDEX "MfaChallenge_tokenHash_key" ON "MfaChallenge" USING btree ("tokenHash");

CREATE INDEX "MfaChallenge_userId_createdAt_idx" ON "MfaChallenge" USING btree ("userId", "createdAt");

CREATE UNIQUE INDEX "MfaRecoveryCode_userId_codeHash_key" ON "MfaRecoveryCode" USING btree ("userId", "codeHash");

CREATE INDEX "NoteMention_companyId_userId_readAt_idx" ON "NoteMention" USING btree ("companyId", "userId", "readAt");

CREATE UNIQUE INDEX "NoteMention_noteId_userId_key" ON "NoteMention" USING btree ("noteId", "userId");

CREATE INDEX "Note_companyId_clientId_idx" ON "Note" USING btree ("companyId", "clientId");

CREATE UNIQUE INDEX "Note_companyId_id_key" ON "Note" USING btree ("companyId", id);

CREATE UNIQUE INDEX "Note_companyId_idempotencyKey_key" ON "Note" USING btree ("companyId", "idempotencyKey");

CREATE INDEX "Note_companyId_invoiceId_idx" ON "Note" USING btree ("companyId", "invoiceId");

CREATE INDEX "Note_companyId_jobId_idx" ON "Note" USING btree ("companyId", "jobId");

CREATE INDEX "Note_companyId_quoteId_idx" ON "Note" USING btree ("companyId", "quoteId");

CREATE INDEX "Note_companyId_requestId_idx" ON "Note" USING btree ("companyId", "requestId");

CREATE INDEX "OnlinePayment_companyId_invoiceId_createdAt_idx" ON "OnlinePayment" USING btree ("companyId", "invoiceId", "createdAt");

CREATE INDEX "OnlinePayment_companyId_quoteId_createdAt_idx" ON "OnlinePayment" USING btree ("companyId", "quoteId", "createdAt");

CREATE UNIQUE INDEX "OnlinePayment_depositId_key" ON "OnlinePayment" USING btree ("depositId");

CREATE UNIQUE INDEX "OnlinePayment_paymentId_key" ON "OnlinePayment" USING btree ("paymentId");

CREATE UNIQUE INDEX "OnlinePayment_provider_sessionId_key" ON "OnlinePayment" USING btree (provider, "sessionId");

CREATE INDEX "OnlinePayment_status_expiresAt_idx" ON "OnlinePayment" USING btree (status, "expiresAt");

CREATE INDEX "OpportunityTask_companyId_quoteId_idx" ON "OpportunityTask" USING btree ("companyId", "quoteId");

CREATE INDEX "OpportunityTask_companyId_requestId_idx" ON "OpportunityTask" USING btree ("companyId", "requestId");

CREATE UNIQUE INDEX "OutboxEvent_company_id_reminder_owner" ON "OutboxEvent" USING btree ("companyId", id);

CREATE INDEX "OutboxEvent_status_availableAt_idx" ON "OutboxEvent" USING btree (status, "availableAt");

CREATE INDEX "OutboxEvent_status_leaseUntil_idx" ON "OutboxEvent" USING btree (status, "leaseUntil");

CREATE UNIQUE INDEX "OutboxEvent_team_reminder_key" ON "OutboxEvent" USING btree (((payload ->> 'kind'::text)), ((payload ->> 'id'::text)), ((payload ->> 'startAt'::text))) WHERE (type = 'team.reminder'::text);

CREATE UNIQUE INDEX "PasswordReset_one_open_key" ON "PasswordReset" USING btree ("userId") WHERE (("usedAt" IS NULL) AND ("revokedAt" IS NULL));

CREATE UNIQUE INDEX "PasswordReset_tokenHash_key" ON "PasswordReset" USING btree ("tokenHash");

CREATE INDEX "PasswordReset_userId_requestedAt_idx" ON "PasswordReset" USING btree ("userId", "requestedAt");

CREATE INDEX "PaymentProviderEvent_onlinePaymentId_idx" ON "PaymentProviderEvent" USING btree ("onlinePaymentId");

CREATE UNIQUE INDEX "PaymentProviderEvent_provider_eventId_key" ON "PaymentProviderEvent" USING btree (provider, "eventId");

CREATE UNIQUE INDEX "PaymentRefund_companyId_idempotencyKey_key" ON "PaymentRefund" USING btree ("companyId", "idempotencyKey");

CREATE INDEX "PaymentRefund_companyId_invoiceId_idx" ON "PaymentRefund" USING btree ("companyId", "invoiceId");

CREATE INDEX "PaymentRefund_companyId_paymentId_idx" ON "PaymentRefund" USING btree ("companyId", "paymentId");

CREATE UNIQUE INDEX "PaymentTerm_companyId_name_key" ON "PaymentTerm" USING btree ("companyId", lower(name));

CREATE INDEX "Payment_clientPaymentId_idx" ON "Payment" USING btree ("clientPaymentId");

CREATE UNIQUE INDEX "Payment_client_payment_invoice_key" ON "Payment" USING btree ("clientPaymentId", "invoiceId") WHERE ("clientPaymentId" IS NOT NULL);

CREATE UNIQUE INDEX "Payment_companyId_idempotencyKey_key" ON "Payment" USING btree ("companyId", "idempotencyKey");

CREATE INDEX "Payment_companyId_invoiceId_idx" ON "Payment" USING btree ("companyId", "invoiceId");

CREATE INDEX "PayrollBatch_companyId_createdAt_idx" ON "PayrollBatch" USING btree ("companyId", "createdAt");

CREATE UNIQUE INDEX "PayrollBatch_companyId_idempotencyKey_key" ON "PayrollBatch" USING btree ("companyId", "idempotencyKey");

CREATE UNIQUE INDEX "PipelineCustomStage_companyId_id_key" ON "PipelineCustomStage" USING btree ("companyId", id);

CREATE INDEX "PipelinePlacement_companyId_stageId_idx" ON "PipelinePlacement" USING btree ("companyId", "stageId");

CREATE UNIQUE INDEX "PipelinePlacement_quoteId_key" ON "PipelinePlacement" USING btree ("quoteId");

CREATE UNIQUE INDEX "PipelinePlacement_requestId_key" ON "PipelinePlacement" USING btree ("requestId");

CREATE INDEX "PortalAccess_companyId_clientId_idx" ON "PortalAccess" USING btree ("companyId", "clientId");

CREATE UNIQUE INDEX "PortalAccess_company_id_key" ON "PortalAccess" USING btree ("companyId", id);

CREATE INDEX "PortalAccess_expiresAt_idx" ON "PortalAccess" USING btree ("expiresAt");

CREATE UNIQUE INDEX "PortalAccess_tokenHash_key" ON "PortalAccess" USING btree ("tokenHash");

CREATE INDEX "Product_companyId_name_idx" ON "Product" USING btree ("companyId", name);

CREATE UNIQUE INDEX "Product_company_id_key" ON "Product" USING btree ("companyId", id);

CREATE INDEX "Property_companyId_clientId_idx" ON "Property" USING btree ("companyId", "clientId");

CREATE UNIQUE INDEX "Property_company_client_id_key" ON "Property" USING btree ("companyId", "clientId", id);

CREATE INDEX "Property_locationSource_locatedAt_idx" ON "Property" USING btree ("locationSource", "locatedAt");

CREATE INDEX "QuoteInstallment_companyId_quoteId_idx" ON "QuoteInstallment" USING btree ("companyId", "quoteId");

CREATE UNIQUE INDEX "QuoteInstallment_quoteId_position_key" ON "QuoteInstallment" USING btree ("quoteId", "position");

CREATE UNIQUE INDEX "QuoteTemplateLine_position_key" ON "QuoteTemplateLine" USING btree ("templateId", "position");

CREATE INDEX "QuoteTemplateLine_templateId_idx" ON "QuoteTemplateLine" USING btree ("templateId");

CREATE UNIQUE INDEX "QuoteTemplate_companyId_name_key" ON "QuoteTemplate" USING btree ("companyId", name);

CREATE UNIQUE INDEX "QuoteVersion_active_key" ON "QuoteVersion" USING btree ("quoteId") WHERE ("supersededAt" IS NULL);

CREATE INDEX "QuoteVersion_companyId_quoteId_idx" ON "QuoteVersion" USING btree ("companyId", "quoteId");

CREATE UNIQUE INDEX "QuoteVersion_quoteId_version_key" ON "QuoteVersion" USING btree ("quoteId", version);

CREATE UNIQUE INDEX "Quote_companyId_number_key" ON "Quote" USING btree ("companyId", number);

CREATE INDEX "Quote_companyId_status_idx" ON "Quote" USING btree ("companyId", status);

CREATE UNIQUE INDEX "Quote_company_client_id_key" ON "Quote" USING btree ("companyId", "clientId", id);

CREATE UNIQUE INDEX "Quote_company_id_reminder_owner" ON "Quote" USING btree ("companyId", id);

CREATE INDEX "ReminderAttempt_companyId_occurrenceId_authorizedAt_idx" ON "ReminderAttempt" USING btree ("companyId", "occurrenceId", "authorizedAt");

CREATE UNIQUE INDEX "ReminderAttempt_leaseToken_key" ON "ReminderAttempt" USING btree ("leaseToken");

CREATE INDEX "ReminderEpisode_companyId_id_idx" ON "ReminderEpisode" USING btree ("companyId", id);

CREATE INDEX "ReminderEpisode_companyId_invoiceId_supersededAt_idx" ON "ReminderEpisode" USING btree ("companyId", "invoiceId", "supersededAt");

CREATE INDEX "ReminderEpisode_companyId_quoteId_supersededAt_idx" ON "ReminderEpisode" USING btree ("companyId", "quoteId", "supersededAt");

CREATE UNIQUE INDEX "ReminderEpisode_company_id_owner" ON "ReminderEpisode" USING btree ("companyId", id);

CREATE UNIQUE INDEX "ReminderEpisode_current_invoice" ON "ReminderEpisode" USING btree ("companyId", "invoiceId") WHERE (("supersededAt" IS NULL) AND ("invoiceId" IS NOT NULL));

CREATE UNIQUE INDEX "ReminderEpisode_current_quote" ON "ReminderEpisode" USING btree ("companyId", "quoteId") WHERE (("supersededAt" IS NULL) AND ("quoteId" IS NOT NULL));

CREATE UNIQUE INDEX "ReminderEpisode_originalOutboxId_key" ON "ReminderEpisode" USING btree ("originalOutboxId");

CREATE UNIQUE INDEX "ReminderMutation_companyId_key_key" ON "ReminderMutation" USING btree ("companyId", key);

CREATE INDEX "ReminderOccurrence_companyId_dueAt_idx" ON "ReminderOccurrence" USING btree ("companyId", "dueAt");

CREATE UNIQUE INDEX "ReminderOccurrence_company_id_owner" ON "ReminderOccurrence" USING btree ("companyId", id);

CREATE UNIQUE INDEX "ReminderOccurrence_episodeId_slot_key" ON "ReminderOccurrence" USING btree ("episodeId", slot);

CREATE UNIQUE INDEX "ReminderOccurrence_outboxId_key" ON "ReminderOccurrence" USING btree ("outboxId");

CREATE INDEX "ReminderOccurrence_state_checkAfter_idx" ON "ReminderOccurrence" USING btree (state, "checkAfter");

CREATE INDEX "ReminderOccurrence_state_dueAt_idx" ON "ReminderOccurrence" USING btree (state, "dueAt");

CREATE UNIQUE INDEX "ReminderSettings_companyId_key" ON "ReminderSettings" USING btree ("companyId");

CREATE INDEX "RequestAssessment_companyId_startAt_idx" ON "RequestAssessment" USING btree ("companyId", "startAt");

CREATE UNIQUE INDEX "RequestAssessment_company_id_key" ON "RequestAssessment" USING btree ("companyId", id);

CREATE UNIQUE INDEX "RequestAssessment_requestId_key" ON "RequestAssessment" USING btree ("requestId");

CREATE INDEX "RequestAssessment_team_reminder_due_idx" ON "RequestAssessment" USING btree ("startAt") WHERE (("teamReminderMinutes" IS NOT NULL) AND (status = 'SCHEDULED'::"VisitStatus") AND (NOT anytime));

CREATE INDEX "RequestAssessment_unscheduled_idx" ON "RequestAssessment" USING btree ("companyId", "createdAt") WHERE ("startAt" IS NULL);

CREATE INDEX "RequestFormBookable_userId_idx" ON "RequestFormBookable" USING btree ("userId");

CREATE INDEX "RequestFormImage_companyId_requestId_idx" ON "RequestFormImage" USING btree ("companyId", "requestId");

CREATE INDEX "RequestFormImage_formId_createdAt_idx" ON "RequestFormImage" USING btree ("formId", "createdAt");

CREATE UNIQUE INDEX "RequestFormImage_objectKey_key" ON "RequestFormImage" USING btree ("objectKey");

CREATE UNIQUE INDEX "RequestFormImage_sealedKey_key" ON "RequestFormImage" USING btree ("sealedKey");

CREATE INDEX "RequestFormImage_status_createdAt_idx" ON "RequestFormImage" USING btree (status, "createdAt");

CREATE INDEX "RequestFormService_formId_position_idx" ON "RequestFormService" USING btree ("formId", "position");

CREATE UNIQUE INDEX "RequestFormService_formId_productId_key" ON "RequestFormService" USING btree ("formId", "productId");

CREATE INDEX "RequestForm_companyId_idx" ON "RequestForm" USING btree ("companyId");

CREATE UNIQUE INDEX "RequestForm_company_id_key" ON "RequestForm" USING btree ("companyId", id);

CREATE UNIQUE INDEX "RequestForm_one_default_key" ON "RequestForm" USING btree ("companyId") WHERE "isDefault";

CREATE UNIQUE INDEX "RequestForm_slug_key" ON "RequestForm" USING btree (slug);

CREATE UNIQUE INDEX "RevenueGoal_companyId_year_key" ON "RevenueGoal" USING btree ("companyId", year);

CREATE INDEX "ScheduleEvent_companyId_startAt_idx" ON "ScheduleEvent" USING btree ("companyId", "startAt");

CREATE INDEX "ScheduleTaskAssignment_companyId_userId_idx" ON "ScheduleTaskAssignment" USING btree ("companyId", "userId");

CREATE INDEX "ScheduleTask_companyId_clientId_idx" ON "ScheduleTask" USING btree ("companyId", "clientId");

CREATE UNIQUE INDEX "ScheduleTask_companyId_id_key" ON "ScheduleTask" USING btree ("companyId", id);

CREATE INDEX "ScheduleTask_companyId_seriesId_idx" ON "ScheduleTask" USING btree ("companyId", "seriesId");

CREATE INDEX "ScheduleTask_companyId_startAt_idx" ON "ScheduleTask" USING btree ("companyId", "startAt");

CREATE INDEX "SentEmail_companyId_sentAt_idx" ON "SentEmail" USING btree ("companyId", "sentAt");

CREATE INDEX "ServiceRequest_companyId_status_idx" ON "ServiceRequest" USING btree ("companyId", status);

CREATE UNIQUE INDEX "ServiceRequest_company_id_key" ON "ServiceRequest" USING btree ("companyId", id);

CREATE UNIQUE INDEX "ServiceRequest_convertedJobId_key" ON "ServiceRequest" USING btree ("convertedJobId");

CREATE UNIQUE INDEX "ServiceRequest_convertedQuoteId_key" ON "ServiceRequest" USING btree ("convertedQuoteId");

CREATE UNIQUE INDEX "ServiceRequest_form_submission_key" ON "ServiceRequest" USING btree ("formId", "submissionKey") WHERE ("submissionKey" IS NOT NULL);

CREATE INDEX "ServiceRequest_pending_idx" ON "ServiceRequest" USING btree ("companyId") WHERE "approvalPending";

CREATE INDEX "Session_expiresAt_idx" ON "Session" USING btree ("expiresAt");

CREATE UNIQUE INDEX "Session_tokenHash_key" ON "Session" USING btree ("tokenHash");

CREATE UNIQUE INDEX "Tag_companyId_normalizedName_key" ON "Tag" USING btree ("companyId", "normalizedName");

CREATE UNIQUE INDEX "Tag_company_id_key" ON "Tag" USING btree ("companyId", id);

CREATE INDEX "TankMixtureItem_companyId_chemicalId_idx" ON "TankMixtureItem" USING btree ("companyId", "chemicalId");

CREATE UNIQUE INDEX "TankMixtureItem_mixtureId_position_key" ON "TankMixtureItem" USING btree ("mixtureId", "position");

CREATE INDEX "TankMixture_companyId_idx" ON "TankMixture" USING btree ("companyId");

CREATE UNIQUE INDEX "TankMixture_company_id_key" ON "TankMixture" USING btree ("companyId", id);

CREATE UNIQUE INDEX "TankMixture_company_name_key" ON "TankMixture" USING btree ("companyId", lower(name));

CREATE UNIQUE INDEX "Tax_active_name_key" ON "Tax" USING btree ("companyId", lower(name)) WHERE (NOT archived);

CREATE UNIQUE INDEX "Tax_companyId_id_key" ON "Tax" USING btree ("companyId", id);

CREATE INDEX "Tax_companyId_idx" ON "Tax" USING btree ("companyId");

CREATE UNIQUE INDEX "TimeCategory_companyId_code_key" ON "TimeCategory" USING btree ("companyId", code);

CREATE INDEX "TimeEntry_companyId_status_endedAt_idx" ON "TimeEntry" USING btree ("companyId", status, "endedAt");

CREATE INDEX "TimeEntry_companyId_userId_startedAt_idx" ON "TimeEntry" USING btree ("companyId", "userId", "startedAt");

CREATE UNIQUE INDEX "TimeEntry_one_active_per_employee" ON "TimeEntry" USING btree ("companyId", "userId") WHERE (("endedAt" IS NULL) AND ("deletedAt" IS NULL));

CREATE UNIQUE INDEX "TimeMutation_companyId_key_key" ON "TimeMutation" USING btree ("companyId", key);

CREATE INDEX "TimeWaypoint_companyId_entryId_idx" ON "TimeWaypoint" USING btree ("companyId", "entryId");

CREATE UNIQUE INDEX "TimeWaypoint_entryId_kind_key" ON "TimeWaypoint" USING btree ("entryId", kind);

CREATE UNIQUE INDEX "User_companyId_id_key" ON "User" USING btree ("companyId", id);

CREATE INDEX "User_companyId_idx" ON "User" USING btree ("companyId");

CREATE UNIQUE INDEX "User_email_key" ON "User" USING btree (email);

CREATE INDEX "VisitLineItem_visitId_position_idx" ON "VisitLineItem" USING btree ("visitId", "position");

CREATE UNIQUE INDEX "Visit_companyId_jobId_id_key" ON "Visit" USING btree ("companyId", "jobId", id);

CREATE INDEX "Visit_companyId_startAt_idx" ON "Visit" USING btree ("companyId", "startAt");

CREATE UNIQUE INDEX "Visit_company_id_key" ON "Visit" USING btree ("companyId", id);

CREATE INDEX "Visit_team_reminder_due_idx" ON "Visit" USING btree ("startAt") WHERE (("teamReminderMinutes" IS NOT NULL) AND (status = 'SCHEDULED'::"VisitStatus") AND (NOT anytime));

CREATE INDEX "Visit_unscheduled_idx" ON "Visit" USING btree ("companyId", "createdAt") WHERE ("startAt" IS NULL);

-- Foreign keys

ALTER TABLE ONLY "AppointmentReminderSettings"
    ADD CONSTRAINT "AppointmentReminderSettings_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "AppointmentReminder"
    ADD CONSTRAINT "AppointmentReminder_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "RequestAssessment"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "AppointmentReminder"
    ADD CONSTRAINT "AppointmentReminder_assessment_scope_fkey" FOREIGN KEY ("companyId", "assessmentId") REFERENCES "RequestAssessment"("companyId", id);

ALTER TABLE ONLY "AppointmentReminder"
    ADD CONSTRAINT "AppointmentReminder_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "AppointmentReminder"
    ADD CONSTRAINT "AppointmentReminder_outbox_scope_fkey" FOREIGN KEY ("companyId", "outboxId") REFERENCES "OutboxEvent"("companyId", id);

ALTER TABLE ONLY "AppointmentReminder"
    ADD CONSTRAINT "AppointmentReminder_sender_scope_fkey" FOREIGN KEY ("companyId", "sentById") REFERENCES "User"("companyId", id);

ALTER TABLE ONLY "AppointmentReminder"
    ADD CONSTRAINT "AppointmentReminder_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "Visit"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "AppointmentReminder"
    ADD CONSTRAINT "AppointmentReminder_visit_scope_fkey" FOREIGN KEY ("companyId", "visitId") REFERENCES "Visit"("companyId", id);

ALTER TABLE ONLY "AssessmentAssignment"
    ADD CONSTRAINT "AssessmentAssignment_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "RequestAssessment"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "AssessmentAssignment"
    ADD CONSTRAINT "AssessmentAssignment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Attachment"
    ADD CONSTRAINT "Attachment_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Attachment"
    ADD CONSTRAINT "Attachment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Attachment"
    ADD CONSTRAINT "Attachment_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Attachment"
    ADD CONSTRAINT "Attachment_noteId_fkey" FOREIGN KEY ("noteId") REFERENCES "Note"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "AuditLog"
    ADD CONSTRAINT "AuditLog_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "AuditLog"
    ADD CONSTRAINT "AuditLog_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "AutomationRule"
    ADD CONSTRAINT "AutomationRule_actionTagId_fkey" FOREIGN KEY ("actionTagId") REFERENCES "Tag"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "AutomationRule"
    ADD CONSTRAINT "AutomationRule_author_scope_fkey" FOREIGN KEY ("companyId", "createdById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "AutomationRule"
    ADD CONSTRAINT "AutomationRule_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "AutomationRule"
    ADD CONSTRAINT "AutomationRule_tag_scope_fkey" FOREIGN KEY ("companyId", "actionTagId") REFERENCES "Tag"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "AutomationRun"
    ADD CONSTRAINT "AutomationRun_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "AutomationRun"
    ADD CONSTRAINT "AutomationRun_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "AutomationRule"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "AutomationRun"
    ADD CONSTRAINT "AutomationRun_rule_scope_fkey" FOREIGN KEY ("companyId", "ruleId") REFERENCES "AutomationRule"("companyId", id) ON DELETE CASCADE;

ALTER TABLE ONLY "ChecklistAsset"
    ADD CONSTRAINT "ChecklistAsset_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ChecklistAsset"
    ADD CONSTRAINT "ChecklistAsset_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "ChecklistInstance"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ChecklistEmail"
    ADD CONSTRAINT "ChecklistEmail_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ChecklistEmail"
    ADD CONSTRAINT "ChecklistEmail_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "ChecklistInstance"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ChecklistEmail"
    ADD CONSTRAINT "ChecklistEmail_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "ChecklistSubmission"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ChecklistInstance"
    ADD CONSTRAINT "ChecklistInstance_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "RequestAssessment"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ChecklistInstance"
    ADD CONSTRAINT "ChecklistInstance_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ChecklistInstance"
    ADD CONSTRAINT "ChecklistInstance_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ChecklistInstance"
    ADD CONSTRAINT "ChecklistInstance_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "ChecklistTemplate"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ChecklistInstance"
    ADD CONSTRAINT "ChecklistInstance_templateRevisionId_fkey" FOREIGN KEY ("templateRevisionId") REFERENCES "ChecklistTemplateRevision"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ChecklistInstance"
    ADD CONSTRAINT "ChecklistInstance_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "Visit"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ChecklistItem"
    ADD CONSTRAINT "ChecklistItem_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ChecklistItem"
    ADD CONSTRAINT "ChecklistItem_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ChecklistSubmission"
    ADD CONSTRAINT "ChecklistSubmission_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ChecklistSubmission"
    ADD CONSTRAINT "ChecklistSubmission_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "ChecklistInstance"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ChecklistSubmission"
    ADD CONSTRAINT "ChecklistSubmission_savedById_fkey" FOREIGN KEY ("savedById") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ChecklistTemplateRevision"
    ADD CONSTRAINT "ChecklistTemplateRevision_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ChecklistTemplateRevision"
    ADD CONSTRAINT "ChecklistTemplateRevision_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "ChecklistTemplate"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ChecklistTemplate"
    ADD CONSTRAINT "ChecklistTemplate_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ChecklistTemplate"
    ADD CONSTRAINT "ChecklistTemplate_currentRevisionId_fkey" FOREIGN KEY ("currentRevisionId") REFERENCES "ChecklistTemplateRevision"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "ChemicalTreatmentItem"
    ADD CONSTRAINT "ChemicalTreatmentItem_chemicalId_fkey" FOREIGN KEY ("chemicalId") REFERENCES "Chemical"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ChemicalTreatmentItem"
    ADD CONSTRAINT "ChemicalTreatmentItem_chemical_scope_fkey" FOREIGN KEY ("companyId", "chemicalId") REFERENCES "Chemical"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "ChemicalTreatmentItem"
    ADD CONSTRAINT "ChemicalTreatmentItem_treatmentId_fkey" FOREIGN KEY ("treatmentId") REFERENCES "ChemicalTreatment"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "ChemicalTreatmentItem"
    ADD CONSTRAINT "ChemicalTreatmentItem_treatment_scope_fkey" FOREIGN KEY ("companyId", "treatmentId") REFERENCES "ChemicalTreatment"("companyId", id) ON DELETE CASCADE;

ALTER TABLE ONLY "ChemicalTreatment"
    ADD CONSTRAINT "ChemicalTreatment_applicatorId_fkey" FOREIGN KEY ("applicatorId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ChemicalTreatment"
    ADD CONSTRAINT "ChemicalTreatment_applicator_scope_fkey" FOREIGN KEY ("companyId", "applicatorId") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "ChemicalTreatment"
    ADD CONSTRAINT "ChemicalTreatment_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ChemicalTreatment"
    ADD CONSTRAINT "ChemicalTreatment_client_scope_fkey" FOREIGN KEY ("companyId", "clientId") REFERENCES "Client"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "ChemicalTreatment"
    ADD CONSTRAINT "ChemicalTreatment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ChemicalTreatment"
    ADD CONSTRAINT "ChemicalTreatment_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ChemicalTreatment"
    ADD CONSTRAINT "ChemicalTreatment_job_scope_fkey" FOREIGN KEY ("companyId", "clientId", "jobId") REFERENCES "Job"("companyId", "clientId", id) ON DELETE RESTRICT DEFERRABLE;

ALTER TABLE ONLY "ChemicalTreatment"
    ADD CONSTRAINT "ChemicalTreatment_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ChemicalTreatment"
    ADD CONSTRAINT "ChemicalTreatment_property_scope_fkey" FOREIGN KEY ("companyId", "clientId", "propertyId") REFERENCES "Property"("companyId", "clientId", id) ON DELETE RESTRICT DEFERRABLE;

ALTER TABLE ONLY "ChemicalTreatment"
    ADD CONSTRAINT "ChemicalTreatment_recorder_scope_fkey" FOREIGN KEY ("companyId", "recordedById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "ChemicalTreatment"
    ADD CONSTRAINT "ChemicalTreatment_remover_scope_fkey" FOREIGN KEY ("companyId", "deletedById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "Chemical"
    ADD CONSTRAINT "Chemical_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ClientContact"
    ADD CONSTRAINT "ClientContact_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ClientContact"
    ADD CONSTRAINT "ClientContact_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ClientInitialBalance"
    ADD CONSTRAINT "ClientInitialBalance_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ClientInitialBalance"
    ADD CONSTRAINT "ClientInitialBalance_client_scope_fkey" FOREIGN KEY ("companyId", "clientId") REFERENCES "Client"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "ClientInitialBalance"
    ADD CONSTRAINT "ClientInitialBalance_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ClientInitialBalance"
    ADD CONSTRAINT "ClientInitialBalance_creator_scope_fkey" FOREIGN KEY ("companyId", "createdById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "ClientInitialBalance"
    ADD CONSTRAINT "ClientInitialBalance_remover_scope_fkey" FOREIGN KEY ("companyId", "removedById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "ClientPayment"
    ADD CONSTRAINT "ClientPayment_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ClientPayment"
    ADD CONSTRAINT "ClientPayment_client_scope_fkey" FOREIGN KEY ("companyId", "clientId") REFERENCES "Client"("companyId", id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ClientPayment"
    ADD CONSTRAINT "ClientPayment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ClientPayment"
    ADD CONSTRAINT "ClientPayment_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "ClientPayment"
    ADD CONSTRAINT "ClientPayment_recorder_scope_fkey" FOREIGN KEY ("companyId", "recordedById") REFERENCES "User"("companyId", id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ClientTag"
    ADD CONSTRAINT "ClientTag_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "ClientTag"
    ADD CONSTRAINT "ClientTag_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ClientTag"
    ADD CONSTRAINT "ClientTag_tagId_fkey" FOREIGN KEY ("tagId") REFERENCES "Tag"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Client"
    ADD CONSTRAINT "Client_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Client"
    ADD CONSTRAINT "Client_leadSourceId_fkey" FOREIGN KEY ("leadSourceId") REFERENCES "LeadSource"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "CompanyLogo"
    ADD CONSTRAINT "CompanyLogo_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Company"
    ADD CONSTRAINT "Company_defaultTaxId_fkey" FOREIGN KEY ("defaultTaxId") REFERENCES "Tax"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "Company"
    ADD CONSTRAINT "Company_default_tax_scope_fkey" FOREIGN KEY (id, "defaultTaxId") REFERENCES "Tax"("companyId", id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Company"
    ADD CONSTRAINT "Company_logoId_fkey" FOREIGN KEY ("logoId") REFERENCES "CompanyLogo"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "Company"
    ADD CONSTRAINT "Company_quote_reply_user_fkey" FOREIGN KEY (id, "quoteReplyUserId") REFERENCES "User"("companyId", id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ContactProperty"
    ADD CONSTRAINT "ContactProperty_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "ClientContact"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "ContactProperty"
    ADD CONSTRAINT "ContactProperty_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "CrewMember"
    ADD CONSTRAINT "CrewMember_crewId_fkey" FOREIGN KEY ("crewId") REFERENCES "Crew"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "CrewMember"
    ADD CONSTRAINT "CrewMember_crew_scope_fkey" FOREIGN KEY ("companyId", "crewId") REFERENCES "Crew"("companyId", id) ON DELETE CASCADE;

ALTER TABLE ONLY "CrewMember"
    ADD CONSTRAINT "CrewMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "CrewMember"
    ADD CONSTRAINT "CrewMember_user_scope_fkey" FOREIGN KEY ("companyId", "userId") REFERENCES "User"("companyId", id) ON DELETE CASCADE;

ALTER TABLE ONLY "Crew"
    ADD CONSTRAINT "Crew_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "CustomFieldValue"
    ADD CONSTRAINT "CustomFieldValue_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "CustomFieldValue"
    ADD CONSTRAINT "CustomFieldValue_fieldId_fkey" FOREIGN KEY ("fieldId") REFERENCES "CustomField"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "CustomField"
    ADD CONSTRAINT "CustomField_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "DepositApplication"
    ADD CONSTRAINT "DepositApplication_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "DepositApplication"
    ADD CONSTRAINT "DepositApplication_depositId_fkey" FOREIGN KEY ("depositId") REFERENCES "Deposit"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "DepositApplication"
    ADD CONSTRAINT "DepositApplication_deposit_scope_fkey" FOREIGN KEY ("companyId", "clientId", "depositId") REFERENCES "Deposit"("companyId", "clientId", id) DEFERRABLE;

ALTER TABLE ONLY "DepositApplication"
    ADD CONSTRAINT "DepositApplication_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "DepositApplication"
    ADD CONSTRAINT "DepositApplication_invoice_scope_fkey" FOREIGN KEY ("companyId", "clientId", "invoiceId") REFERENCES "Invoice"("companyId", "clientId", id) DEFERRABLE;

ALTER TABLE ONLY "DepositRefund"
    ADD CONSTRAINT "DepositRefund_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "DepositRefund"
    ADD CONSTRAINT "DepositRefund_depositId_fkey" FOREIGN KEY ("depositId") REFERENCES "Deposit"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "DepositRefund"
    ADD CONSTRAINT "DepositRefund_deposit_scope_fkey" FOREIGN KEY ("depositId", "companyId") REFERENCES "Deposit"(id, "companyId") ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY "Deposit"
    ADD CONSTRAINT "Deposit_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Deposit"
    ADD CONSTRAINT "Deposit_client_scope_fkey" FOREIGN KEY ("companyId", "clientId") REFERENCES "Client"("companyId", id);

ALTER TABLE ONLY "Deposit"
    ADD CONSTRAINT "Deposit_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Deposit"
    ADD CONSTRAINT "Deposit_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Deposit"
    ADD CONSTRAINT "Deposit_quote_scope_fkey" FOREIGN KEY ("companyId", "clientId", "quoteId") REFERENCES "Quote"("companyId", "clientId", id) DEFERRABLE;

ALTER TABLE ONLY "EmailFeedbackEvent"
    ADD CONSTRAINT "EmailFeedbackEvent_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "EmailFeedbackEvent"
    ADD CONSTRAINT "EmailFeedbackEvent_outboxEventId_fkey" FOREIGN KEY ("outboxEventId") REFERENCES "OutboxEvent"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "EmailReplyTo"
    ADD CONSTRAINT "EmailReplyTo_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "EmailReplyTo"
    ADD CONSTRAINT "EmailReplyTo_updater_scope_fkey" FOREIGN KEY ("companyId", "updatedById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "EmailReplyTo"
    ADD CONSTRAINT "EmailReplyTo_user_scope_fkey" FOREIGN KEY ("companyId", "userId") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "EmailSuppression"
    ADD CONSTRAINT "EmailSuppression_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "EmailSuppression"
    ADD CONSTRAINT "EmailSuppression_feedbackEventId_fkey" FOREIGN KEY ("feedbackEventId") REFERENCES "EmailFeedbackEvent"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "EmailSuppression"
    ADD CONSTRAINT "EmailSuppression_liftedById_fkey" FOREIGN KEY ("liftedById") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "EmailTemplate"
    ADD CONSTRAINT "EmailTemplate_company_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "EmailTemplate"
    ADD CONSTRAINT "EmailTemplate_editor_scope_fkey" FOREIGN KEY ("companyId", "updatedById") REFERENCES "User"("companyId", id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ExpenseCode"
    ADD CONSTRAINT "ExpenseCode_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ExpenseMutation"
    ADD CONSTRAINT "ExpenseMutation_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ExpenseReceipt"
    ADD CONSTRAINT "ExpenseReceipt_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ExpenseReceipt"
    ADD CONSTRAINT "ExpenseReceipt_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Expense"
    ADD CONSTRAINT "Expense_accountingCodeId_fkey" FOREIGN KEY ("accountingCodeId") REFERENCES "ExpenseCode"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Expense"
    ADD CONSTRAINT "Expense_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Expense"
    ADD CONSTRAINT "Expense_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Expense"
    ADD CONSTRAINT "Expense_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Expense"
    ADD CONSTRAINT "Expense_originalExpenseId_fkey" FOREIGN KEY ("originalExpenseId") REFERENCES "Expense"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Expense"
    ADD CONSTRAINT "Expense_paidById_fkey" FOREIGN KEY ("paidById") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Expense"
    ADD CONSTRAINT "Expense_payrollBatchId_fkey" FOREIGN KEY ("payrollBatchId") REFERENCES "PayrollBatch"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Expense"
    ADD CONSTRAINT "Expense_reimbursableToId_fkey" FOREIGN KEY ("reimbursableToId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceBatch"
    ADD CONSTRAINT "InvoiceBatch_actor_scope_fkey" FOREIGN KEY ("companyId", "actorId") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceBatch"
    ADD CONSTRAINT "InvoiceBatch_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceCharge"
    ADD CONSTRAINT "InvoiceCharge_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceCharge"
    ADD CONSTRAINT "InvoiceCharge_installmentId_fkey" FOREIGN KEY ("installmentId") REFERENCES "JobInstallment"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceCharge"
    ADD CONSTRAINT "InvoiceCharge_installment_scope_fkey" FOREIGN KEY ("companyId", "jobId", "installmentId") REFERENCES "JobInstallment"("companyId", "jobId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceCharge"
    ADD CONSTRAINT "InvoiceCharge_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceCharge"
    ADD CONSTRAINT "InvoiceCharge_invoiceJobId_fkey" FOREIGN KEY ("invoiceJobId") REFERENCES "InvoiceJob"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceCharge"
    ADD CONSTRAINT "InvoiceCharge_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceCharge"
    ADD CONSTRAINT "InvoiceCharge_membership_scope_fkey" FOREIGN KEY ("companyId", "invoiceId", "jobId", "invoiceJobId") REFERENCES "InvoiceJob"("companyId", "invoiceId", "jobId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceCollectionClosure"
    ADD CONSTRAINT "InvoiceCollectionClosure_closedById_fkey" FOREIGN KEY ("closedById") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceCollectionClosure"
    ADD CONSTRAINT "InvoiceCollectionClosure_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceCollectionClosure"
    ADD CONSTRAINT "InvoiceCollectionClosure_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceCollectionClosure"
    ADD CONSTRAINT "InvoiceCollectionClosure_reopenedById_fkey" FOREIGN KEY ("reopenedById") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceDeliveryItem"
    ADD CONSTRAINT "InvoiceDeliveryItem_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceDeliveryItem"
    ADD CONSTRAINT "InvoiceDeliveryItem_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "InvoiceDelivery"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceDeliveryItem"
    ADD CONSTRAINT "InvoiceDeliveryItem_delivery_scope_fkey" FOREIGN KEY ("companyId", "deliveryId", method) REFERENCES "InvoiceDelivery"("companyId", id, method) ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceDeliveryItem"
    ADD CONSTRAINT "InvoiceDeliveryItem_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceDeliveryItem"
    ADD CONSTRAINT "InvoiceDeliveryItem_invoice_scope_fkey" FOREIGN KEY ("companyId", "clientId", "invoiceId") REFERENCES "Invoice"("companyId", "clientId", id) ON DELETE RESTRICT DEFERRABLE;

ALTER TABLE ONLY "InvoiceDeliveryItem"
    ADD CONSTRAINT "InvoiceDeliveryItem_outboxEventId_fkey" FOREIGN KEY ("outboxEventId") REFERENCES "OutboxEvent"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceDeliveryItem"
    ADD CONSTRAINT "InvoiceDeliveryItem_outbox_scope_fkey" FOREIGN KEY ("companyId", "outboxEventId") REFERENCES "OutboxEvent"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceDelivery"
    ADD CONSTRAINT "InvoiceDelivery_actor_scope_fkey" FOREIGN KEY ("companyId", "actorId") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceDelivery"
    ADD CONSTRAINT "InvoiceDelivery_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceJob"
    ADD CONSTRAINT "InvoiceJob_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceJob"
    ADD CONSTRAINT "InvoiceJob_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceJob"
    ADD CONSTRAINT "InvoiceJob_invoice_scope_fkey" FOREIGN KEY ("companyId", "clientId", "invoiceId") REFERENCES "Invoice"("companyId", "clientId", id) ON DELETE RESTRICT DEFERRABLE;

ALTER TABLE ONLY "InvoiceJob"
    ADD CONSTRAINT "InvoiceJob_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceJob"
    ADD CONSTRAINT "InvoiceJob_job_scope_fkey" FOREIGN KEY ("companyId", "clientId", "jobId") REFERENCES "Job"("companyId", "clientId", id) ON DELETE RESTRICT DEFERRABLE;

ALTER TABLE ONLY "InvoiceJob"
    ADD CONSTRAINT "InvoiceJob_property_scope_fkey" FOREIGN KEY ("companyId", "clientId", "propertyId") REFERENCES "Property"("companyId", "clientId", id) ON DELETE RESTRICT DEFERRABLE;

ALTER TABLE ONLY "InvoiceLineItem"
    ADD CONSTRAINT "InvoiceLineItem_chargeId_fkey" FOREIGN KEY ("chargeId") REFERENCES "InvoiceCharge"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceLineItem"
    ADD CONSTRAINT "InvoiceLineItem_charge_scope_fkey" FOREIGN KEY ("invoiceId", "chargeId") REFERENCES "InvoiceCharge"("invoiceId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceLineItem"
    ADD CONSTRAINT "InvoiceLineItem_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "InvoiceLineItem"
    ADD CONSTRAINT "InvoiceLineItem_sourceVisitId_fkey" FOREIGN KEY ("sourceVisitId") REFERENCES "Visit"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "InvoiceVisitRelease"
    ADD CONSTRAINT "InvoiceVisitRelease_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceVisitRelease"
    ADD CONSTRAINT "InvoiceVisitRelease_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceVisitRelease"
    ADD CONSTRAINT "InvoiceVisitRelease_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "Visit"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceVisitRelease"
    ADD CONSTRAINT "InvoiceVisitRelease_visit_scope_fkey" FOREIGN KEY ("companyId", "jobId", "visitId") REFERENCES "Visit"("companyId", "jobId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceVisit"
    ADD CONSTRAINT "InvoiceVisit_chargeId_fkey" FOREIGN KEY ("chargeId") REFERENCES "InvoiceCharge"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceVisit"
    ADD CONSTRAINT "InvoiceVisit_charge_scope_fkey" FOREIGN KEY ("companyId", "invoiceId", "jobId", "chargeId") REFERENCES "InvoiceCharge"("companyId", "invoiceId", "jobId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceVisit"
    ADD CONSTRAINT "InvoiceVisit_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceVisit"
    ADD CONSTRAINT "InvoiceVisit_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceVisit"
    ADD CONSTRAINT "InvoiceVisit_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "Visit"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoiceVisit"
    ADD CONSTRAINT "InvoiceVisit_visit_scope_fkey" FOREIGN KEY ("companyId", "jobId", "visitId") REFERENCES "Visit"("companyId", "jobId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "Invoice"
    ADD CONSTRAINT "Invoice_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "InvoiceBatch"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Invoice"
    ADD CONSTRAINT "Invoice_batch_scope_fkey" FOREIGN KEY ("companyId", "batchId") REFERENCES "InvoiceBatch"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "Invoice"
    ADD CONSTRAINT "Invoice_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Invoice"
    ADD CONSTRAINT "Invoice_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Invoice"
    ADD CONSTRAINT "Invoice_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "Invoice"
    ADD CONSTRAINT "Invoice_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "Invoice"
    ADD CONSTRAINT "Invoice_salespersonId_fkey" FOREIGN KEY ("salespersonId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "Invoice"
    ADD CONSTRAINT "Invoice_salesperson_scope_fkey" FOREIGN KEY ("companyId", "salespersonId") REFERENCES "User"("companyId", id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoicingMutation"
    ADD CONSTRAINT "InvoicingMutation_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoicingReminderInvoice"
    ADD CONSTRAINT "InvoicingReminderInvoice_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoicingReminderInvoice"
    ADD CONSTRAINT "InvoicingReminderInvoice_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoicingReminderInvoice"
    ADD CONSTRAINT "InvoicingReminderInvoice_membership_fkey" FOREIGN KEY ("companyId", "jobId", "invoiceId") REFERENCES "InvoiceJob"("companyId", "jobId", "invoiceId") ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoicingReminderInvoice"
    ADD CONSTRAINT "InvoicingReminderInvoice_reminderId_fkey" FOREIGN KEY ("reminderId") REFERENCES "InvoicingReminder"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoicingReminderInvoice"
    ADD CONSTRAINT "InvoicingReminderInvoice_reminder_scope_fkey" FOREIGN KEY ("companyId", "jobId", "reminderId") REFERENCES "InvoicingReminder"("companyId", "jobId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoicingReminder"
    ADD CONSTRAINT "InvoicingReminder_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoicingReminder"
    ADD CONSTRAINT "InvoicingReminder_company_assignee_fkey" FOREIGN KEY ("companyId", "assigneeId") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoicingReminder"
    ADD CONSTRAINT "InvoicingReminder_company_creator_fkey" FOREIGN KEY ("companyId", "createdById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoicingReminder"
    ADD CONSTRAINT "InvoicingReminder_company_job_fkey" FOREIGN KEY ("companyId", "jobId") REFERENCES "Job"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoicingReminder"
    ADD CONSTRAINT "InvoicingReminder_company_plan_fkey" FOREIGN KEY ("companyId", "jobId", "planId") REFERENCES "JobInvoicingPlan"("companyId", "jobId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoicingReminder"
    ADD CONSTRAINT "InvoicingReminder_company_resolver_fkey" FOREIGN KEY ("companyId", "resolvedById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoicingReminder"
    ADD CONSTRAINT "InvoicingReminder_company_visit_fkey" FOREIGN KEY ("companyId", "jobId", "visitId") REFERENCES "Visit"("companyId", "jobId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoicingReminder"
    ADD CONSTRAINT "InvoicingReminder_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoicingReminder"
    ADD CONSTRAINT "InvoicingReminder_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoicingReminder"
    ADD CONSTRAINT "InvoicingReminder_membership_fkey" FOREIGN KEY ("companyId", "jobId", "invoiceId") REFERENCES "InvoiceJob"("companyId", "jobId", "invoiceId") ON DELETE RESTRICT NOT VALID;

ALTER TABLE ONLY "InvoicingReminder"
    ADD CONSTRAINT "InvoicingReminder_planId_fkey" FOREIGN KEY ("planId") REFERENCES "JobInvoicingPlan"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoicingReminder"
    ADD CONSTRAINT "InvoicingReminder_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "Visit"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoicingSettings"
    ADD CONSTRAINT "InvoicingSettings_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "InvoicingSettings"
    ADD CONSTRAINT "InvoicingSettings_company_assignee_fkey" FOREIGN KEY ("companyId", "defaultAssigneeId") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "ItemImage"
    ADD CONSTRAINT "ItemImage_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "JobChecklistBinding"
    ADD CONSTRAINT "JobChecklistBinding_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "JobChecklistBinding"
    ADD CONSTRAINT "JobChecklistBinding_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "JobChecklistBinding"
    ADD CONSTRAINT "JobChecklistBinding_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "ChecklistTemplate"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "JobChecklistBinding"
    ADD CONSTRAINT "JobChecklistBinding_templateRevisionId_fkey" FOREIGN KEY ("templateRevisionId") REFERENCES "ChecklistTemplateRevision"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "JobFollowUp"
    ADD CONSTRAINT "JobFollowUp_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "JobFollowUp"
    ADD CONSTRAINT "JobFollowUp_job_scope_fkey" FOREIGN KEY ("companyId", "jobId") REFERENCES "Job"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "JobFollowUp"
    ADD CONSTRAINT "JobFollowUp_outbox_scope_fkey" FOREIGN KEY ("companyId", "outboxId") REFERENCES "OutboxEvent"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "JobFollowUp"
    ADD CONSTRAINT "JobFollowUp_sender_scope_fkey" FOREIGN KEY ("companyId", "sentById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "JobInstallment"
    ADD CONSTRAINT "JobInstallment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "JobInstallment"
    ADD CONSTRAINT "JobInstallment_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "JobInvoicingPlan"
    ADD CONSTRAINT "JobInvoicingPlan_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "JobInvoicingPlan"
    ADD CONSTRAINT "JobInvoicingPlan_company_job_fkey" FOREIGN KEY ("companyId", "jobId") REFERENCES "Job"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "JobInvoicingPlan"
    ADD CONSTRAINT "JobInvoicingPlan_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "JobLineItem"
    ADD CONSTRAINT "JobLineItem_imageId_fkey" FOREIGN KEY ("imageId") REFERENCES "ItemImage"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "JobLineItem"
    ADD CONSTRAINT "JobLineItem_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "JobProfitFlag"
    ADD CONSTRAINT "JobProfitFlag_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "JobProfitFlag"
    ADD CONSTRAINT "JobProfitFlag_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "JobProfitFlag"
    ADD CONSTRAINT "JobProfitFlag_job_scope_fkey" FOREIGN KEY ("companyId", "jobId") REFERENCES "Job"("companyId", id) ON DELETE CASCADE;

ALTER TABLE ONLY "JobSignature"
    ADD CONSTRAINT "JobSignature_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "JobSignature"
    ADD CONSTRAINT "JobSignature_job_scope_fkey" FOREIGN KEY ("companyId", "jobId") REFERENCES "Job"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "JobSignature"
    ADD CONSTRAINT "JobSignature_recorder_scope_fkey" FOREIGN KEY ("companyId", "recordedById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "Job"
    ADD CONSTRAINT "Job_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Job"
    ADD CONSTRAINT "Job_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Job"
    ADD CONSTRAINT "Job_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "Job"
    ADD CONSTRAINT "Job_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "Job"
    ADD CONSTRAINT "Job_quote_scope_fkey" FOREIGN KEY ("companyId", "quoteId") REFERENCES "Quote"("companyId", id) ON UPDATE CASCADE ON DELETE SET NULL ("quoteId");

ALTER TABLE ONLY "Job"
    ADD CONSTRAINT "Job_salespersonId_fkey" FOREIGN KEY ("salespersonId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "Job"
    ADD CONSTRAINT "Job_salesperson_scope_fkey" FOREIGN KEY ("companyId", "salespersonId") REFERENCES "User"("companyId", id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "LeadSource"
    ADD CONSTRAINT "LeadSource_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "LegalAcknowledgment"
    ADD CONSTRAINT "LegalAcknowledgment_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "LegalAcknowledgment"
    ADD CONSTRAINT "LegalAcknowledgment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "LegalAcknowledgment"
    ADD CONSTRAINT "LegalAcknowledgment_portalAccessId_fkey" FOREIGN KEY ("portalAccessId") REFERENCES "PortalAccess"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "LegalAcknowledgment"
    ADD CONSTRAINT "LegalAcknowledgment_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "LegalDocumentVersion"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "LegalDocumentVersion"
    ADD CONSTRAINT "LegalDocumentVersion_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "LegalDocumentVersion"
    ADD CONSTRAINT "LegalDocumentVersion_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "LegalDocumentVersion"
    ADD CONSTRAINT "LegalDocumentVersion_publishedById_fkey" FOREIGN KEY ("publishedById") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "LegalDocumentVersion"
    ADD CONSTRAINT "LegalDocumentVersion_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "MfaChallenge"
    ADD CONSTRAINT "MfaChallenge_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "MfaRecoveryCode"
    ADD CONSTRAINT "MfaRecoveryCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "NoteMention"
    ADD CONSTRAINT "NoteMention_mentioner_scope_fkey" FOREIGN KEY ("companyId", "mentionedById") REFERENCES "User"("companyId", id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "NoteMention"
    ADD CONSTRAINT "NoteMention_note_scope_fkey" FOREIGN KEY ("companyId", "noteId") REFERENCES "Note"("companyId", id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "NoteMention"
    ADD CONSTRAINT "NoteMention_user_scope_fkey" FOREIGN KEY ("companyId", "userId") REFERENCES "User"("companyId", id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "Note"
    ADD CONSTRAINT "Note_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Note"
    ADD CONSTRAINT "Note_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Note"
    ADD CONSTRAINT "Note_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Note"
    ADD CONSTRAINT "Note_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Note"
    ADD CONSTRAINT "Note_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Note"
    ADD CONSTRAINT "Note_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "ServiceRequest"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "OnlinePayment"
    ADD CONSTRAINT "OnlinePayment_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "OnlinePayment"
    ADD CONSTRAINT "OnlinePayment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "OnlinePayment"
    ADD CONSTRAINT "OnlinePayment_depositId_fkey" FOREIGN KEY ("depositId") REFERENCES "Deposit"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "OnlinePayment"
    ADD CONSTRAINT "OnlinePayment_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "OnlinePayment"
    ADD CONSTRAINT "OnlinePayment_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "OnlinePayment"
    ADD CONSTRAINT "OnlinePayment_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "OpportunityTask"
    ADD CONSTRAINT "OpportunityTask_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "OpportunityTask"
    ADD CONSTRAINT "OpportunityTask_completer_scope_fkey" FOREIGN KEY ("companyId", "completedById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "OpportunityTask"
    ADD CONSTRAINT "OpportunityTask_creator_scope_fkey" FOREIGN KEY ("companyId", "createdById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "OpportunityTask"
    ADD CONSTRAINT "OpportunityTask_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "OpportunityTask"
    ADD CONSTRAINT "OpportunityTask_owner_scope_fkey" FOREIGN KEY ("companyId", "ownerId") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "OpportunityTask"
    ADD CONSTRAINT "OpportunityTask_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "OpportunityTask"
    ADD CONSTRAINT "OpportunityTask_quote_scope_fkey" FOREIGN KEY ("companyId", "quoteId") REFERENCES "Quote"("companyId", id) ON DELETE CASCADE;

ALTER TABLE ONLY "OpportunityTask"
    ADD CONSTRAINT "OpportunityTask_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "ServiceRequest"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "OpportunityTask"
    ADD CONSTRAINT "OpportunityTask_request_scope_fkey" FOREIGN KEY ("companyId", "requestId") REFERENCES "ServiceRequest"("companyId", id) ON DELETE CASCADE;

ALTER TABLE ONLY "OutboxEvent"
    ADD CONSTRAINT "OutboxEvent_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "PasswordReset"
    ADD CONSTRAINT "PasswordReset_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "PasswordReset"
    ADD CONSTRAINT "PasswordReset_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "PasswordReset"
    ADD CONSTRAINT "PasswordReset_requester_scope_fkey" FOREIGN KEY ("companyId", "requestedById") REFERENCES "User"("companyId", id) ON DELETE SET NULL ("requestedById");

ALTER TABLE ONLY "PasswordReset"
    ADD CONSTRAINT "PasswordReset_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "PasswordReset"
    ADD CONSTRAINT "PasswordReset_user_scope_fkey" FOREIGN KEY ("companyId", "userId") REFERENCES "User"("companyId", id) ON DELETE CASCADE;

ALTER TABLE ONLY "PaymentProviderEvent"
    ADD CONSTRAINT "PaymentProviderEvent_onlinePaymentId_fkey" FOREIGN KEY ("onlinePaymentId") REFERENCES "OnlinePayment"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "PaymentRefund"
    ADD CONSTRAINT "PaymentRefund_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "PaymentRefund"
    ADD CONSTRAINT "PaymentRefund_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "PaymentRefund"
    ADD CONSTRAINT "PaymentRefund_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "PaymentRefund"
    ADD CONSTRAINT "PaymentRefund_payment_scope_fkey" FOREIGN KEY ("paymentId", "invoiceId", "companyId") REFERENCES "Payment"(id, "invoiceId", "companyId") ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY "PaymentTerm"
    ADD CONSTRAINT "PaymentTerm_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Payment"
    ADD CONSTRAINT "Payment_clientPaymentId_fkey" FOREIGN KEY ("clientPaymentId") REFERENCES "ClientPayment"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "Payment"
    ADD CONSTRAINT "Payment_client_payment_scope_fkey" FOREIGN KEY ("companyId", "clientPaymentId") REFERENCES "ClientPayment"("companyId", id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Payment"
    ADD CONSTRAINT "Payment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Payment"
    ADD CONSTRAINT "Payment_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "PayrollBatch"
    ADD CONSTRAINT "PayrollBatch_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "PayrollBatch"
    ADD CONSTRAINT "PayrollBatch_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "PipelineCustomStage"
    ADD CONSTRAINT "PipelineCustomStage_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "PipelinePlacement"
    ADD CONSTRAINT "PipelinePlacement_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "PipelinePlacement"
    ADD CONSTRAINT "PipelinePlacement_placer_scope_fkey" FOREIGN KEY ("companyId", "placedById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "PipelinePlacement"
    ADD CONSTRAINT "PipelinePlacement_quote_scope_fkey" FOREIGN KEY ("companyId", "quoteId") REFERENCES "Quote"("companyId", id) ON DELETE CASCADE;

ALTER TABLE ONLY "PipelinePlacement"
    ADD CONSTRAINT "PipelinePlacement_request_scope_fkey" FOREIGN KEY ("companyId", "requestId") REFERENCES "ServiceRequest"("companyId", id) ON DELETE CASCADE;

ALTER TABLE ONLY "PipelinePlacement"
    ADD CONSTRAINT "PipelinePlacement_stage_scope_fkey" FOREIGN KEY ("companyId", "stageId") REFERENCES "PipelineCustomStage"("companyId", id) ON DELETE CASCADE;

ALTER TABLE ONLY "PortalAccess"
    ADD CONSTRAINT "PortalAccess_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "PortalAccess"
    ADD CONSTRAINT "PortalAccess_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Product"
    ADD CONSTRAINT "Product_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Product"
    ADD CONSTRAINT "Product_imageId_fkey" FOREIGN KEY ("imageId") REFERENCES "ItemImage"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "Property"
    ADD CONSTRAINT "Property_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Property"
    ADD CONSTRAINT "Property_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Property"
    ADD CONSTRAINT "Property_taxId_fkey" FOREIGN KEY ("taxId") REFERENCES "Tax"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "Property"
    ADD CONSTRAINT "Property_tax_scope_fkey" FOREIGN KEY ("companyId", "taxId") REFERENCES "Tax"("companyId", id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "QuoteInstallment"
    ADD CONSTRAINT "QuoteInstallment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "QuoteInstallment"
    ADD CONSTRAINT "QuoteInstallment_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "QuoteInstallment"
    ADD CONSTRAINT "QuoteInstallment_quote_scope_fkey" FOREIGN KEY ("companyId", "quoteId") REFERENCES "Quote"("companyId", id) ON DELETE CASCADE;

ALTER TABLE ONLY "QuoteLineItem"
    ADD CONSTRAINT "QuoteLineItem_imageId_fkey" FOREIGN KEY ("imageId") REFERENCES "ItemImage"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "QuoteLineItem"
    ADD CONSTRAINT "QuoteLineItem_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "QuoteTemplateLine"
    ADD CONSTRAINT "QuoteTemplateLine_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "QuoteTemplate"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "QuoteTemplate"
    ADD CONSTRAINT "QuoteTemplate_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "QuoteVersion"
    ADD CONSTRAINT "QuoteVersion_accepted_by_scope_fkey" FOREIGN KEY ("companyId", "acceptedById") REFERENCES "User"("companyId", id);

ALTER TABLE ONLY "QuoteVersion"
    ADD CONSTRAINT "QuoteVersion_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "QuoteVersion"
    ADD CONSTRAINT "QuoteVersion_portal_scope_fkey" FOREIGN KEY ("companyId", "portalAccessId") REFERENCES "PortalAccess"("companyId", id);

ALTER TABLE ONLY "QuoteVersion"
    ADD CONSTRAINT "QuoteVersion_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "QuoteVersion"
    ADD CONSTRAINT "QuoteVersion_quote_scope_fkey" FOREIGN KEY ("companyId", "quoteId") REFERENCES "Quote"("companyId", id);

ALTER TABLE ONLY "QuoteVersion"
    ADD CONSTRAINT "QuoteVersion_superseded_by_scope_fkey" FOREIGN KEY ("companyId", "supersededById") REFERENCES "User"("companyId", id);

ALTER TABLE ONLY "Quote"
    ADD CONSTRAINT "Quote_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Quote"
    ADD CONSTRAINT "Quote_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Quote"
    ADD CONSTRAINT "Quote_lost_by_scope_fkey" FOREIGN KEY ("companyId", "lostById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "Quote"
    ADD CONSTRAINT "Quote_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "Quote"
    ADD CONSTRAINT "Quote_salespersonId_fkey" FOREIGN KEY ("salespersonId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "Quote"
    ADD CONSTRAINT "Quote_salesperson_scope_fkey" FOREIGN KEY ("companyId", "salespersonId") REFERENCES "User"("companyId", id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ReminderAttempt"
    ADD CONSTRAINT "ReminderAttempt_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ReminderAttempt"
    ADD CONSTRAINT "ReminderAttempt_occurrenceId_fkey" FOREIGN KEY ("occurrenceId") REFERENCES "ReminderOccurrence"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ReminderAttempt"
    ADD CONSTRAINT "ReminderAttempt_occurrence_owner" FOREIGN KEY ("companyId", "occurrenceId") REFERENCES "ReminderOccurrence"("companyId", id);

ALTER TABLE ONLY "ReminderAttempt"
    ADD CONSTRAINT "ReminderAttempt_outboxId_fkey" FOREIGN KEY ("outboxId") REFERENCES "OutboxEvent"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ReminderAttempt"
    ADD CONSTRAINT "ReminderAttempt_outbox_owner" FOREIGN KEY ("companyId", "outboxId") REFERENCES "OutboxEvent"("companyId", id);

ALTER TABLE ONLY "ReminderEpisode"
    ADD CONSTRAINT "ReminderEpisode_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ReminderEpisode"
    ADD CONSTRAINT "ReminderEpisode_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ReminderEpisode"
    ADD CONSTRAINT "ReminderEpisode_invoice_owner" FOREIGN KEY ("companyId", "invoiceId") REFERENCES "Invoice"("companyId", id);

ALTER TABLE ONLY "ReminderEpisode"
    ADD CONSTRAINT "ReminderEpisode_originalOutboxId_fkey" FOREIGN KEY ("originalOutboxId") REFERENCES "OutboxEvent"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ReminderEpisode"
    ADD CONSTRAINT "ReminderEpisode_outbox_owner" FOREIGN KEY ("companyId", "originalOutboxId") REFERENCES "OutboxEvent"("companyId", id);

ALTER TABLE ONLY "ReminderEpisode"
    ADD CONSTRAINT "ReminderEpisode_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ReminderEpisode"
    ADD CONSTRAINT "ReminderEpisode_quote_owner" FOREIGN KEY ("companyId", "quoteId") REFERENCES "Quote"("companyId", id);

ALTER TABLE ONLY "ReminderMutation"
    ADD CONSTRAINT "ReminderMutation_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ReminderOccurrence"
    ADD CONSTRAINT "ReminderOccurrence_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ReminderOccurrence"
    ADD CONSTRAINT "ReminderOccurrence_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES "ReminderEpisode"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ReminderOccurrence"
    ADD CONSTRAINT "ReminderOccurrence_episode_owner" FOREIGN KEY ("companyId", "episodeId") REFERENCES "ReminderEpisode"("companyId", id);

ALTER TABLE ONLY "ReminderOccurrence"
    ADD CONSTRAINT "ReminderOccurrence_outboxId_fkey" FOREIGN KEY ("outboxId") REFERENCES "OutboxEvent"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ReminderOccurrence"
    ADD CONSTRAINT "ReminderOccurrence_outbox_owner" FOREIGN KEY ("companyId", "outboxId") REFERENCES "OutboxEvent"("companyId", id);

ALTER TABLE ONLY "ReminderSettings"
    ADD CONSTRAINT "ReminderSettings_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "RequestAssessment"
    ADD CONSTRAINT "RequestAssessment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "RequestAssessment"
    ADD CONSTRAINT "RequestAssessment_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "ServiceRequest"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "RequestFormBookable"
    ADD CONSTRAINT "RequestFormBookable_formId_fkey" FOREIGN KEY ("formId") REFERENCES "RequestForm"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "RequestFormBookable"
    ADD CONSTRAINT "RequestFormBookable_form_scope_fkey" FOREIGN KEY ("companyId", "formId") REFERENCES "RequestForm"("companyId", id) ON DELETE CASCADE;

ALTER TABLE ONLY "RequestFormBookable"
    ADD CONSTRAINT "RequestFormBookable_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "RequestFormBookable"
    ADD CONSTRAINT "RequestFormBookable_user_scope_fkey" FOREIGN KEY ("companyId", "userId") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "RequestFormImage"
    ADD CONSTRAINT "RequestFormImage_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "RequestFormImage"
    ADD CONSTRAINT "RequestFormImage_formId_fkey" FOREIGN KEY ("formId") REFERENCES "RequestForm"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "RequestFormImage"
    ADD CONSTRAINT "RequestFormImage_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "ServiceRequest"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "RequestFormService"
    ADD CONSTRAINT "RequestFormService_formId_fkey" FOREIGN KEY ("formId") REFERENCES "RequestForm"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "RequestFormService"
    ADD CONSTRAINT "RequestFormService_form_scope_fkey" FOREIGN KEY ("companyId", "formId") REFERENCES "RequestForm"("companyId", id) ON DELETE CASCADE;

ALTER TABLE ONLY "RequestFormService"
    ADD CONSTRAINT "RequestFormService_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "RequestFormService"
    ADD CONSTRAINT "RequestFormService_product_scope_fkey" FOREIGN KEY ("companyId", "productId") REFERENCES "Product"("companyId", id) ON DELETE SET NULL ("productId");

ALTER TABLE ONLY "RequestForm"
    ADD CONSTRAINT "RequestForm_author_scope_fkey" FOREIGN KEY ("companyId", "createdById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "RequestForm"
    ADD CONSTRAINT "RequestForm_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "RevenueGoal"
    ADD CONSTRAINT "RevenueGoal_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ScheduleEvent"
    ADD CONSTRAINT "ScheduleEvent_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ScheduleEvent"
    ADD CONSTRAINT "ScheduleEvent_creator_scope_fkey" FOREIGN KEY ("companyId", "createdById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "ScheduleTaskAssignment"
    ADD CONSTRAINT "ScheduleTaskAssignment_task_scope_fkey" FOREIGN KEY ("companyId", "taskId") REFERENCES "ScheduleTask"("companyId", id) ON DELETE CASCADE;

ALTER TABLE ONLY "ScheduleTaskAssignment"
    ADD CONSTRAINT "ScheduleTaskAssignment_user_scope_fkey" FOREIGN KEY ("companyId", "userId") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "ScheduleTask"
    ADD CONSTRAINT "ScheduleTask_client_scope_fkey" FOREIGN KEY ("companyId", "clientId") REFERENCES "Client"("companyId", id) ON DELETE CASCADE;

ALTER TABLE ONLY "ScheduleTask"
    ADD CONSTRAINT "ScheduleTask_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ScheduleTask"
    ADD CONSTRAINT "ScheduleTask_completer_scope_fkey" FOREIGN KEY ("companyId", "completedById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "ScheduleTask"
    ADD CONSTRAINT "ScheduleTask_creator_scope_fkey" FOREIGN KEY ("companyId", "createdById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "SentEmail"
    ADD CONSTRAINT "SentEmail_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "SentEmail"
    ADD CONSTRAINT "SentEmail_outbox_owner_fkey" FOREIGN KEY ("companyId", "outboxId") REFERENCES "OutboxEvent"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "ServiceRequest"
    ADD CONSTRAINT "ServiceRequest_approver_scope_fkey" FOREIGN KEY ("companyId", "approvedById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "ServiceRequest"
    ADD CONSTRAINT "ServiceRequest_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ServiceRequest"
    ADD CONSTRAINT "ServiceRequest_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "ServiceRequest"
    ADD CONSTRAINT "ServiceRequest_formId_fkey" FOREIGN KEY ("formId") REFERENCES "RequestForm"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "ServiceRequest"
    ADD CONSTRAINT "ServiceRequest_form_scope_fkey" FOREIGN KEY ("companyId", "formId") REFERENCES "RequestForm"("companyId", id) ON DELETE SET NULL ("formId");

ALTER TABLE ONLY "ServiceRequest"
    ADD CONSTRAINT "ServiceRequest_lost_by_scope_fkey" FOREIGN KEY ("companyId", "lostById") REFERENCES "User"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "ServiceRequest"
    ADD CONSTRAINT "ServiceRequest_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "ServiceRequest"
    ADD CONSTRAINT "ServiceRequest_salespersonId_fkey" FOREIGN KEY ("salespersonId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "ServiceRequest"
    ADD CONSTRAINT "ServiceRequest_salesperson_scope_fkey" FOREIGN KEY ("companyId", "salespersonId") REFERENCES "User"("companyId", id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Session"
    ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "Tag"
    ADD CONSTRAINT "Tag_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "TankMixtureItem"
    ADD CONSTRAINT "TankMixtureItem_chemicalId_fkey" FOREIGN KEY ("chemicalId") REFERENCES "Chemical"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "TankMixtureItem"
    ADD CONSTRAINT "TankMixtureItem_chemical_scope_fkey" FOREIGN KEY ("companyId", "chemicalId") REFERENCES "Chemical"("companyId", id) ON DELETE RESTRICT;

ALTER TABLE ONLY "TankMixtureItem"
    ADD CONSTRAINT "TankMixtureItem_mixtureId_fkey" FOREIGN KEY ("mixtureId") REFERENCES "TankMixture"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "TankMixtureItem"
    ADD CONSTRAINT "TankMixtureItem_mixture_scope_fkey" FOREIGN KEY ("companyId", "mixtureId") REFERENCES "TankMixture"("companyId", id) ON DELETE CASCADE;

ALTER TABLE ONLY "TankMixture"
    ADD CONSTRAINT "TankMixture_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "TaxGroupMember"
    ADD CONSTRAINT "TaxGroupMember_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Tax"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "TaxGroupMember"
    ADD CONSTRAINT "TaxGroupMember_group_scope_fkey" FOREIGN KEY ("companyId", "groupId") REFERENCES "Tax"("companyId", id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "TaxGroupMember"
    ADD CONSTRAINT "TaxGroupMember_rateId_fkey" FOREIGN KEY ("rateId") REFERENCES "Tax"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "TaxGroupMember"
    ADD CONSTRAINT "TaxGroupMember_rate_scope_fkey" FOREIGN KEY ("companyId", "rateId") REFERENCES "Tax"("companyId", id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Tax"
    ADD CONSTRAINT "Tax_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "TimeCategory"
    ADD CONSTRAINT "TimeCategory_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "TimeEntry"
    ADD CONSTRAINT "TimeEntry_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "RequestAssessment"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "TimeEntry"
    ADD CONSTRAINT "TimeEntry_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "TimeCategory"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "TimeEntry"
    ADD CONSTRAINT "TimeEntry_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "TimeEntry"
    ADD CONSTRAINT "TimeEntry_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "TimeEntry"
    ADD CONSTRAINT "TimeEntry_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "TimeEntry"
    ADD CONSTRAINT "TimeEntry_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "Visit"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "TimeMutation"
    ADD CONSTRAINT "TimeMutation_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "TimeSettings"
    ADD CONSTRAINT "TimeSettings_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "TimeWaypoint"
    ADD CONSTRAINT "TimeWaypoint_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "TimeWaypoint"
    ADD CONSTRAINT "TimeWaypoint_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "TimeEntry"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "UserMfa"
    ADD CONSTRAINT "UserMfa_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "UserMfa"
    ADD CONSTRAINT "UserMfa_user_scope_fkey" FOREIGN KEY ("companyId", "userId") REFERENCES "User"("companyId", id) ON DELETE CASCADE;

ALTER TABLE ONLY "User"
    ADD CONSTRAINT "User_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "VisitAssignment"
    ADD CONSTRAINT "VisitAssignment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "VisitAssignment"
    ADD CONSTRAINT "VisitAssignment_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "Visit"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "VisitLineItem"
    ADD CONSTRAINT "VisitLineItem_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "Visit"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "Visit"
    ADD CONSTRAINT "Visit_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Visit"
    ADD CONSTRAINT "Visit_completedById_fkey" FOREIGN KEY ("completedById") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY "Visit"
    ADD CONSTRAINT "Visit_completed_by_scope_fkey" FOREIGN KEY ("companyId", "completedById") REFERENCES "User"("companyId", id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY "Visit"
    ADD CONSTRAINT "Visit_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

-- Functions of the triggers

CREATE FUNCTION "JobFollowUp_guard"() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A job follow-up is kept' USING ERRCODE = '23514';
  END IF;
  IF NEW."companyId" IS DISTINCT FROM OLD."companyId" OR NEW."jobId" IS DISTINCT FROM OLD."jobId" OR NEW."outboxId" IS DISTINCT FROM OLD."outboxId"
    OR NEW."automatic" IS DISTINCT FROM OLD."automatic" OR NEW."sentById" IS DISTINCT FROM OLD."sentById" OR NEW."survey" IS DISTINCT FROM OLD."survey"
    OR NEW."question" IS DISTINCT FROM OLD."question" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'A job follow-up keeps what was sent' USING ERRCODE = '23514';
  END IF;
  IF OLD."respondedAt" IS NOT NULL AND (NEW."score" IS DISTINCT FROM OLD."score" OR NEW."comment" IS DISTINCT FROM OLD."comment"
    OR NEW."respondedAt" IS DISTINCT FROM OLD."respondedAt" OR NEW."tokenHash" IS DISTINCT FROM OLD."tokenHash" OR NEW."tokenExpiresAt" IS DISTINCT FROM OLD."tokenExpiresAt") THEN
    RAISE EXCEPTION 'A job follow-up answer is kept as given' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION "OnlinePayment_guard"() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE target RECORD; payment RECORD; deposit RECORD;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW."companyId", NEW."invoiceId", NEW."quoteId", NEW."clientId", NEW."provider", NEW."sessionId", NEW."amountCents", NEW."currency", NEW."expiresAt", NEW."createdAt")
       IS DISTINCT FROM (OLD."companyId", OLD."invoiceId", OLD."quoteId", OLD."clientId", OLD."provider", OLD."sessionId", OLD."amountCents", OLD."currency", OLD."expiresAt", OLD."createdAt") THEN
      RAISE EXCEPTION 'An online payment keeps its invoice or quote, provider session and amount' USING ERRCODE = '23514', CONSTRAINT = 'OnlinePayment_guard';
    END IF;
    IF OLD."status" <> 'PENDING' AND ROW(NEW."status", NEW."paymentId", NEW."depositId", NEW."method", NEW."providerPaymentId", NEW."failureCode", NEW."reviewReason", NEW."completedAt") IS DISTINCT FROM ROW(OLD."status", OLD."paymentId", OLD."depositId", OLD."method", OLD."providerPaymentId", OLD."failureCode", OLD."reviewReason", OLD."completedAt") THEN
      RAISE EXCEPTION 'A finished online payment does not change' USING ERRCODE = '23514', CONSTRAINT = 'OnlinePayment_guard';
    END IF;
  END IF;
  IF NEW."invoiceId" IS NOT NULL THEN
    SELECT "companyId", "clientId" INTO target FROM "Invoice" WHERE "id" = NEW."invoiceId";
  ELSE
    SELECT "companyId", "clientId" INTO target FROM "Quote" WHERE "id" = NEW."quoteId";
  END IF;
  IF target."companyId" IS DISTINCT FROM NEW."companyId" OR target."clientId" IS DISTINCT FROM NEW."clientId" THEN
    RAISE EXCEPTION 'An online payment belongs to its invoice''s or quote''s company and client' USING ERRCODE = '23514', CONSTRAINT = 'OnlinePayment_guard';
  END IF;
  IF NEW."paymentId" IS NOT NULL THEN
    SELECT "invoiceId", "amountCents", "method", "companyId" INTO payment FROM "Payment" WHERE "id" = NEW."paymentId";
    IF payment."invoiceId" IS DISTINCT FROM NEW."invoiceId" OR payment."amountCents" IS DISTINCT FROM NEW."amountCents" OR payment."companyId" IS DISTINCT FROM NEW."companyId" OR payment."method" IS DISTINCT FROM 'CARD' THEN
      RAISE EXCEPTION 'An online payment''s payment is the same card payment on the same invoice' USING ERRCODE = '23514', CONSTRAINT = 'OnlinePayment_guard';
    END IF;
  END IF;
  IF NEW."depositId" IS NOT NULL THEN
    SELECT "quoteId", "clientId", "amountCents", "method", "companyId" INTO deposit FROM "Deposit" WHERE "id" = NEW."depositId";
    IF deposit."quoteId" IS DISTINCT FROM NEW."quoteId" OR deposit."clientId" IS DISTINCT FROM NEW."clientId" OR deposit."amountCents" IS DISTINCT FROM NEW."amountCents" OR deposit."companyId" IS DISTINCT FROM NEW."companyId" OR deposit."method" IS DISTINCT FROM 'CARD' THEN
      RAISE EXCEPTION 'An online payment''s deposit is the same card deposit for the same quote' USING ERRCODE = '23514', CONSTRAINT = 'OnlinePayment_guard';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION "OnlinePayment_keep"() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'Online payments are kept' USING ERRCODE = '23514', CONSTRAINT = 'OnlinePayment_keep';
END $$;

CREATE FUNCTION "Property_location_reset"() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF (NEW."address", NEW."city", NEW."postalCode") IS DISTINCT FROM (OLD."address", OLD."city", OLD."postalCode") THEN
    NEW."latitude" := NULL; NEW."longitude" := NULL; NEW."locationSource" := NULL; NEW."locatedAt" := NULL; NEW."locationPlaceId" := NULL;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION "SentEmail_keep"() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'A sent email copy is kept as it was sent' USING ERRCODE = '23514';
END;
$$;

CREATE FUNCTION "TimeWaypoint_guard"() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE entry RECORD;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Timer locations are kept as recorded' USING ERRCODE = '23514', CONSTRAINT = 'TimeWaypoint_guard';
  END IF;
  SELECT "companyId", "source", "endedAt" INTO entry FROM "TimeEntry" WHERE "id" = NEW."entryId";
  IF entry."companyId" IS DISTINCT FROM NEW."companyId" OR entry."source" IS DISTINCT FROM 'TIMER' THEN
    RAISE EXCEPTION 'A timer location belongs to a timer of the same company' USING ERRCODE = '23514', CONSTRAINT = 'TimeWaypoint_guard';
  END IF;
  IF NEW."kind" = 'STOP' AND entry."endedAt" IS NULL THEN
    RAISE EXCEPTION 'A stop location belongs to a stopped timer' USING ERRCODE = '23514', CONSTRAINT = 'TimeWaypoint_guard';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_appointment_reminder_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'AppointmentReminder_append_only: reminder history is never deleted' USING ERRCODE = '55000', CONSTRAINT = 'AppointmentReminder_append_only';
  END IF;
  IF (to_jsonb(NEW) - 'state' - 'reason' - 'updatedAt') <> (to_jsonb(OLD) - 'state' - 'reason' - 'updatedAt') THEN
    RAISE EXCEPTION 'AppointmentReminder_append_only: only the state and reason of a reminder change' USING ERRCODE = '55000', CONSTRAINT = 'AppointmentReminder_append_only';
  END IF;
  IF NEW.state <> OLD.state AND NOT (
    (OLD.state = 'QUEUED' AND NEW.state IN ('DELIVERED_LOCAL', 'DELIVERED', 'FAILED', 'CANCELED'))
    OR (OLD.state = 'FAILED' AND NEW.state IN ('QUEUED', 'CANCELED'))) THEN
    RAISE EXCEPTION 'AppointmentReminder_append_only: a % reminder cannot become %', lower(OLD.state), lower(NEW.state) USING ERRCODE = '55000', CONSTRAINT = 'AppointmentReminder_append_only';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_attachment_owner_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed.
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND (NEW."jobId" IS DISTINCT FROM OLD."jobId" OR NEW."clientId" IS DISTINCT FROM OLD."clientId" OR NEW."noteId" IS DISTINCT FROM OLD."noteId" OR NEW."companyId" <> OLD."companyId") THEN
    RAISE EXCEPTION 'Attachment_owner_fixed: attachment % keeps the owner it was uploaded to', NEW.id USING ERRCODE = '55000', CONSTRAINT = 'Attachment_owner_fixed';
  END IF;
  IF (NEW."jobId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Job" WHERE id = NEW."jobId" AND "companyId" = NEW."companyId"))
    OR (NEW."clientId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Client" WHERE id = NEW."clientId" AND "companyId" = NEW."companyId"))
    OR (NEW."noteId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Note" WHERE id = NEW."noteId" AND "companyId" = NEW."companyId")) THEN
    RAISE EXCEPTION 'Attachment_company_check: attachment % must belong to a job, client or note of its own company', NEW.id USING ERRCODE = '23514', CONSTRAINT = 'Attachment_company_check';
  END IF;
  IF TG_OP = 'INSERT' AND NEW."noteId" IS NOT NULL AND EXISTS (SELECT 1 FROM "Note" WHERE id = NEW."noteId" AND "deletedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'Attachment_note_live: attachment % cannot be added to a deleted note', NEW.id USING ERRCODE = '55000', CONSTRAINT = 'Attachment_note_live';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_attachment_removal_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed.
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF OLD."removedAt" IS NOT NULL AND (NEW."removedAt" IS DISTINCT FROM OLD."removedAt" OR NEW."removedById" IS DISTINCT FROM OLD."removedById" OR NEW."removalReason" IS DISTINCT FROM OLD."removalReason") THEN
    RAISE EXCEPTION 'Attachment_removed_fixed: attachment % was removed and stays removed', NEW.id USING ERRCODE = '55000', CONSTRAINT = 'Attachment_removed_fixed';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_attachment_sent_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF OLD."sentToClientAt" IS NOT NULL AND NEW."sentToClientAt" IS DISTINCT FROM OLD."sentToClientAt" THEN
    RAISE EXCEPTION 'Attachment_sent_fixed: attachment % was already sent to a client on %', NEW.id, OLD."sentToClientAt" USING ERRCODE = '55000', CONSTRAINT = 'Attachment_sent_fixed';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_automation_run_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF (NEW.id, NEW."companyId", NEW."ruleId", NEW."entityId", NEW."eventAt", NEW."triggerAt", NEW."outcome", NEW."detail", NEW."ranAt")
     IS DISTINCT FROM (OLD.id, OLD."companyId", OLD."ruleId", OLD."entityId", OLD."eventAt", OLD."triggerAt", OLD."outcome", OLD."detail", OLD."ranAt")
     OR (OLD."outboxEventId" IS NOT NULL AND NEW."outboxEventId" IS DISTINCT FROM OLD."outboxEventId") THEN
    RAISE EXCEPTION 'AutomationRun_append_only_check: automation run % cannot be changed', OLD.id
      USING ERRCODE = '55000', CONSTRAINT = 'AutomationRun_append_only_check';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_check_client_payment(payment_id text) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE header "ClientPayment"%ROWTYPE; allocated BIGINT; allocations INT; foreign_rows INT;
BEGIN
  SELECT * INTO header FROM "ClientPayment" WHERE id = payment_id;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT coalesce(sum(p."amountCents"), 0), count(*), count(*) FILTER (WHERE i."clientId" <> header."clientId" OR p.method <> header.method OR p.reference IS DISTINCT FROM header.reference)
    INTO allocated, allocations, foreign_rows
    FROM "Payment" p JOIN "Invoice" i ON i.id = p."invoiceId" WHERE p."clientPaymentId" = payment_id;
  IF allocations = 0 OR allocated <> header."amountCents" THEN
    RAISE EXCEPTION 'ClientPayment_allocation_check: allocations (%) must sum to the payment (%)', allocated, header."amountCents" USING ERRCODE = '23514', CONSTRAINT = 'ClientPayment_allocation_check';
  END IF;
  IF foreign_rows > 0 THEN
    RAISE EXCEPTION 'ClientPayment_allocation_check: allocations pay the same client''s invoices with the payment''s method and reference' USING ERRCODE = '23514', CONSTRAINT = 'ClientPayment_allocation_check';
  END IF;
END $$;

CREATE FUNCTION fieldwork_check_deposit(target text) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE dep record; applied bigint; refunded bigint; quote_total bigint; quote_deposits bigint;
BEGIN
  SELECT "amountCents", "voidedAt", "quoteId" INTO dep FROM "Deposit" WHERE id = target;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT coalesce(sum("amountCents"), 0) INTO applied FROM "DepositApplication" WHERE "depositId" = target AND "releasedAt" IS NULL;
  SELECT coalesce(sum("amountCents"), 0) INTO refunded FROM "DepositRefund" WHERE "depositId" = target;
  IF applied + refunded > dep."amountCents" OR (dep."voidedAt" IS NOT NULL AND (applied > 0 OR refunded > 0)) THEN
    RAISE EXCEPTION 'Deposit_balance_check: deposit % is over-applied or over-refunded, or voided while applied or refunded', target USING ERRCODE = '23514', CONSTRAINT = 'Deposit_balance_check';
  END IF;
  IF dep."quoteId" IS NOT NULL THEN
    SELECT "totalCents" INTO quote_total FROM "Quote" WHERE id = dep."quoteId";
    SELECT coalesce(sum("amountCents"), 0) INTO quote_deposits FROM "Deposit" WHERE "quoteId" = dep."quoteId" AND "voidedAt" IS NULL;
    IF quote_deposits > quote_total THEN
      RAISE EXCEPTION 'Deposit_balance_check: deposits for quote % exceed its total', dep."quoteId" USING ERRCODE = '23514', CONSTRAINT = 'Deposit_balance_check';
    END IF;
  END IF;
END $$;

CREATE FUNCTION fieldwork_check_invoice_paid(target text) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE doc record; payments bigint; refunds bigint; deposits bigint;
BEGIN
  SELECT "paidCents", "depositCents" INTO doc FROM "Invoice" WHERE id = target;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT coalesce(sum("amountCents"), 0) INTO payments FROM "Payment" WHERE "invoiceId" = target;
  SELECT coalesce(sum("amountCents"), 0) INTO refunds FROM "PaymentRefund" WHERE "invoiceId" = target;
  SELECT coalesce(sum("amountCents"), 0) INTO deposits FROM "DepositApplication" WHERE "invoiceId" = target AND "releasedAt" IS NULL;
  IF doc."depositCents" <> deposits OR doc."paidCents" <> payments - refunds + deposits THEN
    RAISE EXCEPTION 'Invoice_paid_check: invoice % paid amounts do not equal its payments, refunds and applied deposits', target USING ERRCODE = '23514', CONSTRAINT = 'Invoice_paid_check';
  END IF;
  IF EXISTS (SELECT 1 FROM "Payment" p WHERE p."invoiceId" = target AND p."amountCents" < (SELECT coalesce(sum(r."amountCents"), 0) FROM "PaymentRefund" r WHERE r."paymentId" = p.id)) THEN
    RAISE EXCEPTION 'PaymentRefund_total_check: refunds on invoice % exceed a payment', target USING ERRCODE = '23514', CONSTRAINT = 'PaymentRefund_total_check';
  END IF;
END $$;

CREATE FUNCTION fieldwork_check_invoice_sources(target text) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE doc record; agg record; bad bigint;
BEGIN
 SELECT "pricingMode","subtotalCents","discountCents","taxCents","totalCents" INTO doc FROM "Invoice" WHERE id=target;
 IF NOT FOUND OR doc."pricingMode"<>'SOURCE_SUM' THEN RETURN; END IF;
 SELECT count(*) AS members,coalesce(sum("subtotalCents"),0) AS subtotal,coalesce(sum("discountCents"),0) AS discount,coalesce(sum("taxCents"),0) AS tax,coalesce(sum("totalCents"),0) AS total INTO agg FROM "InvoiceJob" WHERE "invoiceId"=target;
 IF agg.members=0 OR agg.subtotal<>doc."subtotalCents" OR agg.discount<>doc."discountCents" OR agg.tax<>doc."taxCents" OR agg.total<>doc."totalCents" THEN
  RAISE EXCEPTION 'Invoice_source_totals_check: source-sum invoice % does not equal its job allocations',target USING ERRCODE='23514',CONSTRAINT='Invoice_source_totals_check';
 END IF;
 SELECT count(*) INTO bad FROM "InvoiceJob" m CROSS JOIN LATERAL (SELECT count(*) AS charges,coalesce(sum(c."subtotalCents"),0) AS subtotal,coalesce(sum(c."discountCents"),0) AS discount,coalesce(sum(c."taxCents"),0) AS tax,coalesce(sum(c."totalCents"),0) AS total FROM "InvoiceCharge" c WHERE c."invoiceJobId"=m.id) s
  WHERE m."invoiceId"=target AND (s.charges=0 OR s.subtotal<>m."subtotalCents" OR s.discount<>m."discountCents" OR s.tax<>m."taxCents" OR s.total<>m."totalCents");
 IF bad>0 THEN
  RAISE EXCEPTION 'InvoiceJob_source_charges_check: an allocation on invoice % does not equal its charges',target USING ERRCODE='23514',CONSTRAINT='InvoiceJob_source_charges_check';
 END IF;
 SELECT count(*) INTO bad FROM "InvoiceLineItem" l WHERE l."invoiceId"=target AND l."chargeId" IS NULL;
 IF bad=0 THEN SELECT count(*) INTO bad FROM "InvoiceCharge" c WHERE c."invoiceId"=target AND c."subtotalCents"<>(SELECT coalesce(sum(l."totalCents"),0) FROM "InvoiceLineItem" l WHERE l."chargeId"=c.id); END IF;
 IF bad>0 THEN
  RAISE EXCEPTION 'InvoiceCharge_source_lines_check: lines on invoice % are unattributed or do not equal their charge',target USING ERRCODE='23514',CONSTRAINT='InvoiceCharge_source_lines_check';
 END IF;
END $$;

CREATE FUNCTION fieldwork_check_progress_invoice(target text) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE doc record; agg record; bad bigint;
BEGIN
  SELECT "pricingMode", "subtotalCents", "discountCents", "taxCents", "totalCents" INTO doc FROM "Invoice" WHERE id = target;
  IF NOT FOUND THEN RETURN; END IF;
  IF doc."pricingMode" <> 'PROGRESS' THEN
    IF EXISTS (SELECT 1 FROM "InvoiceLineItem" WHERE "invoiceId" = target AND "dueCents" IS NOT NULL) THEN
      RAISE EXCEPTION 'InvoiceLineItem_due_mode_check: only progress invoice % lines carry a due share', target USING ERRCODE = '23514', CONSTRAINT = 'InvoiceLineItem_due_mode_check';
    END IF;
    RETURN;
  END IF;
  SELECT count(*) AS members, coalesce(sum("subtotalCents"), 0) AS subtotal, coalesce(sum("discountCents"), 0) AS discount, coalesce(sum("taxCents"), 0) AS tax, coalesce(sum("totalCents"), 0) AS total INTO agg FROM "InvoiceJob" WHERE "invoiceId" = target;
  IF agg.members <> 1 OR agg.subtotal <> doc."subtotalCents" OR agg.discount <> doc."discountCents" OR agg.tax <> doc."taxCents" OR agg.total <> doc."totalCents" THEN
    RAISE EXCEPTION 'Invoice_progress_totals_check: progress invoice % does not equal its single job allocation', target USING ERRCODE = '23514', CONSTRAINT = 'Invoice_progress_totals_check';
  END IF;
  SELECT count(*) AS charges, count(*) FILTER (WHERE kind = 'INSTALLMENT') AS installments, coalesce(sum("subtotalCents"), 0) AS subtotal, coalesce(sum("discountCents"), 0) AS discount, coalesce(sum("taxCents"), 0) AS tax, coalesce(sum("totalCents"), 0) AS total INTO agg FROM "InvoiceCharge" WHERE "invoiceId" = target;
  IF agg.charges <> 1 OR agg.installments <> 1 OR agg.subtotal <> doc."subtotalCents" OR agg.discount <> doc."discountCents" OR agg.tax <> doc."taxCents" OR agg.total <> doc."totalCents" THEN
    RAISE EXCEPTION 'Invoice_progress_charge_check: progress invoice % needs exactly one installment charge equal to it', target USING ERRCODE = '23514', CONSTRAINT = 'Invoice_progress_charge_check';
  END IF;
  SELECT count(*) INTO bad FROM "InvoiceLineItem" l WHERE l."invoiceId" = target AND (l."dueCents" IS NULL OR l."chargeId" IS NULL);
  IF bad > 0 OR (SELECT coalesce(sum("dueCents"), 0) FROM "InvoiceLineItem" WHERE "invoiceId" = target) <> doc."subtotalCents" OR NOT EXISTS (SELECT 1 FROM "InvoiceLineItem" WHERE "invoiceId" = target) THEN
    RAISE EXCEPTION 'Invoice_progress_lines_check: the due shares of progress invoice % must add up to its subtotal', target USING ERRCODE = '23514', CONSTRAINT = 'Invoice_progress_lines_check';
  END IF;
END $$;

CREATE FUNCTION fieldwork_check_quote_schedule() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE target text; q record; s record; first record;
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed.
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'Quote' THEN target := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN target := OLD."quoteId";
  ELSE target := NEW."quoteId";
  END IF;
  SELECT id, "scheduleDeposit", "depositKind", "depositValue" INTO q FROM "Quote" WHERE id = target;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT count(*) AS n, count(DISTINCT kind) AS kinds, coalesce(max(position), 0) AS last, min(kind) AS kind, coalesce(sum(value), 0) AS total
    INTO s FROM "QuoteInstallment" WHERE "quoteId" = target;
  IF s.n = 1 OR s.n > 20 OR s.kinds > 1 OR s.last <> s.n OR (s.kind = 'PERCENT' AND s.total <> 10000) THEN
    RAISE EXCEPTION 'Quote_schedule_check: the payment schedule of quote % needs 2 to 20 installments numbered in order, of one kind, with percentages adding up to 100%%', target
      USING ERRCODE = '23514', CONSTRAINT = 'Quote_schedule_check';
  END IF;
  IF q."scheduleDeposit" THEN
    SELECT kind, value INTO first FROM "QuoteInstallment" WHERE "quoteId" = target AND position = 1;
    IF NOT FOUND OR q."depositKind" <> first.kind OR q."depositValue" <> first.value THEN
      RAISE EXCEPTION 'Quote_schedule_deposit_check: the required deposit of quote % is its first installment', target
        USING ERRCODE = '23514', CONSTRAINT = 'Quote_schedule_deposit_check';
    END IF;
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION fieldwork_check_quote_totals(target text) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE doc record; agg record; taxable_discount bigint; expected_tax bigint;
BEGIN
  SELECT "subtotalCents", "discountCents", "taxBps", "taxCents", "totalCents" INTO doc FROM "Quote" WHERE id = target;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT coalesce(sum("totalCents") FILTER (WHERE selected), 0)::bigint AS included,
         coalesce(sum("totalCents") FILTER (WHERE selected AND "totalCents" > 0 AND NOT taxable), 0)::bigint AS exempt,
         coalesce(sum("totalCents") FILTER (WHERE selected AND "totalCents" > 0 AND taxable), 0)::bigint AS taxed,
         coalesce(-sum("totalCents") FILTER (WHERE selected AND "totalCents" < 0), 0)::bigint AS line_discount
    INTO agg FROM "QuoteLineItem" WHERE "quoteId" = target;
  taxable_discount := greatest(0, doc."discountCents"::bigint + agg.line_discount - agg.exempt);
  expected_tax := ((agg.taxed - taxable_discount) * doc."taxBps" + 5000) / 10000;
  IF agg.included <> doc."subtotalCents" OR expected_tax <> doc."taxCents" THEN
    RAISE EXCEPTION 'Quote_selected_totals_check: quote % amounts do not equal its selected items', target
      USING ERRCODE = '23514', CONSTRAINT = 'Quote_selected_totals_check';
  END IF;
END $$;

CREATE FUNCTION fieldwork_chemical_treatment_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed.
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ChemicalTreatment_retention_check: chemical treatment % cannot be deleted', OLD.id
      USING ERRCODE = '55000', CONSTRAINT = 'ChemicalTreatment_retention_check';
  END IF;
  IF OLD."deletedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'ChemicalTreatment_retention_check: removed chemical treatment % cannot be changed', OLD.id
      USING ERRCODE = '55000', CONSTRAINT = 'ChemicalTreatment_retention_check';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_chemical_treatment_item_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "ChemicalTreatment" WHERE id IN (NEW."treatmentId", OLD."treatmentId") AND "deletedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'ChemicalTreatment_retention_check: chemicals of a removed treatment cannot be changed'
      USING ERRCODE = '55000', CONSTRAINT = 'ChemicalTreatment_retention_check';
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;

CREATE FUNCTION fieldwork_client_merge_move(old_row jsonb, new_row jsonb) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT coalesce(current_setting('fieldwork.client_merge', true), '') <> ''
    AND current_setting('fieldwork.client_merge', true) = (old_row->>'clientId') || '>' || (new_row->>'clientId')
    AND (old_row - 'clientId') = (new_row - 'clientId')
$$;

CREATE FUNCTION fieldwork_client_payment_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed.
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'ClientPayment' THEN
    RAISE EXCEPTION 'ClientPayment_append_only: a recorded client payment is never changed or deleted' USING ERRCODE = '55000', CONSTRAINT = 'ClientPayment_append_only';
  END IF;
  IF TG_OP = 'DELETE' AND OLD."clientPaymentId" IS NOT NULL THEN
    RAISE EXCEPTION 'ClientPayment_append_only: an allocation of a client payment is never deleted' USING ERRCODE = '55000', CONSTRAINT = 'ClientPayment_append_only';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW."clientPaymentId" IS DISTINCT FROM OLD."clientPaymentId" OR (OLD."clientPaymentId" IS NOT NULL AND (to_jsonb(NEW) <> to_jsonb(OLD)))) THEN
    RAISE EXCEPTION 'ClientPayment_append_only: allocations are not moved or edited' USING ERRCODE = '55000', CONSTRAINT = 'ClientPayment_append_only';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;

CREATE FUNCTION fieldwork_client_payment_reconcile() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed.
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'ClientPayment' THEN PERFORM "fieldwork_check_client_payment"(NEW.id);
  ELSIF NEW."clientPaymentId" IS NOT NULL THEN PERFORM "fieldwork_check_client_payment"(NEW."clientPaymentId");
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION fieldwork_collection_closure_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  invoice_status TEXT;
  invoice_company TEXT;
  invoice_balance INTEGER;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'InvoiceCollectionClosure_append_only: a collection closure is kept as history' USING ERRCODE = '55000', CONSTRAINT = 'InvoiceCollectionClosure_append_only';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT i."status"::text, i."companyId", i."totalCents" - i."paidCents" INTO invoice_status, invoice_company, invoice_balance FROM "Invoice" i WHERE i."id" = NEW."invoiceId";
    IF invoice_company IS DISTINCT FROM NEW."companyId" THEN
      RAISE EXCEPTION 'InvoiceCollectionClosure_scope: the invoice belongs to another company' USING ERRCODE = '23514', CONSTRAINT = 'InvoiceCollectionClosure_scope';
    END IF;
    IF invoice_status NOT IN ('ISSUED', 'PARTIALLY_PAID') OR invoice_balance <= 0 THEN
      RAISE EXCEPTION 'InvoiceCollectionClosure_invoice: only an issued or partly paid invoice with a balance has collection follow-up' USING ERRCODE = '23514', CONSTRAINT = 'InvoiceCollectionClosure_invoice';
    END IF;
    IF NEW."reopenedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'InvoiceCollectionClosure_append_only: a new closure starts open' USING ERRCODE = '55000', CONSTRAINT = 'InvoiceCollectionClosure_append_only';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = NEW."closedById" AND u."companyId" = NEW."companyId") THEN
      RAISE EXCEPTION 'InvoiceCollectionClosure_scope: the person who closes it belongs to the company' USING ERRCODE = '23514', CONSTRAINT = 'InvoiceCollectionClosure_scope';
    END IF;
    RETURN NEW;
  END IF;
  -- UPDATE: only reopening, once; everything recorded at closing stays.
  IF OLD."reopenedAt" IS NOT NULL OR NEW."reopenedAt" IS NULL
     OR (to_jsonb(NEW) - 'reopenedAt' - 'reopenedById' - 'reopenReason') <> (to_jsonb(OLD) - 'reopenedAt' - 'reopenedById' - 'reopenReason') THEN
    RAISE EXCEPTION 'InvoiceCollectionClosure_append_only: a closure only changes by being reopened once' USING ERRCODE = '55000', CONSTRAINT = 'InvoiceCollectionClosure_append_only';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = NEW."reopenedById" AND u."companyId" = NEW."companyId") THEN
    RAISE EXCEPTION 'InvoiceCollectionClosure_scope: the person who reopens it belongs to the company' USING ERRCODE = '23514', CONSTRAINT = 'InvoiceCollectionClosure_scope';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION fieldwork_company_current_logo_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW."logoId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "CompanyLogo" WHERE id = NEW."logoId" AND "companyId" = NEW.id AND status = 'READY') THEN
    RAISE EXCEPTION 'Company_logo_check: company % can only use one of its own sealed logos', NEW.id USING ERRCODE = '23514', CONSTRAINT = 'Company_logo_check';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_company_logo_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'PENDING' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'CompanyLogo_append_only: logo history is never deleted' USING ERRCODE = '55000', CONSTRAINT = 'CompanyLogo_append_only';
  END IF;
  IF OLD.status = 'READY' OR NEW."companyId" <> OLD."companyId" OR NEW."objectKey" <> OLD."objectKey" OR NEW."fileName" <> OLD."fileName"
     OR NEW."contentType" <> OLD."contentType" OR NEW."size" <> OLD."size" OR NEW."uploadedById" <> OLD."uploadedById" THEN
    RAISE EXCEPTION 'CompanyLogo_append_only: a logo changes only by completing its upload' USING ERRCODE = '55000', CONSTRAINT = 'CompanyLogo_append_only';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_custom_field_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."archivedAt" IS NULL THEN
      RAISE EXCEPTION 'CustomField_delete_check: archive custom field % before deleting it', OLD.id USING ERRCODE = '23514', CONSTRAINT = 'CustomField_delete_check';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW."target" <> OLD."target" OR NEW."valueType" <> OLD."valueType" OR NEW."transferable" <> OLD."transferable" OR NEW."companyId" <> OLD."companyId") THEN
    RAISE EXCEPTION 'CustomField_fixed_check: a custom field keeps its target, type and transferable choice' USING ERRCODE = '23514', CONSTRAINT = 'CustomField_fixed_check';
  END IF;
  IF NEW."defaultValue" IS NOT NULL AND NOT "fieldwork_custom_value_valid"(NEW."valueType", NEW."options", NEW."defaultValue") THEN
    RAISE EXCEPTION 'CustomField_default_check: the default of custom field % does not match its type', NEW.id USING ERRCODE = '23514', CONSTRAINT = 'CustomField_default_check';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_custom_value_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE field record;
BEGIN
  SELECT "companyId", "target", "valueType", "options", "transferable" INTO field FROM "CustomField" WHERE id = NEW."fieldId";
  IF field."companyId" <> NEW."companyId" THEN
    RAISE EXCEPTION 'CustomFieldValue_scope_check: value and field belong to different companies' USING ERRCODE = '23514', CONSTRAINT = 'CustomFieldValue_scope_check';
  END IF;
  IF NOT (NEW."entityType" = field."target" OR (field."transferable" AND (
      (field."target" = 'PROPERTY' AND NEW."entityType" IN ('QUOTE', 'JOB', 'INVOICE'))
      OR (field."target" = 'QUOTE' AND NEW."entityType" IN ('JOB', 'INVOICE'))
      OR (field."target" = 'JOB' AND NEW."entityType" = 'INVOICE')))) THEN
    RAISE EXCEPTION 'CustomFieldValue_target_check: field % does not apply to %', NEW."fieldId", lower(NEW."entityType") USING ERRCODE = '23514', CONSTRAINT = 'CustomFieldValue_target_check';
  END IF;
  IF NEW."entityType" = 'TEAM' AND NOT EXISTS (SELECT 1 FROM "User" WHERE id = NEW."entityId" AND "companyId" = NEW."companyId") THEN
    RAISE EXCEPTION 'CustomFieldValue_team_check: team field values belong to a team member of the same company' USING ERRCODE = '23514', CONSTRAINT = 'CustomFieldValue_team_check';
  END IF;
  IF NOT "fieldwork_custom_value_valid"(field."valueType", field."options", NEW."value") THEN
    RAISE EXCEPTION 'CustomFieldValue_type_check: the value does not match the type of field %', NEW."fieldId" USING ERRCODE = '23514', CONSTRAINT = 'CustomFieldValue_type_check';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_custom_value_valid(field_type text, field_options jsonb, value jsonb) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT coalesce(CASE field_type
    WHEN 'BOOLEAN' THEN jsonb_typeof(value) = 'boolean'
    WHEN 'NUMBER' THEN jsonb_typeof(value) = 'number'
    WHEN 'TEXT' THEN jsonb_typeof(value) = 'string' AND length(value #>> '{}') BETWEEN 1 AND 2000
    WHEN 'DROPDOWN' THEN jsonb_typeof(value) = 'string' AND field_options @> jsonb_build_array(value)
    -- Nested CASE keeps jsonb_object_keys and the casts away from non-object values.
    WHEN 'AREA' THEN CASE WHEN jsonb_typeof(value) = 'object' AND jsonb_typeof(value -> 'length') = 'number' AND jsonb_typeof(value -> 'width') = 'number'
      THEN (value ->> 'length')::numeric >= 0 AND (value ->> 'width')::numeric >= 0 AND (SELECT count(*) FROM jsonb_object_keys(value)) = 2 ELSE false END
    ELSE false END, false)
$$;

CREATE FUNCTION fieldwork_deposit_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE target_status text;
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed.
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'Deposit' THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'Deposit_append_only: deposits are voided, never deleted' USING ERRCODE = '55000', CONSTRAINT = 'Deposit_append_only';
    END IF;
    IF TG_OP = 'UPDATE' THEN
      IF OLD."voidedAt" IS NOT NULL THEN
        RAISE EXCEPTION 'Deposit_append_only: a voided deposit does not change' USING ERRCODE = '55000', CONSTRAINT = 'Deposit_append_only';
      END IF;
      -- Either a void (only voidedAt and voidReason) or a correction of the details (method, reference, receivedAt), which
      -- raises the version by one.
      IF NEW."voidedAt" IS NOT NULL THEN
        IF (to_jsonb(NEW) - 'voidedAt' - 'voidReason') <> (to_jsonb(OLD) - 'voidedAt' - 'voidReason') THEN
          RAISE EXCEPTION 'Deposit_append_only: a void changes nothing else' USING ERRCODE = '55000', CONSTRAINT = 'Deposit_append_only';
        END IF;
      ELSIF (to_jsonb(NEW) - 'method' - 'reference' - 'receivedAt' - 'version') <> (to_jsonb(OLD) - 'method' - 'reference' - 'receivedAt' - 'version')
        OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'Deposit_append_only: only the method, reference and date received of a deposit are corrected' USING ERRCODE = '55000', CONSTRAINT = 'Deposit_append_only';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW."voidedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'Deposit_append_only: a new deposit cannot be void' USING ERRCODE = '55000', CONSTRAINT = 'Deposit_append_only';
    END IF;
    IF NEW."version" <> 1 THEN
      RAISE EXCEPTION 'Deposit_append_only: a new deposit starts at version 1' USING ERRCODE = '55000', CONSTRAINT = 'Deposit_append_only';
    END IF;
    IF NEW."quoteId" IS NOT NULL THEN
      SELECT status::text INTO target_status FROM "Quote" WHERE id = NEW."quoteId";
      IF target_status IS DISTINCT FROM 'APPROVED' AND target_status IS DISTINCT FROM 'CONVERTED' THEN
        RAISE EXCEPTION 'Deposit_quote_check: quote deposits are recorded for approved or converted quotes' USING ERRCODE = '23514', CONSTRAINT = 'Deposit_quote_check';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  -- DepositApplication (unchanged)
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DepositApplication_append_only: applications are released, never deleted' USING ERRCODE = '55000', CONSTRAINT = 'DepositApplication_append_only';
  END IF;
  SELECT status::text INTO target_status FROM "Invoice" WHERE id = NEW."invoiceId";
  IF TG_OP = 'UPDATE' THEN
    IF OLD."releasedAt" IS NOT NULL OR (to_jsonb(NEW) - 'releasedAt' - 'releaseReason') <> (to_jsonb(OLD) - 'releasedAt' - 'releaseReason') THEN
      RAISE EXCEPTION 'DepositApplication_append_only: an application only changes by being released once' USING ERRCODE = '55000', CONSTRAINT = 'DepositApplication_append_only';
    END IF;
    IF target_status IN ('VOID', 'BAD_DEBT') THEN
      RAISE EXCEPTION 'DepositApplication_invoice_check: deposits on a % invoice cannot be released', lower(target_status) USING ERRCODE = '23514', CONSTRAINT = 'DepositApplication_invoice_check';
    END IF;
    RETURN NEW;
  END IF;
  IF target_status IS NULL OR target_status NOT IN ('DRAFT', 'ISSUED', 'PARTIALLY_PAID') THEN
    RAISE EXCEPTION 'DepositApplication_invoice_check: deposits apply only to open invoices' USING ERRCODE = '23514', CONSTRAINT = 'DepositApplication_invoice_check';
  END IF;
  IF EXISTS (SELECT 1 FROM "Deposit" WHERE id = NEW."depositId" AND "voidedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'DepositApplication_invoice_check: a voided deposit cannot be applied' USING ERRCODE = '23514', CONSTRAINT = 'DepositApplication_invoice_check';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_deposit_reconcile() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed.
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  -- Branches keep each table's NEW/OLD field references apart.
  IF TG_TABLE_NAME = 'Invoice' THEN PERFORM "fieldwork_check_invoice_paid"(NEW.id);
  ELSIF TG_TABLE_NAME = 'Deposit' THEN PERFORM "fieldwork_check_deposit"(NEW.id);
  ELSIF TG_TABLE_NAME = 'DepositApplication' THEN
    PERFORM "fieldwork_check_deposit"(NEW."depositId");
    PERFORM "fieldwork_check_invoice_paid"(NEW."invoiceId");
  ELSIF TG_OP = 'DELETE' THEN PERFORM "fieldwork_check_invoice_paid"(OLD."invoiceId");
  ELSE
    PERFORM "fieldwork_check_invoice_paid"(NEW."invoiceId");
    IF TG_OP = 'UPDATE' AND OLD."invoiceId" <> NEW."invoiceId" THEN PERFORM "fieldwork_check_invoice_paid"(OLD."invoiceId"); END IF;
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION fieldwork_deposit_refund_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'DepositRefund_append_only: deposit refunds are never changed or deleted' USING ERRCODE = '55000', CONSTRAINT = 'DepositRefund_append_only';
  END IF;
  IF EXISTS (SELECT 1 FROM "Deposit" WHERE id = NEW."depositId" AND "voidedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'DepositRefund_deposit_check: a voided deposit is not refunded' USING ERRCODE = '23514', CONSTRAINT = 'DepositRefund_deposit_check';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_deposit_refund_reconcile() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  PERFORM "fieldwork_check_deposit"(NEW."depositId");
  RETURN NULL;
END $$;

CREATE FUNCTION fieldwork_email_feedback_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'EmailFeedbackEvent_fixed: feedback % is kept', OLD.id USING ERRCODE = '55000', CONSTRAINT = 'EmailFeedbackEvent_fixed';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."outboxEventId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "OutboxEvent" e WHERE e.id = NEW."outboxEventId" AND e."companyId" = NEW."companyId") THEN
      RAISE EXCEPTION 'EmailFeedbackEvent_company: feedback % names an email of another company', NEW.id USING ERRCODE = '23514', CONSTRAINT = 'EmailFeedbackEvent_company';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."outboxEventId" IS NULL AND OLD."outboxEventId" IS NOT NULL
    AND (to_jsonb(NEW) - 'outboxEventId') = (to_jsonb(OLD) - 'outboxEventId') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'EmailFeedbackEvent_fixed: feedback % is kept as received', OLD.id USING ERRCODE = '55000', CONSTRAINT = 'EmailFeedbackEvent_fixed';
END $$;

CREATE FUNCTION fieldwork_email_suppression_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'EmailSuppression_fixed: suppression % is kept', OLD.id USING ERRCODE = '55000', CONSTRAINT = 'EmailSuppression_fixed';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."liftedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'EmailSuppression_lift: suppression % starts in force', NEW.id USING ERRCODE = '23514', CONSTRAINT = 'EmailSuppression_lift';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "EmailFeedbackEvent" f WHERE f.id = NEW."feedbackEventId" AND f."companyId" = NEW."companyId"
      AND f.kind = CASE NEW.reason WHEN 'HARD_BOUNCE' THEN 'BOUNCE' ELSE 'COMPLAINT' END AND NEW.address = ANY (f.recipients)) THEN
      RAISE EXCEPTION 'EmailSuppression_source: suppression % needs a matching bounce or complaint of its company', NEW.id USING ERRCODE = '23514', CONSTRAINT = 'EmailSuppression_source';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."liftedAt" IS NULL AND NEW."liftedAt" IS NOT NULL
    AND (to_jsonb(NEW) - 'liftedAt' - 'liftedById' - 'liftReason') = (to_jsonb(OLD) - 'liftedAt' - 'liftedById' - 'liftReason') THEN
    IF NOT EXISTS (SELECT 1 FROM "User" u WHERE u.id = NEW."liftedById" AND u."companyId" = NEW."companyId" AND u.role = 'ADMIN') THEN
      RAISE EXCEPTION 'EmailSuppression_lift: suppression % is lifted by an administrator of its company', NEW.id USING ERRCODE = '23514', CONSTRAINT = 'EmailSuppression_lift';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'EmailSuppression_fixed: suppression % changes only by being lifted, once', OLD.id USING ERRCODE = '55000', CONSTRAINT = 'EmailSuppression_fixed';
END $$;

CREATE FUNCTION fieldwork_initial_balance_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ClientInitialBalance_append_only: initial balances are removed, never deleted' USING ERRCODE = '55000', CONSTRAINT = 'ClientInitialBalance_append_only';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."removedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'ClientInitialBalance_append_only: a new initial balance cannot be removed' USING ERRCODE = '55000', CONSTRAINT = 'ClientInitialBalance_append_only';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."removedAt" IS NOT NULL OR NEW."removedAt" IS NULL
     OR (to_jsonb(NEW) - 'removedAt' - 'removedById') <> (to_jsonb(OLD) - 'removedAt' - 'removedById') THEN
    RAISE EXCEPTION 'ClientInitialBalance_append_only: an initial balance only changes by being removed once' USING ERRCODE = '55000', CONSTRAINT = 'ClientInitialBalance_append_only';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_installment_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE job record;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') AND EXISTS (SELECT 1 FROM "InvoiceCharge" c WHERE c."installmentId" = OLD.id AND c."releasedAt" IS NULL) THEN
    IF TG_OP = 'DELETE' OR (NEW."position", NEW."description", NEW."kind", NEW."value", NEW."jobId") IS DISTINCT FROM (OLD."position", OLD."description", OLD."kind", OLD."value", OLD."jobId") THEN
      RAISE EXCEPTION 'JobInstallment_invoiced_check: installment % has an invoice and cannot change', OLD.id USING ERRCODE = '23514', CONSTRAINT = 'JobInstallment_invoiced_check';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  SELECT "companyId", "recurringRule" INTO job FROM "Job" WHERE id = NEW."jobId";
  IF job."companyId" IS DISTINCT FROM NEW."companyId" OR job."recurringRule" IS NOT NULL THEN
    RAISE EXCEPTION 'JobInstallment_job_check: payment schedules belong to one-off jobs of the same company' USING ERRCODE = '23514', CONSTRAINT = 'JobInstallment_job_check';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_invoice_source_totals() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed.
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
 -- Branches keep each table's NEW/OLD field references apart.
 IF TG_TABLE_NAME='Invoice' THEN PERFORM fieldwork_check_invoice_sources(NEW.id);
 ELSIF TG_OP='DELETE' THEN PERFORM fieldwork_check_invoice_sources(OLD."invoiceId");
 ELSE
  PERFORM fieldwork_check_invoice_sources(NEW."invoiceId");
  IF TG_OP='UPDATE' AND OLD."invoiceId"<>NEW."invoiceId" THEN PERFORM fieldwork_check_invoice_sources(OLD."invoiceId"); END IF;
 END IF;
 RETURN NULL;
END $$;

CREATE FUNCTION fieldwork_invoice_status_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed.
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status::text <> 'DRAFT' THEN
      RAISE EXCEPTION 'Invoice_status_transition_check: a new invoice starts as a draft, not %', lower(NEW.status::text)
        USING ERRCODE = '23514', CONSTRAINT = 'Invoice_status_transition_check';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status = OLD.status THEN RETURN NEW; END IF;
  IF (OLD.status::text, NEW.status::text) NOT IN (
    ('DRAFT', 'ISSUED'), ('DRAFT', 'PARTIALLY_PAID'), ('DRAFT', 'PAID'), ('DRAFT', 'VOID'),
    ('ISSUED', 'PARTIALLY_PAID'), ('ISSUED', 'PAID'), ('ISSUED', 'BAD_DEBT'), ('ISSUED', 'VOID'),
    ('PARTIALLY_PAID', 'PAID'), ('PARTIALLY_PAID', 'ISSUED'), ('PARTIALLY_PAID', 'BAD_DEBT'), ('PARTIALLY_PAID', 'VOID'),
    ('PAID', 'PARTIALLY_PAID'), ('PAID', 'ISSUED'), ('PAID', 'VOID'),
    ('BAD_DEBT', 'ISSUED'), ('BAD_DEBT', 'PARTIALLY_PAID')
  ) THEN
    RAISE EXCEPTION 'Invoice_status_transition_check: invoice % cannot move from % to %', NEW.id, lower(OLD.status::text), lower(NEW.status::text)
      USING ERRCODE = '23514', CONSTRAINT = 'Invoice_status_transition_check';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_invoice_void_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE target_status text; target_company text;
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed.
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'Invoice' THEN
    IF OLD.status::text = 'VOID' AND NEW.status::text <> 'VOID' THEN
      RAISE EXCEPTION 'A voided invoice cannot change status' USING ERRCODE = '23514', CONSTRAINT = 'Invoice_void_final_check';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'InvoiceCharge' THEN
    IF TG_OP = 'UPDATE' AND OLD."releasedAt" IS NOT NULL AND NEW."releasedAt" IS DISTINCT FROM OLD."releasedAt" THEN
      RAISE EXCEPTION 'A released claim stays released' USING ERRCODE = '23514', CONSTRAINT = 'InvoiceCharge_release_check';
    END IF;
    IF NEW."releasedAt" IS NOT NULL AND (TG_OP = 'INSERT' OR OLD."releasedAt" IS NULL) THEN
      SELECT status::text INTO target_status FROM "Invoice" WHERE id = NEW."invoiceId";
      IF target_status IS DISTINCT FROM 'VOID' THEN
        RAISE EXCEPTION 'Only a voided invoice releases its claims' USING ERRCODE = '23514', CONSTRAINT = 'InvoiceCharge_release_check';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  -- InvoiceVisitRelease: append-only history of reservations released by a voided invoice of the same company.
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Released reservation history is append-only' USING ERRCODE = '55000', CONSTRAINT = 'InvoiceVisitRelease_append_only';
  END IF;
  SELECT status::text, "companyId" INTO target_status, target_company FROM "Invoice" WHERE id = NEW."invoiceId";
  IF target_status IS DISTINCT FROM 'VOID' OR target_company IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'Released reservations belong to a voided invoice of the same company' USING ERRCODE = '23514', CONSTRAINT = 'InvoiceVisitRelease_invoice_check';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_item_image_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'PENDING' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'ItemImage_append_only: item images are never deleted' USING ERRCODE = '55000', CONSTRAINT = 'ItemImage_append_only';
  END IF;
  IF OLD.status = 'READY' OR NEW."companyId" <> OLD."companyId" OR NEW."objectKey" <> OLD."objectKey" OR NEW."fileName" <> OLD."fileName"
     OR NEW."contentType" <> OLD."contentType" OR NEW."size" <> OLD."size" OR NEW."uploadedById" <> OLD."uploadedById" THEN
    RAISE EXCEPTION 'ItemImage_append_only: an image changes only by completing its upload' USING ERRCODE = '55000', CONSTRAINT = 'ItemImage_append_only';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_item_image_use_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE owner text; source text;
BEGIN
  IF NEW."imageId" IS NULL THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'Product' THEN
    owner := NEW."companyId";
  ELSIF TG_TABLE_NAME = 'QuoteLineItem' THEN
    SELECT "companyId" INTO owner FROM "Quote" WHERE id = NEW."quoteId";
  ELSE
    SELECT "companyId", "quoteId" INTO owner, source FROM "Job" WHERE id = NEW."jobId";
    IF source IS NULL OR NOT EXISTS (SELECT 1 FROM "QuoteLineItem" WHERE "quoteId" = source AND "imageId" = NEW."imageId") THEN
      RAISE EXCEPTION 'JobLineItem_image_check: job line item % can only show an image from its converted quote', NEW.id
        USING ERRCODE = '23514', CONSTRAINT = 'JobLineItem_image_check';
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "ItemImage" WHERE id = NEW."imageId" AND "companyId" = owner AND status = 'READY') THEN
    RAISE EXCEPTION 'ItemImage_use_check: % % can only use a sealed image of its own company', TG_TABLE_NAME, NEW.id
      USING ERRCODE = '23514', CONSTRAINT = 'ItemImage_use_check';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_job_quote_converted_check() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "Quote" WHERE id = NEW."quoteId" AND "companyId" = NEW."companyId" AND status::text = 'CONVERTED') THEN
    RAISE EXCEPTION 'Job_quote_converted_check: job % links a quote only by converting that approved quote', NEW.id
      USING ERRCODE = '23514', CONSTRAINT = 'Job_quote_converted_check';
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION fieldwork_job_quote_link_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed.
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF NEW."quoteId" IS DISTINCT FROM OLD."quoteId"
     AND NOT (NEW."quoteId" IS NULL AND NOT EXISTS (SELECT 1 FROM "Quote" WHERE id = OLD."quoteId")) THEN
    RAISE EXCEPTION 'Job_quote_link_check: job % keeps the quote it was converted from', NEW.id
      USING ERRCODE = '23514', CONSTRAINT = 'Job_quote_link_check';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_job_schedule_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed.
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF NEW."recurringRule" IS NOT NULL AND EXISTS (SELECT 1 FROM "JobInstallment" WHERE "jobId" = NEW.id) THEN
    RAISE EXCEPTION 'Job_schedule_recurrence_check: job % has a payment schedule and cannot become recurring', NEW.id USING ERRCODE = '23514', CONSTRAINT = 'Job_schedule_recurrence_check';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_job_signature_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'JobSignature_append_only_check: job signature % cannot be changed or removed', OLD.id
    USING ERRCODE = '55000', CONSTRAINT = 'JobSignature_append_only_check';
END $$;

CREATE FUNCTION fieldwork_legal_acknowledgment_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed.
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'LegalAcknowledgment_append_only: an acknowledgment is kept as given' USING ERRCODE = '55000', CONSTRAINT = 'LegalAcknowledgment_append_only';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "LegalDocumentVersion" v WHERE v."id" = NEW."versionId" AND v."companyId" = NEW."companyId"
       AND v."status" = 'PUBLISHED' AND v."kind" = 'CLIENT_HUB_TERMS' AND v."requiresAcknowledgment") THEN
    RAISE EXCEPTION 'LegalAcknowledgment_version: only published Client Hub Terms that ask for it are acknowledged' USING ERRCODE = '23514', CONSTRAINT = 'LegalAcknowledgment_version';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "Client" c WHERE c."id" = NEW."clientId" AND c."companyId" = NEW."companyId")
     OR NOT EXISTS (SELECT 1 FROM "PortalAccess" a WHERE a."id" = NEW."portalAccessId" AND a."companyId" = NEW."companyId" AND a."clientId" = NEW."clientId") THEN
    RAISE EXCEPTION 'LegalAcknowledgment_scope: the client and their client hub link belong to the company' USING ERRCODE = '23514', CONSTRAINT = 'LegalAcknowledgment_scope';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION fieldwork_legal_document_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  latest_version INTEGER;
  latest_effective TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' THEN
      RAISE EXCEPTION 'LegalDocumentVersion_published_immutable: a published version is kept' USING ERRCODE = '55000', CONSTRAINT = 'LegalDocumentVersion_published_immutable';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'DRAFT' OR NEW."revision" <> 1 THEN
      RAISE EXCEPTION 'LegalDocumentVersion_draft_first: a version starts as a draft' USING ERRCODE = '23514', CONSTRAINT = 'LegalDocumentVersion_draft_first';
    END IF;
    SELECT max(v."version") INTO latest_version FROM "LegalDocumentVersion" v WHERE v."companyId" = NEW."companyId" AND v."kind" = NEW."kind";
    IF NEW."version" <> coalesce(latest_version, 0) + 1 THEN
      RAISE EXCEPTION 'LegalDocumentVersion_sequence: versions are numbered in order' USING ERRCODE = '23514', CONSTRAINT = 'LegalDocumentVersion_sequence';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = NEW."createdById" AND u."companyId" = NEW."companyId")
       OR NEW."updatedById" IS DISTINCT FROM NEW."createdById" THEN
      RAISE EXCEPTION 'LegalDocumentVersion_scope: the author belongs to the company' USING ERRCODE = '23514', CONSTRAINT = 'LegalDocumentVersion_scope';
    END IF;
    RETURN NEW;
  END IF;
  -- UPDATE: a published version never changes; a draft keeps its identity and each save moves its revision on by one.
  IF OLD."status" <> 'DRAFT' THEN
    RAISE EXCEPTION 'LegalDocumentVersion_published_immutable: a published version is kept as it was published' USING ERRCODE = '55000', CONSTRAINT = 'LegalDocumentVersion_published_immutable';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."companyId" <> OLD."companyId" OR NEW."kind" <> OLD."kind" OR NEW."version" <> OLD."version"
     OR NEW."startedFrom" <> OLD."startedFrom" OR NEW."createdAt" <> OLD."createdAt" OR NEW."createdById" <> OLD."createdById"
     OR NEW."revision" <> OLD."revision" + 1 THEN
    RAISE EXCEPTION 'LegalDocumentVersion_identity: a draft keeps its document, number and author' USING ERRCODE = '23514', CONSTRAINT = 'LegalDocumentVersion_identity';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = NEW."updatedById" AND u."companyId" = NEW."companyId")
     OR (NEW."publishedById" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = NEW."publishedById" AND u."companyId" = NEW."companyId")) THEN
    RAISE EXCEPTION 'LegalDocumentVersion_scope: the editor belongs to the company' USING ERRCODE = '23514', CONSTRAINT = 'LegalDocumentVersion_scope';
  END IF;
  IF NEW."status" = 'PUBLISHED' THEN
    -- Effective dates follow publication order, so the history reads in one direction.
    SELECT max(v."effectiveDate") INTO latest_effective FROM "LegalDocumentVersion" v
      WHERE v."companyId" = NEW."companyId" AND v."kind" = NEW."kind" AND v."status" = 'PUBLISHED' AND v."id" <> NEW."id";
    IF latest_effective IS NOT NULL AND NEW."effectiveDate" < latest_effective THEN
      RAISE EXCEPTION 'LegalDocumentVersion_effective_order: a new version takes effect on or after the previous one' USING ERRCODE = '23514', CONSTRAINT = 'LegalDocumentVersion_effective_order';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION fieldwork_mfa_recovery_code_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW."userId" <> OLD."userId" OR NEW."codeHash" <> OLD."codeHash" OR NEW."createdAt" <> OLD."createdAt"
     OR (OLD."usedAt" IS NOT NULL AND NEW."usedAt" IS DISTINCT FROM OLD."usedAt") THEN
    RAISE EXCEPTION 'MfaRecoveryCode_single_use: a recovery code is used once and never changes' USING ERRCODE = '55000', CONSTRAINT = 'MfaRecoveryCode_single_use';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_note_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed.
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW."companyId" <> OLD."companyId" OR NEW."authorId" <> OLD."authorId" OR NEW."createdAt" <> OLD."createdAt"
      OR NEW."jobId" IS DISTINCT FROM OLD."jobId" OR NEW."clientId" IS DISTINCT FROM OLD."clientId" OR NEW."requestId" IS DISTINCT FROM OLD."requestId"
      OR NEW."quoteId" IS DISTINCT FROM OLD."quoteId" OR NEW."invoiceId" IS DISTINCT FROM OLD."invoiceId" THEN
      RAISE EXCEPTION 'Note_owner_fixed: note % keeps its record, company and author', NEW.id USING ERRCODE = '55000', CONSTRAINT = 'Note_owner_fixed';
    END IF;
    IF OLD."deletedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'Note_deleted_fixed: deleted note % no longer changes', NEW.id USING ERRCODE = '55000', CONSTRAINT = 'Note_deleted_fixed';
    END IF;
  END IF;
  IF (NEW."jobId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Job" WHERE id = NEW."jobId" AND "companyId" = NEW."companyId"))
    OR (NEW."clientId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Client" WHERE id = NEW."clientId" AND "companyId" = NEW."companyId"))
    OR (NEW."requestId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "ServiceRequest" WHERE id = NEW."requestId" AND "companyId" = NEW."companyId"))
    OR (NEW."quoteId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Quote" WHERE id = NEW."quoteId" AND "companyId" = NEW."companyId"))
    OR (NEW."invoiceId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Invoice" WHERE id = NEW."invoiceId" AND "companyId" = NEW."companyId")) THEN
    RAISE EXCEPTION 'Note_company_check: note % must belong to a record of its own company', NEW.id USING ERRCODE = '23514', CONSTRAINT = 'Note_company_check';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_password_reset_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.id <> OLD.id OR NEW."companyId" <> OLD."companyId" OR NEW."userId" <> OLD."userId"
     OR NEW."requestedAt" <> OLD."requestedAt" OR NEW."expiresAt" <> OLD."expiresAt"
     OR (NEW."requestedById" IS DISTINCT FROM OLD."requestedById" AND NEW."requestedById" IS NOT NULL) THEN
    RAISE EXCEPTION 'PasswordReset_append_only: a reset request keeps its person, sender and times' USING ERRCODE = '55000', CONSTRAINT = 'PasswordReset_append_only';
  END IF;
  IF (OLD."usedAt" IS NOT NULL OR OLD."revokedAt" IS NOT NULL) AND (
     NEW."tokenHash" IS DISTINCT FROM OLD."tokenHash" OR NEW."tokenIssuedAt" IS DISTINCT FROM OLD."tokenIssuedAt"
     OR NEW."usedAt" IS DISTINCT FROM OLD."usedAt" OR NEW."revokedAt" IS DISTINCT FROM OLD."revokedAt") THEN
    RAISE EXCEPTION 'PasswordReset_append_only: a used or revoked reset request is final' USING ERRCODE = '55000', CONSTRAINT = 'PasswordReset_append_only';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_payment_refund_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'PaymentRefund_append_only: refunds are never changed or deleted' USING ERRCODE = '55000', CONSTRAINT = 'PaymentRefund_append_only';
END $$;

CREATE FUNCTION fieldwork_pipeline_stage_limit() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF (SELECT count(*) FROM "PipelineCustomStage" WHERE "companyId" = NEW."companyId") > 25 THEN
    RAISE EXCEPTION 'PipelineCustomStage_limit: a pipeline has at most 25 custom stages' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;

CREATE FUNCTION fieldwork_progress_invoice_check() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed.
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'Invoice' THEN PERFORM fieldwork_check_progress_invoice(NEW.id);
  ELSIF TG_OP = 'DELETE' THEN PERFORM fieldwork_check_progress_invoice(OLD."invoiceId");
  ELSE
    PERFORM fieldwork_check_progress_invoice(NEW."invoiceId");
    IF TG_OP = 'UPDATE' AND OLD."invoiceId" <> NEW."invoiceId" THEN PERFORM fieldwork_check_progress_invoice(OLD."invoiceId"); END IF;
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION fieldwork_property_delete_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "ServiceRequest" WHERE "propertyId" = OLD.id)
    OR EXISTS (SELECT 1 FROM "Quote" WHERE "propertyId" = OLD.id)
    OR EXISTS (SELECT 1 FROM "Job" WHERE "propertyId" = OLD.id)
    OR EXISTS (SELECT 1 FROM "Invoice" WHERE "propertyId" = OLD.id)
    OR EXISTS (SELECT 1 FROM "InvoiceJob" WHERE "propertyId" = OLD.id) THEN
    RAISE EXCEPTION 'Property_delete_check: property % is used by a request, quote, job or invoice', OLD.id USING ERRCODE = '23503', CONSTRAINT = 'Property_delete_check';
  END IF;
  RETURN OLD;
END $$;

CREATE FUNCTION fieldwork_quote_acceptance_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE standing boolean;
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed.
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF OLD.status::text <> 'APPROVED' THEN RETURN NEW; END IF;
  standing := EXISTS (SELECT 1 FROM "QuoteVersion" WHERE "quoteId" = OLD.id AND "supersededAt" IS NULL);
  IF NOT standing THEN RETURN NEW; END IF;
  IF NEW.status::text = 'AWAITING_RESPONSE' THEN
    RAISE EXCEPTION 'Quote_acceptance_locked_check: supersede the acceptance of quote % before asking for approval again', OLD.id USING ERRCODE = '55000', CONSTRAINT = 'Quote_acceptance_locked_check';
  END IF;
  IF NEW.status::text = 'APPROVED' AND (NEW."subtotalCents", NEW."discountCents", NEW."discountBps", NEW."taxBps", NEW."taxName", NEW."taxComponents", NEW."taxCents", NEW."totalCents", NEW."depositKind", NEW."depositValue", NEW."scheduleDeposit", NEW.description, NEW."clientId", NEW."clientMessage", NEW.disclaimer)
     IS DISTINCT FROM (OLD."subtotalCents", OLD."discountCents", OLD."discountBps", OLD."taxBps", OLD."taxName", OLD."taxComponents", OLD."taxCents", OLD."totalCents", OLD."depositKind", OLD."depositValue", OLD."scheduleDeposit", OLD.description, OLD."clientId", OLD."clientMessage", OLD.disclaimer) THEN
    RAISE EXCEPTION 'Quote_acceptance_locked_check: accepted terms of quote % cannot change while the acceptance stands', OLD.id USING ERRCODE = '55000', CONSTRAINT = 'Quote_acceptance_locked_check';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_quote_installment_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE target_status text; target text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."quoteId" <> OLD."quoteId" THEN
    RAISE EXCEPTION 'QuoteInstallment_locked_check: installments cannot move between quotes' USING ERRCODE = '55000', CONSTRAINT = 'QuoteInstallment_locked_check';
  END IF;
  target := CASE WHEN TG_OP = 'DELETE' THEN OLD."quoteId" ELSE NEW."quoteId" END;
  SELECT status::text INTO target_status FROM "Quote" WHERE id = target;
  IF NOT FOUND OR target_status IN ('DRAFT', 'CHANGES_REQUESTED')
     OR (target_status = 'APPROVED' AND NOT EXISTS (SELECT 1 FROM "QuoteVersion" WHERE "quoteId" = target AND "supersededAt" IS NULL)) THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'QuoteInstallment_locked_check: the payment schedule of quote % cannot change while it is %', target, lower(target_status)
    USING ERRCODE = '55000', CONSTRAINT = 'QuoteInstallment_locked_check';
END $$;

CREATE FUNCTION fieldwork_quote_line_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE target_status text; target text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."quoteId" <> OLD."quoteId" THEN
    RAISE EXCEPTION 'Quote items cannot move between quotes' USING ERRCODE = '55000', CONSTRAINT = 'QuoteLineItem_locked_check';
  END IF;
  target := CASE WHEN TG_OP = 'DELETE' THEN OLD."quoteId" ELSE NEW."quoteId" END;
  SELECT status::text INTO target_status FROM "Quote" WHERE id = target;
  IF NOT FOUND OR target_status IN ('DRAFT', 'CHANGES_REQUESTED')
     OR (target_status = 'APPROVED' AND NOT EXISTS (SELECT 1 FROM "QuoteVersion" WHERE "quoteId" = target AND "supersededAt" IS NULL)) THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND target_status = 'AWAITING_RESPONSE' AND OLD."optional"
     AND (to_jsonb(NEW) - 'selected') = (to_jsonb(OLD) - 'selected') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Items of quote % cannot change while it is %', target, lower(target_status)
    USING ERRCODE = '55000', CONSTRAINT = 'QuoteLineItem_locked_check';
END $$;

CREATE FUNCTION fieldwork_quote_status_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed.
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status::text <> 'DRAFT' THEN
      RAISE EXCEPTION 'Quote_status_transition_check: a new quote starts as a draft, not %', lower(NEW.status::text)
        USING ERRCODE = '23514', CONSTRAINT = 'Quote_status_transition_check';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status = OLD.status THEN RETURN NEW; END IF;
  IF (OLD.status::text, NEW.status::text) NOT IN (
    ('DRAFT', 'AWAITING_RESPONSE'), ('DRAFT', 'ARCHIVED'),
    ('AWAITING_RESPONSE', 'APPROVED'), ('AWAITING_RESPONSE', 'CHANGES_REQUESTED'), ('AWAITING_RESPONSE', 'ARCHIVED'),
    ('CHANGES_REQUESTED', 'AWAITING_RESPONSE'), ('CHANGES_REQUESTED', 'ARCHIVED'),
    ('APPROVED', 'CONVERTED'), ('APPROVED', 'ARCHIVED'), ('APPROVED', 'AWAITING_RESPONSE')
  ) THEN
    RAISE EXCEPTION 'Quote_status_transition_check: quote % cannot move from % to %', NEW.id, lower(OLD.status::text), lower(NEW.status::text)
      USING ERRCODE = '23514', CONSTRAINT = 'Quote_status_transition_check';
  END IF;
  IF NEW.status::text = 'CONVERTED' AND NOT EXISTS (SELECT 1 FROM "Job" WHERE "quoteId" = NEW.id AND "companyId" = NEW."companyId") THEN
    RAISE EXCEPTION 'Quote_conversion_link_check: quote % becomes converted only together with its job', NEW.id
      USING ERRCODE = '23514', CONSTRAINT = 'Quote_conversion_link_check';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_quote_template_limit() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF (SELECT count(*) FROM "QuoteTemplate" WHERE "companyId" = NEW."companyId") > 30 THEN
    RAISE EXCEPTION 'QuoteTemplate_limit_check: company % has more than 30 quote templates', NEW."companyId" USING ERRCODE = '23514', CONSTRAINT = 'QuoteTemplate_limit_check';
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION fieldwork_quote_totals() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed.
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  -- Branches keep each table's NEW/OLD field references apart.
  IF TG_TABLE_NAME = 'Quote' THEN PERFORM "fieldwork_check_quote_totals"(NEW.id);
  ELSIF TG_OP = 'DELETE' THEN PERFORM "fieldwork_check_quote_totals"(OLD."quoteId");
  ELSE PERFORM "fieldwork_check_quote_totals"(NEW."quoteId");
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION fieldwork_quote_version_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE target_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'QuoteVersion_append_only: accepted versions are never deleted' USING ERRCODE = '55000', CONSTRAINT = 'QuoteVersion_append_only';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD."supersededAt" IS NOT NULL OR (to_jsonb(NEW) - 'supersededAt' - 'supersededById') <> (to_jsonb(OLD) - 'supersededAt' - 'supersededById') THEN
      RAISE EXCEPTION 'QuoteVersion_append_only: an accepted version only changes by being superseded once' USING ERRCODE = '55000', CONSTRAINT = 'QuoteVersion_append_only';
    END IF;
    RETURN NEW;
  END IF;
  SELECT status::text INTO target_status FROM "Quote" WHERE id = NEW."quoteId";
  IF target_status IS DISTINCT FROM 'APPROVED' AND target_status IS DISTINCT FROM 'CONVERTED' THEN
    RAISE EXCEPTION 'QuoteVersion_quote_check: an accepted version needs an approved quote' USING ERRCODE = '23514', CONSTRAINT = 'QuoteVersion_quote_check';
  END IF;
  IF NEW."supersededAt" IS NOT NULL THEN
    RAISE EXCEPTION 'QuoteVersion_append_only: a new version starts active' USING ERRCODE = '55000', CONSTRAINT = 'QuoteVersion_append_only';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_refund_reconcile() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  PERFORM "fieldwork_check_invoice_paid"(NEW."invoiceId");
  RETURN NULL;
END $$;

CREATE FUNCTION fieldwork_request_form_image_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  request_company TEXT;
  request_form TEXT;
  claimed INTEGER;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'PENDING' OR NEW."requestId" IS NOT NULL OR NEW."formId" IS NULL THEN
      RAISE EXCEPTION 'A request form image starts as an unclaimed upload for a form' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "RequestForm" f WHERE f."id" = NEW."formId" AND f."companyId" = NEW."companyId") THEN
      RAISE EXCEPTION 'A request form image belongs to a form of its company' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD."requestId" IS NOT NULL THEN
      RAISE EXCEPTION 'A claimed request form image is kept with its request' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  -- UPDATE: what was uploaded never changes.
  IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."companyId" IS DISTINCT FROM OLD."companyId"
    OR NEW."questionId" IS DISTINCT FROM OLD."questionId" OR NEW."fileName" IS DISTINCT FROM OLD."fileName"
    OR NEW."contentType" IS DISTINCT FROM OLD."contentType" OR NEW."size" IS DISTINCT FROM OLD."size"
    OR NEW."objectKey" IS DISTINCT FROM OLD."objectKey" OR NEW."tokenHash" IS DISTINCT FROM OLD."tokenHash"
    OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'A request form image upload is immutable' USING ERRCODE = '23514';
  END IF;
  -- The form may only be cleared (the form was deleted).
  IF NEW."formId" IS DISTINCT FROM OLD."formId" AND NEW."formId" IS NOT NULL THEN
    RAISE EXCEPTION 'A request form image keeps its form' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'READY' THEN
    IF NEW."status" <> 'READY' OR NEW."sealedKey" IS DISTINCT FROM OLD."sealedKey" OR NEW."sha256" IS DISTINCT FROM OLD."sha256"
      OR NEW."width" IS DISTINCT FROM OLD."width" OR NEW."height" IS DISTINCT FROM OLD."height"
      OR NEW."completedAt" IS DISTINCT FROM OLD."completedAt" THEN
      RAISE EXCEPTION 'A sealed request form image is immutable' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF OLD."requestId" IS NOT NULL THEN
    IF NEW."requestId" IS DISTINCT FROM OLD."requestId" OR NEW."claimedAt" IS DISTINCT FROM OLD."claimedAt" THEN
      RAISE EXCEPTION 'A request form image is claimed once' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."requestId" IS NOT NULL THEN
    -- A claim: an image sealed before this update, by a request submitted through the image's own form, at most ten per question.
    IF OLD."status" <> 'READY' OR OLD."formId" IS NULL OR NEW."formId" IS DISTINCT FROM OLD."formId" THEN
      RAISE EXCEPTION 'Only a sealed image of a form can be claimed' USING ERRCODE = '23514';
    END IF;
    SELECT r."companyId", r."formId" INTO request_company, request_form FROM "ServiceRequest" r WHERE r."id" = NEW."requestId";
    IF request_company IS DISTINCT FROM NEW."companyId" OR request_form IS DISTINCT FROM OLD."formId" THEN
      RAISE EXCEPTION 'A request form image is claimed by a request from its form' USING ERRCODE = '23514';
    END IF;
    SELECT count(*) INTO claimed FROM "RequestFormImage" i WHERE i."requestId" = NEW."requestId" AND i."questionId" = NEW."questionId" AND i."id" <> NEW."id";
    IF claimed >= 10 THEN
      RAISE EXCEPTION 'At most ten images per question' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION fieldwork_request_status_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed.
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status::text <> 'NEW' THEN
      RAISE EXCEPTION 'ServiceRequest_status_transition_check: a new request starts as new, not %', lower(NEW.status::text)
        USING ERRCODE = '23514', CONSTRAINT = 'ServiceRequest_status_transition_check';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."clientId" IS DISTINCT FROM OLD."clientId" THEN
    RAISE EXCEPTION 'ServiceRequest_client_check: request % keeps its client; create a new request for another client', NEW.id
      USING ERRCODE = '23514', CONSTRAINT = 'ServiceRequest_client_check';
  END IF;
  IF NEW.status = OLD.status THEN RETURN NEW; END IF;
  IF (OLD.status::text, NEW.status::text) NOT IN (
    ('NEW', 'ASSESSMENT'), ('NEW', 'CONVERTED'), ('NEW', 'ARCHIVED'),
    ('ASSESSMENT', 'NEW'), ('ASSESSMENT', 'ASSESSMENT_COMPLETED'), ('ASSESSMENT', 'CONVERTED'), ('ASSESSMENT', 'ARCHIVED'),
    ('ASSESSMENT_COMPLETED', 'CONVERTED'), ('ASSESSMENT_COMPLETED', 'ARCHIVED')
  ) THEN
    RAISE EXCEPTION 'ServiceRequest_status_transition_check: request % cannot move from % to %', NEW.id, lower(OLD.status::text), lower(NEW.status::text)
      USING ERRCODE = '23514', CONSTRAINT = 'ServiceRequest_status_transition_check';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_tax_archive_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.archived AND NOT OLD.archived AND (
    EXISTS (SELECT 1 FROM "Company" WHERE "defaultTaxId" = NEW.id)
    OR EXISTS (SELECT 1 FROM "Property" WHERE "taxId" = NEW.id)
    OR EXISTS (SELECT 1 FROM "TaxGroupMember" m JOIN "Tax" g ON g.id = m."groupId" WHERE m."rateId" = NEW.id AND NOT g.archived)) THEN
    RAISE EXCEPTION 'Tax_in_use_check: tax % is the default, a property tax or part of an active group', NEW.id USING ERRCODE = '23514', CONSTRAINT = 'Tax_in_use_check';
  END IF;
  IF NEW.kind IS DISTINCT FROM OLD.kind THEN
    RAISE EXCEPTION 'Tax_kind_change_check: a tax keeps its kind' USING ERRCODE = '23514', CONSTRAINT = 'Tax_kind_change_check';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_tax_member_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "Tax" WHERE id = NEW."groupId" AND kind::text = 'GROUP') THEN
    RAISE EXCEPTION 'Tax_group_member_check: % is not a tax group', NEW."groupId" USING ERRCODE = '23514', CONSTRAINT = 'Tax_group_member_check';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "Tax" WHERE id = NEW."rateId" AND kind::text = 'RATE' AND NOT archived) THEN
    RAISE EXCEPTION 'Tax_group_member_check: % is not an active tax rate', NEW."rateId" USING ERRCODE = '23514', CONSTRAINT = 'Tax_group_member_check';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_tax_use_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE chosen text; previous text;
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed.
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  chosen := to_jsonb(NEW) ->> TG_ARGV[0];
  previous := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ->> TG_ARGV[0] END;
  IF chosen IS NOT NULL AND chosen IS DISTINCT FROM previous
     AND EXISTS (SELECT 1 FROM "Tax" WHERE id = chosen AND archived) THEN
    RAISE EXCEPTION 'Tax_archived_use_check: archived tax % cannot be chosen', chosen USING ERRCODE = '23514', CONSTRAINT = 'Tax_archived_use_check';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fieldwork_visit_queue_leave() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW."startAt" IS NOT NULL OR NEW."status" <> 'SCHEDULED' THEN
    NEW."queuePosition" := NULL;
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION invoice_delivery_append_only() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed.
  IF TG_OP = 'UPDATE' AND "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'Invoice delivery records are append-only' USING ERRCODE = '55000', CONSTRAINT = TG_TABLE_NAME || '_append_only';
END $$;


SET default_tablespace = '';

SET default_table_access_method = heap;

-- Triggers

CREATE TRIGGER "AppointmentReminder_append_only_guard" BEFORE DELETE OR UPDATE ON "AppointmentReminder" FOR EACH ROW EXECUTE FUNCTION fieldwork_appointment_reminder_guard();

CREATE TRIGGER "Attachment_owner_guard" BEFORE INSERT OR UPDATE ON "Attachment" FOR EACH ROW EXECUTE FUNCTION fieldwork_attachment_owner_guard();

CREATE TRIGGER "Attachment_removal_guard" BEFORE UPDATE ON "Attachment" FOR EACH ROW EXECUTE FUNCTION fieldwork_attachment_removal_guard();

CREATE TRIGGER "Attachment_sent_guard" BEFORE UPDATE ON "Attachment" FOR EACH ROW EXECUTE FUNCTION fieldwork_attachment_sent_guard();

CREATE TRIGGER "AutomationRun_append_only_guard" BEFORE UPDATE ON "AutomationRun" FOR EACH ROW EXECUTE FUNCTION fieldwork_automation_run_guard();

CREATE TRIGGER "ChemicalTreatmentItem_retention_guard" BEFORE INSERT OR DELETE OR UPDATE ON "ChemicalTreatmentItem" FOR EACH ROW EXECUTE FUNCTION fieldwork_chemical_treatment_item_guard();

CREATE TRIGGER "ChemicalTreatment_retention_guard" BEFORE DELETE OR UPDATE ON "ChemicalTreatment" FOR EACH ROW EXECUTE FUNCTION fieldwork_chemical_treatment_guard();

CREATE TRIGGER "ClientInitialBalance_append_only_guard" BEFORE INSERT OR DELETE OR UPDATE ON "ClientInitialBalance" FOR EACH ROW EXECUTE FUNCTION fieldwork_initial_balance_guard();

CREATE CONSTRAINT TRIGGER "ClientPayment_allocation_guard" AFTER INSERT ON "ClientPayment" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_client_payment_reconcile();

CREATE TRIGGER "ClientPayment_append_only_guard" BEFORE DELETE OR UPDATE ON "ClientPayment" FOR EACH ROW EXECUTE FUNCTION fieldwork_client_payment_guard();

CREATE TRIGGER "CompanyLogo_append_only_guard" BEFORE DELETE OR UPDATE ON "CompanyLogo" FOR EACH ROW EXECUTE FUNCTION fieldwork_company_logo_guard();

CREATE TRIGGER "Company_logo_guard" BEFORE INSERT OR UPDATE OF "logoId" ON "Company" FOR EACH ROW EXECUTE FUNCTION fieldwork_company_current_logo_guard();

CREATE TRIGGER "Company_tax_use_guard" BEFORE INSERT OR UPDATE OF "defaultTaxId" ON "Company" FOR EACH ROW EXECUTE FUNCTION fieldwork_tax_use_guard('defaultTaxId');

CREATE TRIGGER "CustomFieldValue_guard" BEFORE INSERT OR UPDATE ON "CustomFieldValue" FOR EACH ROW EXECUTE FUNCTION fieldwork_custom_value_guard();

CREATE TRIGGER "CustomField_guard" BEFORE INSERT OR DELETE OR UPDATE ON "CustomField" FOR EACH ROW EXECUTE FUNCTION fieldwork_custom_field_guard();

CREATE TRIGGER "DepositApplication_append_only_guard" BEFORE INSERT OR DELETE OR UPDATE ON "DepositApplication" FOR EACH ROW EXECUTE FUNCTION fieldwork_deposit_guard();

CREATE CONSTRAINT TRIGGER "DepositApplication_balance_guard" AFTER INSERT OR UPDATE ON "DepositApplication" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_deposit_reconcile();

CREATE TRIGGER "DepositRefund_append_only_guard" BEFORE INSERT OR DELETE OR UPDATE ON "DepositRefund" FOR EACH ROW EXECUTE FUNCTION fieldwork_deposit_refund_guard();

CREATE CONSTRAINT TRIGGER "DepositRefund_balance_guard" AFTER INSERT ON "DepositRefund" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_deposit_refund_reconcile();

CREATE TRIGGER "Deposit_append_only_guard" BEFORE INSERT OR DELETE OR UPDATE ON "Deposit" FOR EACH ROW EXECUTE FUNCTION fieldwork_deposit_guard();

CREATE CONSTRAINT TRIGGER "Deposit_balance_guard" AFTER INSERT OR UPDATE ON "Deposit" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_deposit_reconcile();

CREATE TRIGGER "EmailFeedbackEvent_guard" BEFORE INSERT OR DELETE OR UPDATE ON "EmailFeedbackEvent" FOR EACH ROW EXECUTE FUNCTION fieldwork_email_feedback_guard();

CREATE TRIGGER "EmailSuppression_guard" BEFORE INSERT OR DELETE OR UPDATE ON "EmailSuppression" FOR EACH ROW EXECUTE FUNCTION fieldwork_email_suppression_guard();

CREATE CONSTRAINT TRIGGER "InvoiceCharge_progress_guard" AFTER INSERT OR DELETE OR UPDATE ON "InvoiceCharge" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_progress_invoice_check();

CREATE TRIGGER "InvoiceCharge_release_guard" BEFORE INSERT OR UPDATE OF "releasedAt" ON "InvoiceCharge" FOR EACH ROW EXECUTE FUNCTION fieldwork_invoice_void_guard();

CREATE CONSTRAINT TRIGGER "InvoiceCharge_source_totals_guard" AFTER INSERT OR DELETE OR UPDATE ON "InvoiceCharge" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_invoice_source_totals();

CREATE TRIGGER "InvoiceCollectionClosure_guard" BEFORE INSERT OR DELETE OR UPDATE ON "InvoiceCollectionClosure" FOR EACH ROW EXECUTE FUNCTION fieldwork_collection_closure_guard();

CREATE TRIGGER "InvoiceDeliveryItem_append_only" BEFORE DELETE OR UPDATE ON "InvoiceDeliveryItem" FOR EACH ROW EXECUTE FUNCTION invoice_delivery_append_only();

CREATE TRIGGER "InvoiceDelivery_append_only" BEFORE DELETE OR UPDATE ON "InvoiceDelivery" FOR EACH ROW EXECUTE FUNCTION invoice_delivery_append_only();

CREATE CONSTRAINT TRIGGER "InvoiceJob_progress_guard" AFTER INSERT OR DELETE OR UPDATE ON "InvoiceJob" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_progress_invoice_check();

CREATE CONSTRAINT TRIGGER "InvoiceJob_source_totals_guard" AFTER INSERT OR DELETE OR UPDATE ON "InvoiceJob" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_invoice_source_totals();

CREATE CONSTRAINT TRIGGER "InvoiceLineItem_progress_guard" AFTER INSERT OR DELETE OR UPDATE ON "InvoiceLineItem" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_progress_invoice_check();

CREATE CONSTRAINT TRIGGER "InvoiceLineItem_source_totals_guard" AFTER INSERT OR DELETE OR UPDATE ON "InvoiceLineItem" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_invoice_source_totals();

CREATE TRIGGER "InvoiceVisitRelease_guard" BEFORE INSERT OR DELETE OR UPDATE ON "InvoiceVisitRelease" FOR EACH ROW EXECUTE FUNCTION fieldwork_invoice_void_guard();

CREATE CONSTRAINT TRIGGER "Invoice_paid_guard" AFTER INSERT OR UPDATE OF "paidCents", "depositCents" ON "Invoice" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_deposit_reconcile();

CREATE CONSTRAINT TRIGGER "Invoice_progress_guard" AFTER INSERT OR UPDATE OF "pricingMode", "subtotalCents", "discountCents", "taxCents", "totalCents" ON "Invoice" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_progress_invoice_check();

CREATE CONSTRAINT TRIGGER "Invoice_source_totals_guard" AFTER INSERT OR UPDATE OF "pricingMode", "subtotalCents", "discountCents", "taxCents", "totalCents" ON "Invoice" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_invoice_source_totals();

CREATE TRIGGER "Invoice_status_transition_guard" BEFORE INSERT OR UPDATE OF status ON "Invoice" FOR EACH ROW EXECUTE FUNCTION fieldwork_invoice_status_guard();

CREATE TRIGGER "Invoice_void_final_guard" BEFORE UPDATE OF status ON "Invoice" FOR EACH ROW EXECUTE FUNCTION fieldwork_invoice_void_guard();

CREATE TRIGGER "ItemImage_append_only_guard" BEFORE DELETE OR UPDATE ON "ItemImage" FOR EACH ROW EXECUTE FUNCTION fieldwork_item_image_guard();

CREATE TRIGGER "JobFollowUp_guard" BEFORE DELETE OR UPDATE ON "JobFollowUp" FOR EACH ROW EXECUTE FUNCTION "JobFollowUp_guard"();

CREATE TRIGGER "JobInstallment_guard" BEFORE INSERT OR DELETE OR UPDATE ON "JobInstallment" FOR EACH ROW EXECUTE FUNCTION fieldwork_installment_guard();

CREATE TRIGGER "JobLineItem_image_guard" BEFORE INSERT OR UPDATE OF "imageId", "jobId" ON "JobLineItem" FOR EACH ROW EXECUTE FUNCTION fieldwork_item_image_use_guard();

CREATE TRIGGER "JobSignature_append_only_guard" BEFORE DELETE OR UPDATE ON "JobSignature" FOR EACH ROW EXECUTE FUNCTION fieldwork_job_signature_guard();

CREATE CONSTRAINT TRIGGER "Job_quote_converted_check" AFTER INSERT ON "Job" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new."quoteId" IS NOT NULL)) EXECUTE FUNCTION fieldwork_job_quote_converted_check();

CREATE TRIGGER "Job_quote_link_guard" BEFORE UPDATE OF "quoteId" ON "Job" FOR EACH ROW EXECUTE FUNCTION fieldwork_job_quote_link_guard();

CREATE TRIGGER "Job_schedule_guard" BEFORE UPDATE OF "recurringRule" ON "Job" FOR EACH ROW EXECUTE FUNCTION fieldwork_job_schedule_guard();

CREATE TRIGGER "LegalAcknowledgment_guard" BEFORE INSERT OR DELETE OR UPDATE ON "LegalAcknowledgment" FOR EACH ROW EXECUTE FUNCTION fieldwork_legal_acknowledgment_guard();

CREATE TRIGGER "LegalDocumentVersion_guard" BEFORE INSERT OR DELETE OR UPDATE ON "LegalDocumentVersion" FOR EACH ROW EXECUTE FUNCTION fieldwork_legal_document_guard();

CREATE TRIGGER "MfaRecoveryCode_single_use_guard" BEFORE UPDATE ON "MfaRecoveryCode" FOR EACH ROW EXECUTE FUNCTION fieldwork_mfa_recovery_code_guard();

CREATE TRIGGER "Note_guard" BEFORE INSERT OR UPDATE ON "Note" FOR EACH ROW EXECUTE FUNCTION fieldwork_note_guard();

CREATE TRIGGER "OnlinePayment_guard" BEFORE INSERT OR UPDATE ON "OnlinePayment" FOR EACH ROW EXECUTE FUNCTION "OnlinePayment_guard"();

CREATE TRIGGER "OnlinePayment_keep" BEFORE DELETE ON "OnlinePayment" FOR EACH ROW EXECUTE FUNCTION "OnlinePayment_keep"();

CREATE TRIGGER "PasswordReset_append_only_guard" BEFORE UPDATE ON "PasswordReset" FOR EACH ROW EXECUTE FUNCTION fieldwork_password_reset_guard();

CREATE TRIGGER "PaymentRefund_append_only_guard" BEFORE DELETE OR UPDATE ON "PaymentRefund" FOR EACH ROW EXECUTE FUNCTION fieldwork_payment_refund_guard();

CREATE CONSTRAINT TRIGGER "PaymentRefund_paid_guard" AFTER INSERT ON "PaymentRefund" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_refund_reconcile();

CREATE TRIGGER "Payment_allocation_guard" BEFORE DELETE OR UPDATE ON "Payment" FOR EACH ROW EXECUTE FUNCTION fieldwork_client_payment_guard();

CREATE CONSTRAINT TRIGGER "Payment_client_payment_guard" AFTER INSERT ON "Payment" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_client_payment_reconcile();

CREATE CONSTRAINT TRIGGER "Payment_paid_guard" AFTER INSERT OR DELETE OR UPDATE ON "Payment" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_deposit_reconcile();

CREATE CONSTRAINT TRIGGER "PipelineCustomStage_limit" AFTER INSERT ON "PipelineCustomStage" NOT DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW EXECUTE FUNCTION fieldwork_pipeline_stage_limit();

CREATE TRIGGER "Product_image_guard" BEFORE INSERT OR UPDATE OF "imageId", "companyId" ON "Product" FOR EACH ROW EXECUTE FUNCTION fieldwork_item_image_use_guard();

CREATE TRIGGER "Property_delete_guard" BEFORE DELETE ON "Property" FOR EACH ROW EXECUTE FUNCTION fieldwork_property_delete_guard();

CREATE TRIGGER "Property_location_reset" BEFORE UPDATE OF address, city, "postalCode" ON "Property" FOR EACH ROW EXECUTE FUNCTION "Property_location_reset"();

CREATE TRIGGER "Property_tax_use_guard" BEFORE INSERT OR UPDATE OF "taxId" ON "Property" FOR EACH ROW EXECUTE FUNCTION fieldwork_tax_use_guard('taxId');

CREATE TRIGGER "QuoteInstallment_locked_guard" BEFORE INSERT OR DELETE OR UPDATE ON "QuoteInstallment" FOR EACH ROW EXECUTE FUNCTION fieldwork_quote_installment_guard();

CREATE CONSTRAINT TRIGGER "QuoteInstallment_schedule_check" AFTER INSERT OR DELETE OR UPDATE ON "QuoteInstallment" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_check_quote_schedule();

CREATE TRIGGER "QuoteLineItem_image_guard" BEFORE INSERT OR UPDATE OF "imageId", "quoteId" ON "QuoteLineItem" FOR EACH ROW EXECUTE FUNCTION fieldwork_item_image_use_guard();

CREATE TRIGGER "QuoteLineItem_locked_guard" BEFORE INSERT OR DELETE OR UPDATE ON "QuoteLineItem" FOR EACH ROW EXECUTE FUNCTION fieldwork_quote_line_guard();

CREATE CONSTRAINT TRIGGER "QuoteLineItem_selected_totals_guard" AFTER INSERT OR DELETE OR UPDATE ON "QuoteLineItem" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_quote_totals();

CREATE CONSTRAINT TRIGGER "QuoteTemplate_limit_guard" AFTER INSERT ON "QuoteTemplate" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_quote_template_limit();

CREATE TRIGGER "QuoteVersion_append_only_guard" BEFORE INSERT OR DELETE OR UPDATE ON "QuoteVersion" FOR EACH ROW EXECUTE FUNCTION fieldwork_quote_version_guard();

CREATE TRIGGER "Quote_acceptance_locked_guard" BEFORE UPDATE ON "Quote" FOR EACH ROW EXECUTE FUNCTION fieldwork_quote_acceptance_guard();

CREATE CONSTRAINT TRIGGER "Quote_schedule_deposit_guard" AFTER INSERT OR UPDATE OF "scheduleDeposit", "depositKind", "depositValue" ON "Quote" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_check_quote_schedule();

CREATE CONSTRAINT TRIGGER "Quote_selected_totals_guard" AFTER INSERT OR UPDATE OF "subtotalCents", "discountCents", "taxBps", "taxCents", "totalCents" ON "Quote" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fieldwork_quote_totals();

CREATE TRIGGER "Quote_status_transition_guard" BEFORE INSERT OR UPDATE OF status ON "Quote" FOR EACH ROW EXECUTE FUNCTION fieldwork_quote_status_guard();

CREATE TRIGGER "RequestFormImage_guard" BEFORE INSERT OR DELETE OR UPDATE ON "RequestFormImage" FOR EACH ROW EXECUTE FUNCTION fieldwork_request_form_image_guard();

CREATE TRIGGER "SentEmail_keep" BEFORE DELETE OR UPDATE ON "SentEmail" FOR EACH ROW EXECUTE FUNCTION "SentEmail_keep"();

CREATE TRIGGER "ServiceRequest_status_transition_guard" BEFORE INSERT OR UPDATE OF status, "clientId" ON "ServiceRequest" FOR EACH ROW EXECUTE FUNCTION fieldwork_request_status_guard();

CREATE TRIGGER "TaxGroupMember_guard" BEFORE INSERT OR UPDATE ON "TaxGroupMember" FOR EACH ROW EXECUTE FUNCTION fieldwork_tax_member_guard();

CREATE TRIGGER "Tax_archive_guard" BEFORE UPDATE ON "Tax" FOR EACH ROW EXECUTE FUNCTION fieldwork_tax_archive_guard();

CREATE TRIGGER "TimeWaypoint_guard" BEFORE INSERT OR DELETE OR UPDATE ON "TimeWaypoint" FOR EACH ROW EXECUTE FUNCTION "TimeWaypoint_guard"();

CREATE TRIGGER "Visit_queue_leave" BEFORE UPDATE OF "startAt", status ON "Visit" FOR EACH ROW EXECUTE FUNCTION fieldwork_visit_queue_leave();
