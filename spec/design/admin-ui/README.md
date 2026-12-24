# Admin UI — Design Language & Product List Mockups

**Status:** Draft 1, accepted as the design direction · **Date:** 2026-12-02 · **Applies to:** Store and Organization dashboards ([F25](../../features/F25-dashboard-shells.md) shell and the list page pattern; [F07](../../features/F07-products-variants.md) product list)

**Live canvas (interactive, private to the owner until shared):** https://claude.ai/artifact/DqPQmcgaPkazSQ9su2Pr7R

A modernized take on the Saleor dashboard's simplicity: black-and-white, more compact, built from **shadcn/ui on Radix primitives** (React + Tailwind), with colour only where it carries meaning and **glow reserved for selection and focus**.

---

## 1. Principles

1. **Quiet by default.** Monochrome zinc surfaces, hairline borders, no heavy cards. The primary button is solid black (white in dark mode).
2. **Colour only when it means something.** Status is semantic: green = published/paid, amber = low stock/sandbox/needs review, red = out of stock/destructive, blue = scheduled/in progress. Draft and archived stay grey: they need no attention.
3. **Glow means selected or focused, nothing else.** Checked checkboxes, the focused search field, the active sidebar item's dot, the selected-count chip, selected grid cards, and the primary button on hover.
4. **Two rows of controls, then the data owns the screen.**

## 2. List page anatomy

| Region | Contents | Behaviour |
|---|---|---|
| Sidebar | Store switcher (with environment badge, e.g. amber "Sandbox"), notifications, ⌘K search, short grouped nav (F25 §12.2: daily links, then quiet setup links with a gear below a divider), Extensions, Settings, user | Near-black `#0B0B0C` by default; "tinted" light-grey alternative. Active item = lighter tile + glowing accent dot |
| Row 1 — page header | Sidebar toggle, breadcrumbs (pages under Settings only), title, count, then a vertical line and the **tabs of the pages that share the link** (F25 §12.2), **status tabs** (All / Published / Draft / Scheduled / Archived with counts), Import, Export, primary action | The row is sticky. A vertical line stands before every group of tabs. When the area has page tabs, the status tabs move to row 2 |
| Row 2 — filter bar | Search (`/` shortcut), filter chips (active chip tinted with accent), "+ Filter", **Views** menu (+ Save view when narrowed), table/grid toggle, icon-only **Display** (columns + density) | Chips only for applied filters |
| Table | Full width, edge to edge, no card | Fills the remaining viewport height. **Column header and footer are fixed; only rows scroll** |
| Footer | "N of M products", selected count, rows per page, pagination | Fixed at the bottom of the table region |
| Bulk bar | Selected count, Publish, Channels, Export, Delete, clear | Floats above the footer **only while rows are selected**; inverse colours with accent glow |

Row density: compact 44 px (default) / comfortable 56 px. With product photos: thumbnail 56 / 72 (default) / 96 px, row = thumbnail + 20 px.

## 3. Product list with photos

- Thumbnails sit on a light-grey tile; white photo backgrounds are blended away (`mix-blend-mode: multiply`). Slight zoom on row hover.
- Product cell: name, colourway, SKU, colour swatches. A **Variants** column shows size count and range (e.g. "9 sizes · EU 38–46").
- Products without a photo show a dashed **"Add" tile** (an action, not a blank).
- **Grid view** (table/grid toggle): square photo cards with status badge and checkbox overlaid; selected card = accent border + glow.
- Known issue: the multiply blend only works on a light tile. In dark mode keep photo tiles light, or use transparent-background images.

## 4. Tokens

See [`tokens.css`](tokens.css) for every value. Summary:

- **Type:** Geist (UI), Geist Mono (SKUs, prices, counts — tabular numerals). Page title 16/600, body 13/400, labels 12/500, mono 11.
- **Neutrals (light):** background `#FFFFFF`, panel `#FAFAFA`, canvas `#F1F1F4` with white cards on it (Settings and every page opened from it, where forms sit in cards; **a list the user adds to, edits or removes from is never in a card**: it is the full-size table of this section, in Settings too; dark: `#0A0A0B` with `#18181B`), subtle `#F4F4F5`, border `#E4E4E7`, muted text `#71717A`, foreground `#09090B`, sidebar `#0B0B0C`.
- **Accent:** iris `#5B5BD6` (alternatives under evaluation: blue `#0090FF`, teal `#12A594`, red `#E5484D`). One accent drives every glow.
- **Radii:** 5 px (small), 8 px (controls), 12 px (cards, bulk bar).

### 4a. Settings pages

