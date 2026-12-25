# Build tracking

`STATUS.md` says what is built, partly built and missing, per slice; every pull request updates the slices it changes. GitHub Issues mirror the slices for planning. The spec stays the source for what to build: each issue links to its slice row in `spec/features/*.md` and does not copy the acceptance criteria.

| Spec | GitHub |
|---|---|
| Milestone (M0–M5, v1.1) in `spec/91-delivery-plan.md` | Milestone |
| Track (T0-A, T1-B2, …) | Issue labelled `track`, parent of its slices |
| Build slice (F07.1, …) from a feature's §16 | Issue labelled `slice` and its feature (`F07`), sub-issue of its track |
| Slice "Depends on" | Blocked-by links, plus a checklist in the issue body |

## Files

- `STATUS.md`: what is built, partly built and not started per slice, what each missing item brings and waits for, and what hosting still needs. Edited by hand in the pull request that changes it.
- `tracks.yaml`: which milestone and track each slice belongs to, in build order. Edit this file to change the plan.
- `MAPPING.md`: generated from `tracks.yaml` for review. It lists every track and the dependencies that land later than the slice that needs them.
- `spec_slices.py`: reads the §16 tables out of the feature specs.
- `sync_issues.py`: checks the mapping and creates or updates the GitHub side.

## Commands

```bash
python3 tracking/sync_issues.py report
```

```bash
python3 tracking/sync_issues.py plan
```

```bash
python3 tracking/sync_issues.py plan --show F07.1
```

```bash
python3 tracking/sync_issues.py apply --only M0,M1 --project "Commerce build"
```

- `report` checks that every slice is in exactly one track and rewrites `MAPPING.md`.
- `plan` reads GitHub and says what `apply` would create or change. It writes nothing.
- `apply` creates labels, milestones, issues, sub-issue and blocked-by links, and with `--project` adds the issues to a GitHub Project with a `Feature` field. `--only` limits which milestones get issues. Labels and milestones are always all created.

`apply` can be run again at any time. It finds its issues by a hidden key in the body and brings titles, milestones, the generated part of the body and the links in line with the spec. Text written below the generated block, comments, assignees and the board status are kept. Run it again after changing the spec or `tracks.yaml`.

GitHub limits how fast issues can be created (about 500 an hour), so the full first run takes a couple of hours. If it stops, run it again and it continues where it left off.

The script runs as the repository owner's `gh` account (`andrey-agenthos`), or the account named with `--account`, whichever account is active in `gh`. Sign that account in once; `project` scope is needed for `--project`:

```bash
gh auth login --web --scopes project
```

`gh` makes the newly signed-in account active. To go back to your usual account for other work:

```bash
gh auth switch --user andrejkaurin
```

## Project views

The GitHub API cannot create project views, so set these up once in the project's web UI:

1. **Board**: layout Board, group by Status. In the Status field settings, add an `In review` option between In progress and Done.
2. **By milestone**: layout Table, filter `label:slice`, group by Milestone. Each group shows its done/total count.
3. **By feature**: layout Table, filter `label:slice`, group by Feature.
4. **Tracks**: layout Table, filter `label:track`, add the *Sub-issues progress* field and sort by Milestone.
5. **Ready**: layout Table, filter `label:slice is:open -is:blocked` to show slices whose dependencies are all closed. If your project doesn't support `is:blocked` yet, use the Tracks view and pick the next open slice in order.

## Working a slice

1. Pick an open slice from the Ready view, move it to In progress, and ask Claude to build it ("build F04.1").
2. The pull request says `Closes #<issue>`. Merging it closes the slice, and the track, milestone and board update.
3. A bug found later gets its own issue with the `bug` label and the feature label, not a slice reopen.
4. When building shows that the spec is wrong or missing something, open an issue labelled `spec-gap` and add a line to `spec/90-gaps-and-open-questions.md`.
