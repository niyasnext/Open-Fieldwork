-- An online payment moves with its client when two clients are merged.
--
-- OnlinePayment_guard keeps an online payment's client fixed, so a client with one could not be merged into another.
-- It now allows the same move as the other guards (fieldwork_client_merge_move): this secondary to this primary, inside
-- the merge, with nothing else changed. The payment must still belong to its invoice's or quote's client, so those move
-- first. Rows are not changed.

CREATE OR REPLACE FUNCTION "OnlinePayment_guard"() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE target RECORD; payment RECORD; deposit RECORD;
BEGIN
  -- A sanctioned client merge moves the row with nothing else changed, after its invoice or quote and deposit.
  IF TG_OP = 'UPDATE' AND NOT "fieldwork_client_merge_move"(to_jsonb(OLD), to_jsonb(NEW)) THEN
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
