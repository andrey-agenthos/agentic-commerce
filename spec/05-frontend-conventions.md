# 05 — Frontend Conventions (React)

> **Status:** Decided 2026-12-04. **Normative** for `apps/admin`, `packages/ui`, `packages/sdk-storefront` (React parts), `apps/storefront` and `apps/hosted-checkout`. The stack these rules assume is in `04-tech-stack.md` §3.
>
> Legend as in 04: **Decided** · **Default** (assumed; change before the first slice uses it).
>
> Rule IDs (`FE-xx`) are stable so reviews, lint messages and agent briefs can cite them. A rule marked **[lint]** is enforced in CI (§9); the others are checked in review (§10).

---

## 1. Principles

1. **Machines enforce what they can.** A rule that can be linted is linted and fails CI. This document is mainly for the judgment calls a linter cannot make.
2. **Server state belongs to TanStack Query; URL state belongs to the router; form state belongs to React Hook Form; editor-local state belongs to Zustand; everything else is component state.** Each piece of state has exactly one owner and is never copied to another (04 §3).
3. **Render is pure.** Side effects happen in event handlers, route loaders, mutations, or (rarely) effects that synchronize with an external system.
4. **The React Compiler memoizes.** We write plain code and do not hand-optimize without a measurement.
5. **Features are vertical slices with one public surface.** A feature can change its internals without touching another feature.

---

## 2. Versions and build

