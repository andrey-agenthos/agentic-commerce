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
| Sidebar | Store switcher (with environment badge, e.g. amber "Sandbox"), notifications, ⌘K search, grouped nav (General · Catalog · Content), Extensions, Configuration, user | Near-black `#0B0B0C` by default; "tinted" light-grey alternative. Active item = lighter tile + glowing accent dot |
| Row 1 — page header | Sidebar toggle, title + count, **status tabs** (All / Published / Draft / Scheduled / Archived with counts), Import, Export, primary action | No breadcrumb row; tabs act as saved views of the page |
| Row 2 — filter bar | Search (`/` shortcut), filter chips (active chip tinted with accent), "+ Filter", Save view, table/grid toggle, **Display** (columns + density) | Chips only for applied filters |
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
- **Neutrals (light):** background `#FFFFFF`, panel `#FAFAFA`, subtle `#F4F4F5`, border `#E4E4E7`, muted text `#71717A`, foreground `#09090B`, sidebar `#0B0B0C`.
- **Accent:** iris `#5B5BD6` (alternatives under evaluation: blue `#0090FF`, teal `#12A594`, red `#E5484D`). One accent drives every glow.
- **Radii:** 5 px (small), 8 px (controls), 12 px (cards, bulk bar).

## 5. Component mapping (shadcn/ui · Radix)

| UI part | Component |
|---|---|
| Products table | DataTable (TanStack Table) |
| Status tabs | Tabs |
| Filter chips | Popover + Command |
| Row selection | Checkbox |
| Row actions | DropdownMenu |
| Bulk bar | Toolbar |
| Navigation | Sidebar + Collapsible |
| Global search ⌘K | Command (cmdk) |

## 6. Files

| Path | What |
|---|---|
| `canvas/Main.dc.html` | Product list — light (24 sample products; tabs, search, selection, bulk bar work) |
| `canvas/MainDark.dc.html` | Same page, dark theme |
| `canvas/ProductsMedia.dc.html` | Product list with large photo thumbnails + grid view |
| `canvas/Language.dc.html` | Design-language sheet: principles, neutrals, signals, page anatomy, states, badges, component mapping |
| `canvas/canvas.json` | Canvas layout index |
| `assets/*.png` | The three sneaker photos used in the photo mockup |
| `tokens.css` | Colour, sidebar, radius and glow tokens extracted from the mockups |

The `.dc.html` files are the canvas source format: they render inside the live canvas, not as standalone pages (they load the canvas runtime `support.js`, and images are referenced by canvas asset URLs). Asset URL → file: `/_blob/5c33631c…` = `court-low-grey.png`, `/_blob/d9caf1e4…` = `hi-top-patent-black-gold.png`, `/_blob/40e9de98…` = `knit-runner-white-red.png`. Sample data (store "Acme Store", user "Alex Kim", products and prices) is placeholder.

## 7. Open items

- **Not yet designed:** product detail/edit page (forms, media gallery, variants table, save bar); loading (skeleton rows), empty-catalog and error states; phone layout of tables (card list vs horizontal scroll).
- **Decisions pending:** final accent colour; sidebar tone (dark vs tinted).
- **Handoff, when development starts:** turn `tokens.css` into the Tailwind/shadcn theme; build the products DataTable, filter chips and bulk bar once as reference components for all list pages (Orders, Customers, …).
