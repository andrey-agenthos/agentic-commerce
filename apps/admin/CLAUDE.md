# apps/admin — the dashboards (org + store)

Vite SPA, React 19 with the React Compiler, TanStack Router and Query, Tailwind v4. **The rules are in `spec/05-frontend-conventions.md`; read it before your first change here.** The feature spec is `spec/features/F25-dashboard-shells.md`, the design tokens are in `spec/design/admin-ui/`.

## The five principles (05 §1)

1. **Machines enforce what they can.** `pnpm --filter @commerce/admin lint` (`--max-warnings 0`) is part of CI. A hook runs ESLint on every `.ts`/`.tsx` you edit here and returns the errors: fix them, do not disable them. A disable needs `-- <reason citing FE-xx>`.
2. **One owner per piece of state.** Server data → TanStack Query. URL state (filters, sort, tabs, anything shareable) → the router's search params. Form state → React Hook Form. Editor-local state → Zustand (only the stores listed in 04 §3). Everything else → component state. Never copy one owner's state into another.
3. **Render is pure.** Side effects go in event handlers, loaders, mutations, or an effect that synchronizes with something outside React. No effect to derive state, reset on a prop change (use `key`), or answer a click.
4. **The React Compiler memoizes.** No `useMemo`/`useCallback`/`memo` unless a measurement or a non-compiled library needs it, with a comment saying which.
5. **Features are vertical slices with one public surface.** `features/<resource>/index.ts` is the only thing another feature imports. `shared/` never imports from `features/`. Code moves to `shared/` when a second feature needs it.

## Layout (05 §3)

`src/app` shells, providers, router, error pages · `src/routes` thin TanStack file routes (search schema, loader, mount a page; no logic) · `src/features/<resource>/{api,hooks,components,pages,lib,index.ts}` · `src/shared` cross-feature hooks and components. `src/route-tree.gen.ts` is generated: `pnpm --filter @commerce/admin routes`.

## Always

- **No string literals in JSX or anywhere a user reads them.** Declare a message (`defineMessage` from `shared/i18n`, key `<namespace>.<name>`) and render it with `useT()`. `useT()` renders through the F26 runtime (`shared/i18n/runtime.ts`: catalogs from the manifest, ICU, pseudo-locales, overrides). Declarations still use the local `defineMessage` until each module moves to `@commerce/messages`; use `useFormat()` for numbers, money, dates and lists and `useNamespaces([...])` for a screen's route namespaces.
- **No `fetch`.** Data comes from `@commerce/api-client` through TanStack Query; loaders and components share the same `queryOptions` so the cache key is identical.
- **Every route has a pending and an error state** (router defaults in `src/app/router.ts`, or its own). A route that needs a permission calls `requirePermission` in `beforeLoad`, so a user without it gets the 403 page and nothing is fetched.
- Plain named function components, named exports only (route files export `Route`), file names in kebab-case, props typed with `type`.
- Styling with Tailwind utilities on the design tokens (`bg-panel`, `text-muted-fg`, `border-border`…); no raw hex colours.
- Forms (when they arrive): React Hook Form + `zodResolver` with the contract schema from `@commerce/contracts` (FE-60–FE-64).
- Tests: Vitest + Testing Library, query by role/label/text, drive with `user-event`, fake the API with a `fetch` stub or MSW. Acceptance criteria of the slice are tests.
