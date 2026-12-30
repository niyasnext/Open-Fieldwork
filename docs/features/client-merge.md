# Merging duplicate clients

Staff merge a duplicate client into another: the primary client stays and absorbs the secondary's records, and the secondary is deleted. The primary's values win, empty ones take the secondary's, and merges are permanent.

## Routes (staff)

Both need the clients **Delete** permission and the client list on the menu (merging names another client by id, like bulk actions). Field users are refused.

- `GET /clients/:id/merge-preview?secondaryClientId=`: what merging the secondary into this client (the primary) would do: `primary` and `secondary` (`id`, `name`); `moves` (counts of properties, requests, quotes, jobs, invoices, payments, deposits, chemical treatments, notes (not deleted ones), files, contacts, tags, custom field values and sent messages); `fills` (the primary's empty fields the secondary fills); `keepsAsContact` (`email`, `phone` or null); `keepsNotesAsNote`; `portalLinksStopped` (the secondary's live client hub links).
- `POST /clients/:id/merge` with `{ secondaryClientId }`: merges and returns `{ id, mergedClientId, moved, filled }`.
- **Refusals:** the client in the path is looked up first, so another company's client is 404 even without a query or body; then the same client twice or any other field 400; an unknown secondary client, another company's, or one already merged 404; without the permission or the client list 403 (`Show clients on the menu permission required` for the latter).

## What a merge does

One serialized transaction that locks both clients:

- **Records:** properties, requests, quotes, jobs, invoices (and their job links and delivery items), deposits and their applications, client payments, online payments (one still open at the provider is then recorded on the primary), initial balances (a primary that had its own then has two, and both count), chemical treatments, notes (deleted ones too, still deleted), files, contacts and schedule tasks move to the primary with nothing else changed. Work keeps its property, accepted quotes keep their acceptance, and amounts, payments and balances are unchanged; the primary's statement, billing and work history now include them.
- **Client hub terms:** the secondary's acceptances of the Client Hub Terms (`LegalAcknowledgment`) move to the primary, using the same merge setting ([legal-documents.md](legal-documents.md#accepting-the-client-hub-terms)).
- **Combined:** tags (without repeats) and client custom field values (the primary's value wins; values for fields only the secondary has move).
- **Messages:** sent messages (statements, client hub login and general emails) move to the primary's communications.
- **Client hub:** the secondary's links stop working (revoked, kept for history); the primary's keep working.
- **Fields:** the primary keeps its own values. Its empty email, phone, billing address, internal notes and lead source take the secondary's; a primary without link tags takes the secondary's, together. A secondary email or phone that the primary and its contacts don't already have (phones compared by digits) becomes a contact named after the secondary, role "Merged contact details". The secondary's other phones and emails that the primary, its contacts and that contact do not already have join the primary's others, up to ten each; any beyond ten are kept in the merge note, and the audit counts them (`keptOtherPhonesAndEmails`). Different internal notes become a client note, "Internal notes of <secondary>, merged into this client:".
- **Types and reminder switches:** a filled email or phone brings its type, and the phone whether it receives messages. The emails the secondary has switched off (quote follow-ups, invoice reminders, visit and assessment reminders, job follow-ups) stay off for its email address wherever the merged client has it: as the primary's own email, or on a contact. A merge never switches one on; the audit names those kept off (`emailsKeptOff`).
- **Archived clients:** merging a client who is not archived into an archived one reactivates the primary, with a `client.reactivated` audit entry (reason `MERGE`). When both are archived, the primary stays archived.
- **History:** the secondary is deleted; the audit log records `client.deleted` (with `mergedInto`) for it and `client.merged` (counts, filled fields, what was kept) on the primary. Earlier audit entries keep naming what they named.
- **Permanent:** there is no undo.

## Database (migrations 070 and 0115)

Requests, quotes, jobs, invoices, deposits, payments, online payments, notes and files keep their client by design (guard triggers), and composite keys tie child rows to their parent's client. A merge is the one sanctioned exception:

- `fieldwork_client_merge_move(old, new)` is true only when the transaction-local setting `fieldwork.client_merge` is `<secondary id>><primary id>` for this row's old and new client, and nothing but the client changed. Each of the 21 guard functions of migration 070 returns early only in that case; every other change still meets every guard. `OnlinePayment_guard` (migration 0115) also lets that move through, and still checks that the payment has its invoice's or quote's client, so those move first.
- Nine composite keys (invoice job links, invoice delivery items, quote deposits, deposit applications, chemical treatments to their job and property) are deferrable, initially immediate, so a merge can move parents and children one table at a time and have them checked at commit.
- Guard: `tests/migrations/client-merge.mjs`. The code is in `apps/api/src/crm/client-merge.ts`.

## Web

Client page → **Merge client** (beside Delete), or a client list row's menu → **Merge client**: search for the other client, choose it, swap primary and secondary if needed, review what moves, fills and stops, then **Merge clients**. The user lands on the primary client with a confirmation.

## Not supported

Merging several clients at once, and undoing a merge.