- **A form** (`shared/settings`: `SettingsForm`, `SettingsSection`, `SettingsRow`, `SettingsField`, `SettingsSwitch`, `SettingsNumber`): sections with a title and one or two sentences on the left and a card with the fields on the right (stacked on small screens and in narrow columns). Hairlines separate the rows. Every field that is not obvious has a help line. Units sit inside the field ("days", "MB").
- **Saving:** the floating save bar (§7) appears only while something is changed: Discard, Save ⌘S. There is no other Save button on the page.
- **A list** (reasons, presets, packages, languages, rates, limits, senders…): `DataTablePage` + `DataTable` from `shared/list`, edge to edge and full height, with a fixed head and a fixed footer with the count. Adding is a primary button in the header that opens a dialog. Notices and filters go in one bar above the table. A list paged by the server uses `ListPage`.
- **A page with both a form and a list** splits them into tabs; they are never stacked.
- **Templates with placeholders** (`TokenField`): the placeholders are buttons under the field, each with a tooltip that explains it; a click inserts it at the cursor. A live preview shows the result.
- **Colour** (`ColorPicker`): a swatch that opens saturation, hue and suggested colours, next to a hex field. **Image** (`ImageField`): a rounded-square tile; click it or drop a file on it, or take one from the library. **Date** (`DateTimeInput`): a calendar popover, never the native field.

## 5. Component mapping (shadcn/ui · Radix)

| UI part | Component |
|---|---|
| Products table | DataTable (TanStack Table) |
| Status tabs | Tabs |
| Filter chips | Popover + Command |
| Row selection | Checkbox |
| Dropdown fields, rows per page, sort | Select (searchable or long lists: Combobox = Popover + Command) |
| Yes/no settings, on/off | Switch (Checkbox for multi-select lists and row selection) |
| Single choice from a few options | RadioGroup, or ToggleGroup for segmented switches |
| Dates and times | Calendar in a Popover (date picker) |
| Confirm destructive actions | AlertDialog |
| Hints on icon buttons | Tooltip |
| Row actions | DropdownMenu |
| Bulk bar | Toolbar |
| Navigation | Sidebar + Collapsible |
| Global search ⌘K | Command (cmdk) |
| Journey canvas | React Flow (`@xyflow/react`) with custom node/edge components styled from the tokens; palette drag via its drop API |
| Step settings panel | Sheet (docked) + Form (react-hook-form + zod, schemas from the F19 node catalog) |

**Rule: shadcn/ui on Radix, never the native control (FE-48a in [05](../../05-frontend-conventions.md)).** No browser `<select>`, native checkbox or radio, native date input or `confirm()` dialog anywhere in the dashboards; they look different on every OS and cannot take the tokens, glow or dark theme. If the component is missing from `shared/ui`, add it from shadcn first. The mockups already show the Radix look for every control above.

## 6. Automation — journey builder

Board `canvas/Journey.dc.html` (interactive). Answers "what does automation look like": a **customer.io-style journey canvas** (vertical, top to bottom) with **n8n-style editing freedom**, in this design language. Implements [F19 §12.8–12.9](../../features/F19-campaigns-automation.md).

| Region | Contents | Behaviour |
|---|---|---|
| Sidebar | Collapsed to a 56 px icon rail (Marketing active) | The canvas needs the width; same tones as the full sidebar |
| Row 1 — the only control row | Back to Journeys, inline-editable name, status, version ("v3 · published 2 Dec" → "Draft · unpublished changes" on first edit), **Build / Results** toggle, issues button (error/warning count), **Test** menu (Simulate · Send test · Test enrollment), **Publish** | Publish is disabled while there are errors |
| Left — step palette | Searchable (`/`), grouped like the spec's node catalog: Messages, Timing, Logic, Commerce, Data, Team & apps, Flow | **Drag onto the canvas** (drop on a line to insert there) or **click to add after the selected step** |
| Canvas | Dot grid, pan (drag background / scroll), zoom (⌘ + scroll, buttons, fit), minimap (click to go there, or drag), undo/redo | Steps are cards (icon tile, name, one-line summary). **Drag cards anywhere**; **drag from an output dot to another card to connect**; labelled branch ports (Yes/No, Ordered/Timeout, A/B %); "+" on every line inserts a step; dashed "+" stubs on open ends append one. `Del` removes (and re-joins the path), `⌘Z` undoes |
| Right — details | Nothing selected: journey summary (entered, conversion vs holdout, revenue, trigger, goal, exit rules, re-entry, holdout). Step selected: its form (template picker with preview, topic, send mode; delay/wait/time-window, condition rules, coupon, split %, webhook…), "Skip if", step key, Duplicate/Delete | Fields edit the card live; inline errors under the field |
| Test panel | **Simulate** walks a real customer through the current draft and shows a timeline (+1 h email sent, +1 d condition → Yes …); a toggle assumes they order | Re-runs on every edit, so the effect of a change is visible immediately |
| Results mode | Per-step counts under each card and % on each branch | Hides the "+" affordances |
| Publish dialog | Change note; what happens to people already inside (keep on old version · move to matching steps · remove) with counts | Spec §8.8.1 migration policies |

