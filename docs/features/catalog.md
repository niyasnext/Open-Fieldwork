# Products and services catalog

The catalog is a default price list: saved items prefill new line items on quotes, jobs and invoices. **Editing or deleting an item never changes line items already on quotes, jobs or invoices**, because line items keep their own copies.

## Routes

All routes are for office users; field users get 403.

**`GET /products`** takes `search` (name or description, case-insensitive), `type` (`SERVICE` or `PRODUCT`), `status` and `sort` (`name` by default, or `type`).

- `status` is `active` (the default), `inactive` or `all`. Line-item pickers use the default, so unavailable items are not offered; the catalog page asks for `all`.
- Items include `markupBps`: price over cost, null without a cost.

**`POST /products`** (Show pricing) takes `{name, description?, type, unitPriceCents, unitCostCents?, taxable?}` (strict).

**`PATCH /products/:id`** (Show pricing) takes any of those fields plus `active` (available on quotes, quote templates, jobs and invoices), strict, with at least one field. The `product.updated` audit keeps before/after values of the changed fields.

**`DELETE /products/:id`** (Show pricing) takes a JSON body `{}`, removes the item and records `product.deleted` with its name, type and price.

Creating, changing or removing catalog items needs Show pricing **and** edit rights on quotes, jobs or invoices; administrators always may and field users never (`catalogEditor` in `apps/api/src/operations/catalog-policy.ts`; authorization matrix).

## CSV import and export

Implemented in `apps/api/src/operations/catalog-transfer.ts`.

- **`GET /products/export.csv`** (Show pricing): every item, available or not, as `text/csv`.
  - **Format:** headings Name, Description, Unit Price, Unit Cost, Taxable, Category, Active, plus the online booking columns (below); prices as plain numbers ("1250.50"), TRUE/FALSE, and Service/Product.
  - **Formula guard:** cells that start like a spreadsheet formula get a leading apostrophe; the import removes it, so an export re-imports unchanged.
  - **Download:** the file always downloads.
