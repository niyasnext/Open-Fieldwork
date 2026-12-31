-- Indexes for lookups that read whole tables until now: the lines of a document, the time on a job, the visits a person
-- is assigned to and the requests of a client. No data changes.
CREATE INDEX "InvoiceLineItem_invoiceId_position_idx" ON "InvoiceLineItem"("invoiceId", "position");
CREATE INDEX "JobLineItem_jobId_position_idx" ON "JobLineItem"("jobId", "position");
CREATE INDEX "QuoteLineItem_quoteId_position_idx" ON "QuoteLineItem"("quoteId", "position");
CREATE INDEX "TimeEntry_jobId_idx" ON "TimeEntry"("jobId");
CREATE INDEX "VisitAssignment_userId_idx" ON "VisitAssignment"("userId");
CREATE INDEX "ServiceRequest_companyId_clientId_idx" ON "ServiceRequest"("companyId", "clientId");
