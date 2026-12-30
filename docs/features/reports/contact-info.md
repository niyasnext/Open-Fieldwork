# Client contact info and property list

No filters (any query is 400); archived clients and their properties are left out; at most 5,000 rows.

- **Contact info:** `GET /reports/client-contacts` returns `{asOf, timeZone, columns, summary: {clients, leads}, rows}` by client name. Columns: Contact (fixed, linked), Lead ("Yes" or "No" now, by the client list's lead rule; the web header reads "Lead (as of <now>)"), Phone, Email, Billing address (hidden until chosen), Created date and Lead source. A client has one name, so there is no separate company column.
- **Properties:** `GET /reports/properties` returns `{timeZone, columns, summary: {properties}, rows}` by client name, then property name. Columns: Client name (fixed, linked), Property name, Street, City, Postal code, Tax name and Tax rate (%) (the property's own tax; a group shows its combined rate; none when the property uses the company default). Properties keep one address line, a city and a postal code.
- **CSV:** `GET /reports/client-contacts/csv` and `GET /reports/properties/csv` with `columns` (`client-contact-info.csv`, `property-list.csv`).
- **Web:** a **Client contact info** card after Clients with a "Contact info | Properties" select, the counts, Columns, both exports and the table.