| Item | Choice | Status |
|---|---|---|
| React | 19.x | Decided |
| React Compiler | `babel-plugin-react-compiler` through `@vitejs/plugin-react` and `@rolldown/plugin-babel` (admin, Vite 8: plugin-react 6 compiles through Rolldown's Babel plugin), built-in option in Next.js (storefront, hosted checkout) | Decided |
| TypeScript | `strict`, plus `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes` | Decided |
| ESLint | Flat config, shared preset `@commerce/config/eslint/react` in `packages/config` | Decided |
| Component tests | Vitest + Testing Library (`@testing-library/react`, `user-event`), jsdom | Default |
| Network mocking in tests | MSW, handlers generated from `packages/contracts` | Default |

---

## 3. `apps/admin` source layout

```
apps/admin/src/
  app/                    root providers, QueryClient, router instance, F25 shells (org, store), error/pending defaults
  routes/                 TanStack Router file routes: thin (search-param schema, loader, component import)
  features/
    products/             one folder per domain area, named after the resource (F07), not the F-number
      api/                queryOptions factories and mutation compositions over @commerce/api-client
      hooks/              behaviour hooks for this feature (useProductEditor, useVariantMatrix)
      components/         components used only by this feature
      pages/              the page components that routes/ mounts
      lib/                pure functions (no React): mappers, validators, calculations
      index.ts            the feature's ONLY public surface
    orders/ …
  shared/
    hooks/                cross-feature UI hooks not specific to the design system (useDebouncedValue, usePermission)
    components/           cross-feature composites built from packages/ui (EntityPicker, AuditTrail)
```

- **FE-01 [lint]** A feature imports another feature only through its `index.ts`. `shared/` never imports from `features/`. `packages/ui` never imports from `apps/*`.
- **FE-02** `index.ts` exports only what other features need (usually page components for routes, a few queryOptions, a picker component). Do not re-export everything.
- **FE-03** Route files in `routes/` stay thin: they declare `validateSearch` (Zod), `loader` (prefetch with the feature's queryOptions), `pendingComponent`/`errorComponent` if they differ from the defaults, and mount a page from `features/*/pages`. No business logic in route files.
- **FE-04** A folder is created when it has content. A feature with one component does not need `hooks/`, `lib/` or `api/`.
- **FE-05** Code moves to `shared/` only when a **second** feature needs it, and to `packages/ui` only when it is design-system level (no domain knowledge, no API calls).

---

## 4. Hooks

### 4.1 Kinds of hooks

| Kind | Lives in | Example | Rule |
|---|---|---|---|
| **Generated data hooks** | `@commerce/api-client` | `useGetProduct`, `useUpdateProduct`, `getProductQueryOptions` | Used as-is. Never hand-write a fetcher or a query key for an API operation. |
| **Query compositions** | `features/*/api/` | `productQueries.detail(id)`, `productQueries.list(search)` | `queryOptions` factories that add `select`, `staleTime` or dependent keys on top of the generated options. Shared by route loaders and components, so the cache key is identical in both. Only created when they add something; no wrapper per endpoint. |
| **Behaviour hooks** | `features/*/hooks/` | `useProductEditor(productId)` | Combine form, mutations, permissions and UI state for one screen or workflow. One responsibility each. |
| **Shared UI hooks** | `shared/hooks/`, `packages/ui` | `useDebouncedValue`, `useDisclosure` | No domain knowledge, no API calls in `packages/ui`. |
| **Store selectors** | next to the Zustand store | `useJourneyCanvas((s) => s.selectedNodeId)` | Always read through a selector (§4.4). |

### 4.2 Rules for every hook

- **FE-10 [lint]** Rules of Hooks: called at the top level, only from components or other hooks.
- **FE-11 [lint]** A function named `use…` must call at least one hook. A function that calls no hooks is a plain function in `lib/` and does not start with `use`.
- **FE-12** A hook never returns JSX. If it needs to render, it is a component.
- **FE-13** A hook with more than two parameters takes one options object. A hook that returns more than two values returns an object (named fields), not a tuple.
- **FE-14** Hook names describe what they give or do (`useProductEditor`, `useCanPublish`), not how they work (`useProductEffect`).
- **FE-15** A behaviour hook that coordinates several pieces of state is tested with `renderHook` (§8).

### 4.3 Effects

`useEffect` is for **synchronizing with a system outside React**: a DOM API, a WebSocket, a third-party widget, `document.title`. It is not for data flow inside React.

- **FE-20 [lint]** No `fetch`/API calls in effects or components; data comes from TanStack Query (loaders, `useSuspenseQuery`, `useQuery`) and writes go through mutations.
- **FE-21 [lint]** No setState called synchronously inside an effect body to compute derived values. Compute them during render.
- **FE-22** No effect to respond to a user event. Put the logic in the event handler (`onSubmit`, `onClick`), including follow-up navigation and toasts.
- **FE-23** No effect to reset state when a prop changes. Give the component a `key` instead (`<ProductEditor key={productId} />`).
- **FE-24** No effect to copy props or query data into state. Read them directly; for editable copies, the form owns them (§6).
- **FE-25** Subscriptions to external stores use `useSyncExternalStore` (or the library's own hook), not effect + setState.
- **FE-26** Every effect that subscribes, starts a timer or opens a connection returns a cleanup function.

### 4.4 State ownership

- **FE-30** Server data lives only in the TanStack Query cache. It is never copied into `useState`, Context or Zustand (04 §3).
- **FE-31** List filters, sorting, pagination, selected tabs and any state worth sharing as a link live in typed search params (`validateSearch`), not in `useState` (F25 list framework).
- **FE-32 [lint]** Zustand stores are read with a selector. Selecting several fields uses `useShallow`. Reading the whole store (`useStore()`) is an error.
- **FE-33** Zustand is used only for editor-local state listed in 04 §3 (journey canvas, F27 layout editor, command menu, unsaved-changes guard). Adding a new store needs a line in 04 §3.
- **FE-34** Context is for values that change rarely and are needed across the tree: the current shell, environment, permissions, UI locale. It never holds server data lists or values that change on every keystroke.

---

## 5. Components

- **FE-40 [lint]** Function components declared with `function Name(props: NameProps)`. Named exports only; no default exports (TanStack Router file routes export `Route`).
- **FE-41** One exported component per file; small private helpers in the same file are fine. File name = component name in kebab-case (`product-header.tsx`), as shadcn does.
- **FE-42 [lint]** Never define a component inside another component's body.
- **FE-43 [lint]** List items have a stable `key` from the data (`id`), never the array index.
- **FE-44** Props are typed with a `type`, not `interface`, and do not spread unknown props through except on thin wrappers of a DOM element or a `packages/ui` primitive.
- **FE-45** Prefer composition (`children`, slots) to configuration. More than two boolean props that change appearance → a `variant` prop with `cva`, as shadcn components do.
- **FE-46** Components may read data with the feature's queryOptions where they use it (Query dedupes the requests); they do not receive a `QueryClient`, call `fetch`, or hold server data in state.
- **FE-47** Every route has a pending and an error state: the router defaults from `app/`, or the route's own `pendingComponent`/`errorComponent`. Sections that load on their own use `Suspense` plus an error boundary from `packages/ui`.
- **FE-48 [lint]** Accessibility: use `packages/ui` (Radix) primitives for interactive elements; no `onClick` on non-interactive elements; every input has a label; images have `alt`.
- **FE-48a [lint]** **shadcn/ui on Radix first, native elements never for controls.** Every interactive control is a shadcn/ui component built on a Radix primitive, taken from `shared/ui` (admin) or `packages/ui` (shared): `Select` (never `<select>` or `<datalist>`), `Combobox` (Popover + Command, for searchable or large option lists), `Checkbox` (never `<input type="checkbox">`), `RadioGroup`, `Switch`, `Slider`, `Calendar` + `Popover` date picker (never `<input type="date|time|datetime-local">`), `Tabs`, `Dialog`/`Sheet`/`AlertDialog` (never `window.confirm`/`alert`), `DropdownMenu`, `Tooltip` (never a `title` attribute as the only hint), `Popover`, `Toggle`/`ToggleGroup`, `Progress`. Text-like inputs (`Input`, `Textarea`) and `Button` are also the shadcn components, not bare `<input>`/`<textarea>`/`<button>` with ad-hoc classes. Native elements stay only for non-control semantics (`<a>`, `<form>`, `<label>`, `<table>`, headings, lists) and for `<input type="file">` and hidden inputs, wrapped by a `shared/ui` component.
  - **If the shadcn/Radix component does not exist in `shared/ui` yet, add it there first** (`pnpm dlx shadcn@latest add <name>` or the equivalent, then style it on the tokens), then use it. Do not fall back to the native element "for now", and do not build a one-off lookalike inline.
  - A form field wraps these through the shadcn `Form`/`Field` primitives and `useController` (FE-62), so Radix controls work inside React Hook Form.
  - Enforced by `no-restricted-syntax` on `JSX` `<select>`, `<option>`, `<datalist>`, `<input type="checkbox|radio|range|date|time|datetime-local|color">` and on `window.confirm|alert|prompt` outside `shared/ui`/`packages/ui` (where the wrapper lives). An exception is an `eslint-disable-next-line … -- FE-48a: <reason>` (§11).
- **FE-48b** **The user never leaves the page to finish a task.** Whatever is missing while creating or editing something is added or managed in a `Dialog` over the current page, never by navigating and never in a new tab. The behaviour is normative in F25 §12.8.2 (BR-F25-56). In code:
  - The entity's form is one component, exported from its feature's `index.ts` and mounted by both its own surface and the dialog. A form that exists only inside a page is extracted first; no second, reduced copy of it.
  - The dialog has its own form and mutation. Its submit must not submit or reset the form underneath (React synthetic events bubble through portals: stop propagation of `submit`).
  - On success, invalidate the queries the page reads and set the field to the new id. The host form's other values and dirty state stay as they are.
  - In review, a `<Link>`, `href` or `target="_blank"` to another dashboard page inside a create or edit form is a defect when the user needs that page to complete the form.
- **FE-49 [lint]** No user-facing string literals in JSX; all text through F26 `t()` (BR-F26-02). All numbers, money, dates and units through the F26 formatting library (BR-F26-30).
- **FE-50** Styling with Tailwind utilities and the tokens in `spec/design/admin-ui/tokens.css`. No raw hex colors or arbitrary pixel values where a token exists; no inline `style` except for values computed at runtime (canvas positions, virtualized row offsets).

---

## 6. Forms

- **FE-60** Every form uses React Hook Form with `zodResolver` and the operation's Zod schema from `packages/contracts`. A form-only schema `extend`s or `pick`s the contract schema; it never redefines a field the contract already validates.
- **FE-61** Form values are never mirrored into `useState` or Zustand. Derived display values use `useWatch`.
- **FE-62** Field components (including the 14 F06 attribute editors) are controlled through `useController` and receive `name` + `control`, so they work inside any form.
- **FE-63** Submit handlers call the mutation, send `expected_version` and `Idempotency-Key` as required (BR-F25-50), map API field errors back with `setError`, and invalidate through the generated operation tags.
- **FE-64** The unsaved-changes guard (BR-F25-51) is driven by `formState.isDirty` and the router's blocker, from one shared hook; no form builds its own guard.

---

## 7. Performance

- **FE-70 [lint]** No `useMemo`, `useCallback` or `memo` by default; the React Compiler handles memoization. They are allowed only (a) where a measured profile shows a problem, or (b) where a non-compiled library requires a stable identity. Each use has a comment saying which.
- **FE-71** Identity-sensitive configuration for third-party libraries is defined at **module scope**, not in render: React Flow `nodeTypes`/`edgeTypes`, TanStack Table column definitions that do not depend on props, Tiptap extension lists.
- **FE-72** Lists that can exceed ~100 rows use TanStack Virtual (F25 list pages already do).
- **FE-73** Each top-level route is code-split (TanStack Router `autoCodeSplitting`). Heavy editors (React Flow, Tiptap, Recharts) load only on the routes that use them.
- **FE-74** A component the compiler skips (it reports why in the lint output) is fixed to follow the Rules of React rather than marked `"use no memo"`, unless the reason is a third-party library.

---

## 8. Testing

- **FE-80** Pure logic in `lib/` has unit tests.
- **FE-81** Behaviour hooks have `renderHook` tests with a fresh `QueryClient` wrapper and MSW handlers; they assert on what the hook returns and on the requests it sends, not on internal state.
- **FE-82** Component tests query by role, label or text (Testing Library priority), drive input with `user-event`, and never assert on class names or internal state. `data-testid` only when no accessible query exists.
- **FE-83** Each F-doc's acceptance criteria that involve the dashboard map to Playwright E2E tests (04 §7.4).

---

## 9. Enforcement: lint preset

`packages/config` exports one flat-config preset for React code. CI runs `eslint --max-warnings 0`, so a warning fails the build as an error would. The preset is set up in F25.1 (shell & routing, 91 track T0-C), the first slice that creates `apps/admin`, so every later React slice is linted from its first commit.

| Plugin | What it enforces | Rules |
|---|---|---|
| `eslint-plugin-react-hooks` (recommended preset, including the React Compiler rules) | Rules of Hooks, effect dependencies, render purity, setState in effects, ref access during render, mutation of props/state, components defined in render | FE-10, FE-21, FE-42, FE-74 |
| `@tanstack/eslint-plugin-query` | Query keys include every dependency (`exhaustive-deps`), stable `QueryClient`, no rest-destructuring of query results | FE-20, FE-30 |
| `@tanstack/eslint-plugin-router` | Route option order so type inference works (`create-route-property-order`) | FE-03 |
| `typescript-eslint` `strict-type-checked` | `no-floating-promises`, `no-misused-promises` (async handlers), `switch-exhaustiveness-check`, `consistent-type-imports` | FE-63 |
| `eslint-plugin-react`, `eslint-plugin-import-x` | `jsx-key`, `no-array-index-key`, `jsx-no-useless-fragment`, `function-component-definition`; `no-default-export` | FE-40, FE-43 |
| `eslint-plugin-jsx-a11y` (recommended) | Labels, alt text, interactive roles | FE-48 |
| `eslint-plugin-boundaries` plus `no-restricted-imports` | `shared` ↛ `features` (boundaries); feature → feature only via `index.ts` (a `**/features/*/**` import pattern is restricted; imports inside a feature are relative); `packages/ui` ↛ `apps` | FE-01 |
| F26 rules from `packages/messages` | No string literals in JSX, no manual formatting. Until F26.1 lands, the local rule `local/no-jsx-text-literals` in `packages/config` stands in for the first half | FE-49 |
| Local rules (`no-restricted-syntax`, `no-restricted-imports`, small custom rules in `packages/config`) | No `fetch` outside `api-client`; no importing `api-client` internals; whole-store Zustand reads; `use…` functions that call no hooks; `useMemo`/`useCallback`/`memo` without an explanatory comment | FE-11, FE-20, FE-32, FE-70 |
| `no-restricted-syntax` selectors in `packages/config` | Native form controls in JSX (`select`, `option`, `datalist`, `input` of type checkbox, radio, range, date, time, datetime-local, color) and `window.confirm`/`alert`/`prompt`; allowed only inside `shared/ui` and `packages/ui` | FE-48a |
| `@eslint-community/eslint-plugin-eslint-comments` | Every `eslint-disable` names the rule and gives a reason (`-- reason`) | §11 |

`eslint-plugin-react` 7.37 does not detect the React version under ESLint 10, so the preset pins `settings.react.version`; raise it with React. TypeScript `tsc --noEmit` runs in the same CI job. Next.js apps add `eslint-config-next` (core web vitals) on top of this preset.

---

## 10. Review checklist (what lint cannot see)

A reviewer (human or `/code-review`) checks, citing the rule ID:

1. Is every piece of state in its one owner (§1.2, FE-30, FE-31, FE-33, FE-34)?
2. Is there an effect that should be a handler, a `key`, or a value computed during render (FE-22–FE-24)?
3. Does each behaviour hook have one responsibility, and is it tested (FE-15)?
4. Does a new wrapper add something, or is it a wrapper for its own sake (§4.1, FE-04)?
5. Does a new `shared/` or `packages/ui` item really have a second user (FE-05)?
6. Do forms reuse the contract schema and the shared unsaved-changes guard (FE-60, FE-64)?
7. Is every route's pending and error state handled (FE-47)?
8. Is every dropdown, checkbox, radio, switch, date field and confirmation a shadcn/Radix component, and was a missing one added to `shared/ui` instead of falling back to a native element (FE-48a)?

---

## 11. Exceptions

- A one-off exception is an `eslint-disable-next-line <rule> -- <reason citing FE-xx>`. Reviewers reject disables without a reason.
- A recurring exception means the rule is wrong: change this document in the same PR, so the rule and the code stay in step.

---

## 12. Next.js apps (`apps/storefront`, `apps/hosted-checkout`)

Everything above applies to their client components, with these differences:

- **FE-90** Server Components by default. `"use client"` goes on the smallest interactive leaf (add-to-cart button, address form), not on a page or layout.
- **FE-91** Data is fetched on the server through `packages/sdk-storefront`, not through TanStack Query, unless a client component needs live refetching.
- **FE-92** Modules that hold secrets or call the Storefront API with server credentials import `server-only`, so a client import fails the build.
- **FE-93** Forms post through Server Actions validated with the same Zod schemas from `packages/contracts`; React Hook Form is used only where the client needs field-level interaction.
- **FE-94** The F26 formatting and message rules (FE-49) apply to storefront UI text owned by us (hosted checkout). The reference storefront follows them too, because merchants copy it.

---

## 13. How agents get these rules

Implementation slices are built by agents in parallel (91), so the rules must reach them without anyone relaying them:

1. **`apps/admin/CLAUDE.md`** (and one per Next.js app) states the five principles of §1 in a few lines and points to this file. It is created in F25.1 together with the lint preset.
2. **A PostToolUse hook** in the project's `.claude/settings.json` runs ESLint on each `.ts`/`.tsx` file an agent edits and returns the errors to it, so violations get fixed while the code is being written, not in CI.
3. **`/code-review`** runs on every frontend PR; it checks the CLAUDE.md rules and the §10 checklist.
4. **Slice briefs** for dashboard work cite the FE rules that matter most for the slice (for example FE-60–FE-64 for a form-heavy slice).
