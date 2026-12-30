# Requests report

- **Route:** `GET /reports/requests?dateField=CREATED|ASSESSMENT&from=&to=&clientId=&status=` returns `{…filters, timeZone, columns, statusCounts, rows}`, newest first, at most 5,000.
  - **Created within:** when the request was created (submitted or entered).
  - **Assessment within:** when its assessment is scheduled; an unscheduled assessment is in no range.
- **Columns:** Requested on (fixed, linked: the requested date, else the created date), then Client name, email and phone, Service street, city and postal code, Request title, Assessment date ("No assessment", "Unscheduled" or the date), Assigned to (the assessment's team), Quote #s and Job #s (the quote or job it was converted into), Status, Created date, and one column per request form question.
  - **Questions:** answers are matched by the question's wording, so a reworded question starts a new column; at most 50 question columns, the most answered first.
- **Status overview:** counts of New, Assessment scheduled, Assessment completed, Converted and Archived for the date filter; the client filter does not change it. `status` narrows the rows and the CSV.
- **CSV:** `GET /reports/requests/csv` with the same filters and `columns` (`requests-report.csv`).
- **Web:** a **Requests** card after Quotes: client, date and range filters, Columns (questions included), both exports, five status buttons that filter, and the table.
