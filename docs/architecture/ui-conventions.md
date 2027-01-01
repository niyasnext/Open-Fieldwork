# Interface conventions

How screens in `apps/web` look and behave. What a particular screen must do is on its page in
[docs/features](../README.md#feature-reference).

## Look

- Colors and shadow are CSS variables at the top of `apps/web/app/globals.css` (`--forest`, `--green`,
  `--mint`, `--lime`, `--canvas`, `--surface`, `--ink`, `--muted`, `--line`, `--red`). Use them instead of new values.
- Text needs a contrast of at least 4.5:1. `--muted` reaches that on white and on the canvas; use `--muted-strong` on tinted
  backgrounds, and `--red-text`, `--amber-text`, `--blue-text` or `--purple-text` for colored text.
- The app uses the system's sans-serif font and [Lucide](https://lucide.dev) icons. It loads no fonts, scripts or images
  from other sites; only an installation with Google Maps switched on loads that one.
- Shared classes and component styles live in `globals.css`. Tailwind CSS is available for small layout needs.

## Building blocks

Use the shared controls in `apps/web/components/ui.tsx` before you write a new one:

| Component                                   | For                                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------------------ |
| `Button`, `Badge`, `SectionTitle`           | Actions, states and headings                                                         |
| `Form`, `Field`, `Select`, `SearchField`    | Forms: labels, a disabled state while saving, and the error message                  |
| `NumberInput`                               | A number kept in state (price, quantity, rate): the text stays as typed              |
| `Modal`                                     | Dialogs: keeps the focus inside, asks before changes are lost, closes with Escape    |
| `MoreActions`                               | Actions that are used rarely, behind one **More** button; empty when none is allowed |
| `MoreFilters`                               | Filters that are used rarely, behind **Filters (n)**; it counts the active ones      |
| `DateRange`                                 | A period: it applies as soon as it is valid, and says what is wrong with it          |
| `Loading`, `ErrorMessage`, `Empty`, `Toast` | Every list and page has a loading, an error (with "Try again") and an empty state    |

Data comes through `useResource` and `save` in `apps/web/lib`. Format money, dates and times with the helpers in
`apps/web/lib/api.ts`, which know the company's currency, time zone and formats.

## Behavior

- **Show only what works.** No button for something that is not implemented, and no made-up figures.
- **Hide what the user may not do**, with `can(user, …)` from `lib/permissions.ts`. The API checks again.
- **Keep what people typed** when saving fails, and say what went wrong in plain words.
  - A dialog with a `Form` asks "Discard changes?" before it closes over something typed. A dialog that holds its text
    itself passes `changed` to `Modal` and uses `CancelButton`.
  - A page keeps showing its data while it loads again: write `resource.loading && !resource.data`, because a page that
    goes blank for a moment loses what was typed on it.
  - When a session has ended, the workspace asks the person to sign in again over the page
    (`components/session-ended.tsx`).
- **Name the record and the effect** before something is deleted or cannot be undone.
- **Say what happened, not what was asked for.** "Queued" is not "sent", and "recorded" is not "paid".
- **Numbers come from the API.** The browser does not calculate totals; a preview is labeled as such.
- **Words:** sentence case, short sentences, no jargon. Say "client", "team member", "visit", "quote" and "invoice".

## Pages, lists and forms

- **Order:** what people come for is first. A job starts with its visits, a client with their work, Home with today.
- **Actions of a record:** the next step is the one filled button, two or three others stand beside it, and the rest is
  under **More**. An action that opens a dialog of its own component stays outside, because closing the list would close it.
- **Figures** above a list are one row of text (`components/lists.css`), not a row of tiles.
- **Lists on a phone:** `<table className="stack">` turns each row into a small card. `cell-main` is the name, `cell-end`
  the amount, `data-label` the word before a value, `cell-actions` the buttons, `cell-later` what comes last. `card-link` on the link with
  the name makes the whole card open the record. A table whose columns people choose stays a table and scrolls inside its
  box.
- **Empty parts** of a record take one line: what is missing and what it is for.
- **Long forms:** the buttons (`form-footer`) stay at the bottom of the dialog, and an `ErrorMessage` right before them stays
  above them.
- **One subject at a time:** a page longer than about three screens becomes a list with a page for each topic, or tabs.
- **Sizes:** text is at least 12 pixels, and on a phone a button or field is 44 pixels high.

## Navigation

The menu, the tabs and the lists under "New" come from `apps/web/lib/navigation.ts`, which leaves out what a person may
not use; `components/navigation.tsx` draws them.

- **Menu:** one entry for each kind of work, in the order of the work, and the whole menu fits a screen 720 pixels high.
  Before you add an entry, look for the entry it belongs to.
- **Tabs:** pages that show the same work share an entry and are tabs in the header: Requests and Pipeline; Invoices, To
  invoice and Payments; Insights and Reports. Each keeps its own address.
- **Header:** the name of the page or the way back to its list, the tabs, **New** and the bell. It stays in view. A page does
  not repeat its name below it, and has no slogan.
- **New** opens the form of a record from any page through its address, such as `/quotes?new=1` (`useCreateForm`).
- **Profile menu:** what is not daily work. For administrators Settings and the activity log; for everyone account security
  and signing out. At the bottom of the sidebar, and at the top right on a phone.
- **Settings:** `lib/settings-sections.ts` lists every topic with its group, address (`/settings/<key>`) and search words, and
  `components/settings.tsx` shows it. A new setting goes to the topic it belongs to; add a topic only when none fits. A
  topic with one card shows the card's description and not its title, which the header already has. `useUnsaved` guards
  fields outside a `Form`, so that leaving a topic asks before typed text is lost.
- **Phones:** a bar at the bottom with the four most used pages and **More**. A menu of up to five entries fits completely.
- **Folded menu:** icons only, chosen on each device; a tablet starts with it.

## Phones and offline

- Field staff work on phones. Every screen must be usable at 375 pixels without scrolling the page sideways; wide tables
  become cards or scroll inside their box.
- Screens that field staff use should also work without a connection, see [offline field work](../features/offline.md).
  Anything saved offline carries an idempotency key.

## Accessibility

- Every control has a label, icon-only buttons have an `aria-label`, and everything works with the keyboard.
- State is never shown by color alone; badges also carry a word.
- A side panel over the page works like a dialog: it takes the focus, Tab stays in it, Escape closes it, and the focus
  goes back to what opened it.

## Permissions and words

- Offer a button only when `can()` or `canCreate()` in `lib/permissions.ts` allows it. The API decides in any case; a
  person should not fill in a form that will be refused.
- Write "client" for the people the company works for, and "cancelled" in texts people read.
- Say what happened after an action ("Draft invoice created."), not that it "completed".

## Structure

`app/[[...route]]/page.tsx` is the only route. It renders `components/workspace.tsx`, which picks the screen from the
address. Put calculations and wording rules in `lib/` as pure functions with a test in `apps/web/tests/`, and keep the
component to layout and events.
