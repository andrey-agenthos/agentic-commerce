# Follow-ups

Work noticed while building slices that belongs on its own branch from `main`.

## BF: bug fixes

| Id | Area | What was seen | Plan |
|---|---|---|---|
| BF-1 | F10 inventory, `apps/api/test/inventory-availability-events.test.ts` | Timing flake. In the full check of `slice/F21.7-menus` (2026-12-15, tests with `--maxWorkers=3`), "publishes at once with debounce 0, and variant.low_stock on entering low stock" failed with `expected [] to have a length of 1 but got +0`: the `variant.low_stock` event was not there yet when the test read the outbox. The branch has no inventory changes; the file passed 3 of 3 runs alone. Not a security test. | Own branch from `main` after F30: wait for the event (poll the outbox with a deadline) instead of reading it once. |
