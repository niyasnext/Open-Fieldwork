-- A client signature is saved once, even when the request is sent twice.
--
-- The dialog sends an idempotency key with the signature; a repeated request finds the first signature by it, and the
-- fingerprint tells whether the details are the same. Signatures recorded before this migration have neither.

ALTER TABLE "JobSignature"
    ADD COLUMN "idempotencyKey" text,
    ADD COLUMN "fingerprint" text,
    ADD CONSTRAINT "JobSignature_idempotency_check" CHECK (((("idempotencyKey" IS NULL) = ("fingerprint" IS NULL)) AND COALESCE((length("idempotencyKey") BETWEEN 8 AND 150), true)));

CREATE UNIQUE INDEX "JobSignature_companyId_idempotencyKey_key" ON "JobSignature" USING btree ("companyId", "idempotencyKey");