- **`POST /products/import/preview`** and **`POST /products/import`** take `{headers, rows, updateExisting, previewToken?}`, up to 2.5 MB. The browser reads the file as the client import does ([delimiters and characters](client-import.md#flow)). They need Show pricing and the catalog editor rule; the import repeats the plan and needs the matching preview token (409 otherwise).
  - **Headings:** matched case-insensitively; "Price", "Cost" and "Type" are accepted too. Name and Unit Price columns are required. Unknown columns are listed as not imported.
  - **Rows:**
    - Unit Price is required and is a plain number with at most two decimals ("$" is refused); Unit Cost is the same but optional.
    - The decimal mark is a point. Thousands may be grouped by commas or spaces ("1250.50", "1,250.50", "1 250.50", "1,25,000.50"). Any other form, such as "12,50", is an error in that row, never a different price.
    - Taxable blank means taxable; Category blank means Product; Active blank means available.
    - Category and the TRUE/FALSE columns accept any case.
    - Blank rows are skipped but keep their row numbers.
  - **Matching by name** (case-insensitive):
    - **Repeats:** a name repeated in the file is an error.
    - **Ambiguous names:** several existing items with one name must be renamed first.
    - **Existing items:** an existing item with different values is "Exists; not updated" unless Update existing items is ticked, then "Updates the existing item" with the changed fields (price, cost, description, category, taxable status, availability). Same values read "Already the same".
    - **Missing columns:** a column the file does not have keeps the item's value, so a file with only Name and Unit Price changes prices alone. A blank cell in a column the file does have follows the rules above: a blank description clears the description.
    - **Blank Unit Cost:** keeps the item's cost.
    - **Name case:** an item's name keeps its case.
  - **Refusals:** any invalid row blocks the import, and so does a file with nothing new or changed.
  - **Audit:** `catalog_import.completed` with the counts, and `product.updated` (before/after, `source: "import"`) for each update.
- **Web:** Products & services shows **Export CSV** (Show pricing) and **Import** (catalog editors).
  - **Import dialog:** the format notes, **Update existing items**, a sample file, counts, rows with their price as read (and the item's price now, when it changes), results and changes, and an import button that names what it does. With problems it reads "Fix the invalid rows first" or "Nothing to import".

## Item images

- **Upload** (`apps/api/src/documents/item-images.ts`, migration 049):
  - **Request:** `POST /item-images` takes `{fileName, contentType, size}` (PNG or JPEG, 1 byte to 10 MiB). It is for administrators and office users who edit quotes, jobs or invoices (the catalog editor rule) and returns `{id, uploadUrl}` for a PUT within 5 minutes. At most 50 uploads may be pending per company per hour.
  - **Complete:** `POST /item-images/:id/complete` checks that the stored object matches the declared size and type and is a real PNG or JPEG within the decoded size limits. It then seals a private copy and returns `{id, fileName, contentType, width, height}`.
  - **Idempotent:** completing again returns the same image. Only the first completion seals it, audited once as `item_image.sealed`.
  - **Database rules:** sealed images never change or get deleted (`ItemImage_append_only`), and only PNG/JPEG within 10 MiB are stored (`ItemImage_file_check`, `ItemImage_sealed_check`).
- **Choosing an existing image:** `POST /item-images/copy` takes `{kind: "ATTACHMENT" | "CHECKLIST_IMAGE", id}`, a client or job file or a checklist image (what the client's Files and media shows).
  - **Who:** the catalog editor rule (Viewer and field users 403). The user must be able to open the file; another company's or an unknown file, or a kind that does not match, is 404.
  - **Rules:** the file must be a PNG or JPEG of at most 10 MiB (otherwise 400 "An item image is a PNG or JPG image"). Its stored bytes must still match its recorded size, and a checklist image its recorded fingerprint.
  - **Result:** the bytes are decoded like an upload and sealed as a new image, so the item keeps them whatever happens to the source. It returns the image like completion and is audited as `item_image.copied` with the source. A copy has no upload of its own.
- **Reading:** `GET /item-images/:id` streams a sealed image to office users of its company (field users 403; another company's image 404).
- **Catalog items:** `POST` and `PATCH /products` take `imageId` (a sealed image of the company, or `null` to remove it). Another company's, an unsealed or an unknown image gives 400 "Choose an uploaded image for each item". New quote line items take the item's image when it is picked.
- **Quote line items:**
  - **Setting:** quote create and update lines take `imageId` (one per line, same check). Quote templates take none.
  - **Editing rules:** the image follows the quote's item rules, so it changes only while items may change; the database lock on quote items covers it.
  - **Approval terms:** an image is part of the accepted terms (a change removes a standing approval).
  - **Copying:** Create similar copies the images.
- **Conversion:** converting a quote copies each included item's image to the job's line item, where it is read-only.
  - **Job edits:** an edit may keep or drop the image. An image that is not on the quote's items gives 400 "Job item images come from the quote; change them on the quote", and `JobLineItem_image_check` backs this up. Jobs without a quote have no item images.
  - **Edits without items:** keep the images.
- **Client hub:**
  - **Data:** quote line items carry `imageId`.
  - **Route:** `GET /portal/quotes/:id/items/:itemId/image` (link token header) streams the image of an item on a quote the client can see. Drafts, archived quotes and quotes with changes requested give 404, as do another client's quotes and items without an image; no token gives 401.
  - **Staff preview:** reads the staff route.
- **Not on:** PDFs, invoices or online booking.
- **Web:**
  - **Catalog:** the item dialog has an **Image** field (Add image, then a thumbnail with Replace and Remove). The list shows the thumbnail.
  - **Quotes:** the new-quote form and the quote editor give each line the same field, and a line added from the catalog starts with the catalog image. Once the quote has a client, **From client files** (or **Choose another from client files**) opens "Choose from client files": the client's PNG and JPG files of up to 10 MB from the client, their jobs and their checklists, as tiles with the source and date. Choosing one copies it to the line; with none, "No images to choose".
  - **Display:** quote and job pages show a 44 px thumbnail beside the item name that enlarges in a dialog. The job editor shows it read-only ("Image from the quote").
  - **Client hub:** shows the thumbnail and enlarges it.

## Online booking defaults

- **Fields** (migration 050): `bookable` (default false), `bookingMinutes` (15–720 in quarter hours, as on booking forms), `allowQuantity`, `minQuantity` and `maxQuantity` (1–99, maximum at least the minimum).
  - **Rules:** a bookable item needs a duration ("A bookable item needs a service duration"), and an inverted range is refused ("The most a client can book must be at least the fewest"). Turning quantities off sets the range back to 1.
  - **Database backstop:** `Product_booking_check`.
  - **Routes:** `POST` and `PATCH /products` take the fields, and a change is checked against the item's other defaults. The product audit lists the fields that changed.
- **Booking forms:** adding a catalog item to a job booking form's services starts it from the item's duration and quantity range (an hour and no quantities if none are set). Bookable items come first in the picker, labeled with their duration. Forms keep their own copies, so later catalog edits do not change services already on a form (as for line items).
- **CSV:**
  - **Columns:** the import and export carry Bookable, Duration mins (also "Duration"), Quantity enabled, Minimum quantity and Maximum quantity.
  - **Blank cells:** a blank booking cell keeps the item's value, and new items start without booking defaults.
  - **Row errors:** for example "Duration mins must be 15 to 720 in steps of 15." or "A bookable item needs a service duration.".
  - **Export:** writes TRUE/FALSE and numbers (a blank duration when none is set), and it re-imports unchanged.
- **Web:** the item dialog has an **Online booking** group: **Bookable in online booking** (choosing it sets an hour if no duration is set), **Service duration** and **Allow clients to select quantity** with the range. The import dialog names the optional columns and says blank booking cells keep the item's values.

## Adding a typed line to the catalog

Typing an item name that is not yet in the saved list prompts **Add to Products & Services**, which saves it for future use. Leaving it keeps a custom line item that appears only on that document. A quote line's image is saved with it.

- **Where:** in the new quote, job and invoice forms and in their editors, a line whose name matches no catalog item (ignoring case and extra spaces, available or not) shows **Add to Products & Services**. Discount lines (negative prices) do not.
- **Who:** catalog editors only: users with Show pricing who edit quotes, jobs or invoices, and administrators.
- **What it saves:** choosing it saves a Service with the line's name, unit price, unit cost, tax setting and (quotes) image through `POST /products`, and the line shows "Saved to products & services". The document itself is unchanged, and an unsaved document keeps the line as typed.

## Not supported

Custom categories (items are a Service or a Product), GIF and BMP images, images over 10 MiB, and editing the markup directly (it follows from price and cost).