Design decisions:

- **Vertical by default** (reads like a story, like customer.io); a toolbar switch lays it out **left to right** like n8n. Same graph either way — the layout tweak is also on the board.
- **Monochrome cards; no colour per step type.** The icon tile tells the type. Colour stays semantic: red outline + dot = error, amber dot = warning; accent glow = selected step, its connected lines, and the dot being dragged.
- **Wording follows F19 §8.20 and §12.0 (03 R-31), not the board.** The board still shows technical terms such as Trigger, Multi-split, Static segment, Holdout, Re-entry, Webhook and Step key. The campaigns MVP has four steps in the palette: Send an email, Wait, Check, Give a discount code.
- **The campaigns MVP builds the canvas without** the left-to-right switch, the inline name, the JSON export and the Test and Results modes. "+" opens a short menu of the four steps. Card positions are saved beside the automation, not in its version (F19 §12.0.3).
- The trigger is the only inverse (black) tile and carries a "Starts when" tag.
- Validation is live (unconnected step, required branch left open, missing template, non-https webhook, wait > 365 days, non-template voucher) and mirrors the spec's `JRN_*` codes.

Not designed yet: journeys list, recipe gallery/setup form, version-history diff view, template (email) builder, sticky notes and multi-select on the canvas, phone layout (the builder is desktop-first; under 900 px the palette hides and details stack under the canvas).

## 7. Product editor

Board `canvas/ProductEdit.dc.html` (interactive). The edit page of one product (Knit Runner, 9 sizes), implementing [F07 §12.3](../../features/F07-products-variants.md) in this design language. Tweaks: start as **Draft** or **Published**, light/dark, sidebar tone, accent.

| Region | Contents | Behaviour |
|---|---|---|
| Row 1 — page header | Back to Products, name, status badge, "Physical · 9 variants", **readiness chip**, view on storefront, ⋯ (duplicate, change type, translations, history, delete), **Publish** (Draft) or **Set to draft** (Published) | The chip says "3 issues" (amber) or "Ready" (green). It opens a popover whose items jump to the field. **Publish** with open issues opens the same popover instead of failing |
| Row 2 — section nav | General · Media · Variants · Details · Search listing · Metadata, as the same segmented tabs as the list's status tabs; content language | An amber dot marks a section with an open issue. Click scrolls to the section |
| Main column | **General** (name, short description, rich-text description with "Write with AI"), **Media** (square photo tiles on the light tile, "Main" tag, amber mark on a missing alt text, drop tile; the selected tile glows and its alt text and variant scope are edited under the grid), **Variants** (grid: size, SKU, price and compare-at as inline cells for the channel picked in a EU/US switch, stock with Low/Out pills, for-sale switch, default radio, row selection with the list's checkbox and glow), **Details** (attributes from the product type; a required empty one is amber "Required to publish", never red while in Draft), **Search listing** (live Google snippet; Edit opens URL handle, title and description with counters), **Metadata** (collapsed) | Everything is edited in place; nothing saves until the save bar |
| Right column | **Availability** per channel (expandable: visible/hidden, publish date in store time, show in lists, "n of 9 variants for sale" → jumps to the grid for that channel), **Organization** (type, primary and extra categories, collections incl. rule-based ones, brand, tags, tax class), **Inventory** summary, **Translations** status, **History** (incl. an MCP edit with its approver) | Stacks under the main column on narrow screens |
| Save bar | "Unsaved changes · n changes", Discard, Save ⌘S | Same inverse floating bar and accent glow as the list's bulk bar; appears only while something is changed. Edited cells get a faint accent tint |

Design decisions:

- **Save lives only in the save bar**, not also in the header (F07 §12.3 lists both); the header keeps the status action. One place to save, and it only shows when there is something to save.
- **Readiness is live:** fixing a field (care instructions, a missing US price, an alt text) removes its issue, its section dot and the amber field state immediately.
- Sections are **flat bordered panels on the panel grey**, no shadows; the page stays within two control rows like the list.
- Variant prices show **one channel at a time** (EU/US switch, amber dot on the channel with missing prices) instead of a column group per channel, so the grid fits the main column; wider grids scroll sideways inside the panel.

Not designed yet: variant detail page (§12.6), variant matrix generator (§12.4), change-type wizard (§12.5), media edit drawer and asset picker, AI assistant panel (§12.3.10), create mode (the page; the dialog and drawers are in §8), conflict banner (EC-01), phone layout.

## 8. Viewing, creating and editing: sheet, dialog or page

Normative in [F25 §12.8.1](../../features/F25-dashboard-shells.md). A row click opens a **read-only side sheet** with an **Edit** button; Edit opens a **centred dialog** with the form; Create is the same dialog, empty. Creating never opens a second, larger form and always returns to the list.

| Surface | Use | Entities |
|---|---|---|
| Sheet (shadcn `Sheet`, full height, right edge, slides in and out) | Details on row click, read-only, with Edit in its footer | Brand (md 560), tag (sm 420), category (md), collection (lg 800), warehouse, customer, channel |
| Dialog (shadcn `Dialog`, always centred) | Create and edit form. Modal 480 px; large about 1040 px for the collection rule builder | The same entities |
| Page | Own navigation, tables, builders | Product, order, draft order, journey builder, store setup |

Sheet widths: sm 420 · md 560 · lg 800 · xl 1040 (max 90 % of the viewport, full width under 1024 px).

**Dialog anatomy:** title; body with the fields (shadcn `Input`, `Checkbox`, `Select`, never native controls); footer with **Delete** at the bottom left (red border, red text) in edit mode, and on the right Cancel · Discard changes (edit, dirty) · Create or Save. Closing asks "Discard changes?" inline when there are edits.

**Toast after create:** bottom-right, 10 s, pauses on hover; "Brand 'Acme Sport' created" with a **View Acme Sport** link that opens its sheet. Edit save shows "Saved".

**Never leave the page** ([F25 §12.8.2](../../features/F25-dashboard-shells.md), FE-48b): whatever is missing while creating or editing (an attribute, a value, a brand) is added or managed in a dialog over the current page, and appears there, selected, with unsaved input kept. "Manage values" and similar actions are dialogs, never a new tab or another page.

**Create page** (product): the product editor of §7 in create mode, type fixed from the chooser dialog, save bar reading "Create".

Board `canvas/CreateDialogs.dc.html` is an early draft and does not show the sheet-then-dialog flow; the app and F25 §12.8.1 are the reference.

## 9. Files

| Path | What |
|---|---|
| `canvas/Main.dc.html` | Product list — light (24 sample products; tabs, search, selection, bulk bar work) |
| `canvas/MainDark.dc.html` | Same page, dark theme |
| `canvas/ProductsMedia.dc.html` | Product list with large photo thumbnails + grid view |
| `canvas/Journey.dc.html` | Automation journey builder (interactive: drag, connect, edit, simulate, publish) |
| `canvas/ProductEdit.dc.html` | Product editor (interactive: edit fields, prices, alt text; readiness check, save bar, channel availability) |
| `canvas/CreateDialogs.dc.html` | First draft of create forms as dialogs (superseded for brand, collection, category by §8; tag dialog still valid) |
| `canvas/Language.dc.html` | Design-language sheet: principles, neutrals, signals, page anatomy, states, badges, component mapping |
| `canvas/canvas.json` | Canvas layout index |
| `assets/*.png` | The three sneaker photos used in the photo mockup |
| `tokens.css` | Colour, sidebar, radius and glow tokens extracted from the mockups |

The `.dc.html` files are the canvas source format: they render inside the live canvas, not as standalone pages (they load the canvas runtime `support.js`, and images are referenced by canvas asset URLs). Asset URL → file: `/_blob/5c33631c…` = `court-low-grey.png`, `/_blob/d9caf1e4…` = `hi-top-patent-black-gold.png`, `/_blob/40e9de98…` = `knit-runner-white-red.png`. Sample data (store "Acme Store", user "Alex Kim", products and prices) is placeholder.

## 10. Open items

- **Not yet designed:** the product editor's sub-screens (see §7); loading (skeleton rows), empty-catalog and error states; phone layout of tables (card list vs horizontal scroll).
- **Decisions pending:** final accent colour; sidebar tone (dark vs tinted).
- **Handoff, when development starts:** turn `tokens.css` into the Tailwind/shadcn theme; build the products DataTable, filter chips and bulk bar once as reference components for all list pages (Orders, Customers, …).
