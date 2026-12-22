#!/usr/bin/env python3
"""Generate GitHub issues, milestones and a project board from the spec.

  python3 tracking/sync_issues.py report            # check tracks.yaml, write MAPPING.md
  python3 tracking/sync_issues.py plan              # dry run: what apply would change (read-only)
  python3 tracking/sync_issues.py plan --show F07.1 # print one rendered issue
  python3 tracking/sync_issues.py apply [--only M0,M1] [--project "Commerce build"]

Sources: spec/features/*.md section 16 (slices) and tracking/tracks.yaml
(milestones and tracks). GitHub holds status only; scope and acceptance
criteria stay in the spec and the issues link to it.

apply is idempotent. Each generated issue carries a hidden key marker, and a
re-run updates titles, milestones, the generated part of the body, sub-issue
links and blocked-by links to match the spec. Text written outside the
generated block, comments, assignees and project status are left alone.
Uses the `gh` CLI, signed in as the repository owner (or --account), whichever
account is active in gh.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path

import yaml

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from spec_slices import Feature, Slice, load_features  # noqa: E402

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parent
TRACKS_FILE = HERE / "tracks.yaml"
MAPPING_FILE = HERE / "MAPPING.md"

BEGIN = "<!-- tracking:begin -->"
END = "<!-- tracking:end -->"
KEY_RE = re.compile(r"<!-- tracking:key=([^ ]+) -->")

LABEL_SLICE = ("slice", "0e8a16", "A build slice from spec section 16")
LABEL_TRACK = ("track", "5319e7", "A delivery-plan track; its sub-issues are the slices")
LABEL_EXTRA = [
    ("bug", "d73a4a", "Something is broken"),
    ("spec-gap", "fbca04", "The spec is missing, wrong or contradicts the code"),
]
FEATURE_COLOR = "1d76db"
WRITE_PAUSE = 1.0  # seconds between write calls (GitHub secondary rate limits)


# --------------------------------------------------------------------------
# Plan model
# --------------------------------------------------------------------------


@dataclass
class Item:
    key: str  # "F07.1", or "F04.19/1" for part 1 of a split slice
    slice: Slice
    part: int | None
    part_title: str | None
    milestone: str
    track: str
    needs: list[str] | None = None  # replaces the row's dependencies for this part

    @property
    def depends_on(self) -> list[str]:
        return self.slice.depends_on if self.needs is None else self.needs

    @property
    def title(self) -> str:
        name = re.sub(r"\s*\*\(v1\.1\)\*", "", self.slice.name)
        if self.part:
            return f"{self.slice.id} (part {self.part}) {self.part_title or name}"
        return f"{self.slice.id} {name}"


@dataclass
class Track:
    id: str
    title: str
    milestone: str
    notes: list[str]
    items: list[Item] = field(default_factory=list)

    @property
    def key(self) -> str:
        return self.id

    @property
    def issue_title(self) -> str:
        return f"{self.id} · {self.title}"


@dataclass
class Milestone:
    id: str
    title: str
    description: str
    tracks: list[Track] = field(default_factory=list)


@dataclass
class Plan:
    features: dict[str, Feature]
    slices: dict[str, Slice]
    milestones: list[Milestone]
    errors: list[str]
    warnings: list[tuple[str, str, str]]  # (item key, dependency, explanation)

    @property
    def tracks(self) -> list[Track]:
        return [t for m in self.milestones for t in m.tracks]

    @property
    def items(self) -> list[Item]:
        return [i for t in self.tracks for i in t.items]

    def items_for_slice(self, sid: str) -> list[Item]:
        return [i for i in self.items if i.slice.id == sid]

    def milestone_index(self, mid: str) -> int:
        return [m.id for m in self.milestones].index(mid)


def short_feature_name(f: Feature) -> str:
    name = re.split(r"[,:(]", f.title)[0].strip()
    return f"{f.id} {name}"


def build_plan() -> Plan:
    features, slices = load_features()
    by_id = {s.id: s for s in slices}
    data = yaml.safe_load(TRACKS_FILE.read_text())
    errors: list[str] = []
    milestones: list[Milestone] = []
    seen: dict[str, list[str]] = {}

    for m in data["milestones"]:
        ms = Milestone(m["id"], m["title"], " ".join(m.get("description", "").split()))
        for t in m["tracks"]:
            tr = Track(t["id"], t["title"], ms.id, t.get("notes", []))
            for entry in t["slices"]:
                if isinstance(entry, dict):
                    sid, part, ptitle = entry["slice"], entry.get("part"), entry.get("title")
                    needs = entry.get("needs")
                else:
                    sid, part, ptitle, needs = str(entry), None, None, None
                if sid not in by_id:
                    errors.append(f"{tr.id}: unknown slice {sid}")
                    continue
                for dep in needs or []:
                    if dep not in by_id:
                        errors.append(f"{tr.id}: {sid} needs unknown slice {dep}")
                key = f"{sid}/{part}" if part else sid
                seen.setdefault(sid, []).append(f"{tr.id}{f' part {part}' if part else ''}")
                tr.items.append(Item(key, by_id[sid], part, ptitle, ms.id, tr.id, needs))
            ms.tracks.append(tr)
        milestones.append(ms)

    for sid, where in seen.items():
        parts = [i for t in (tr for m in milestones for tr in m.tracks) for i in t.items if i.slice.id == sid]
        if len(where) > 1 and any(i.part is None for i in parts):
            errors.append(f"{sid} is listed more than once: {', '.join(where)}")
    for s in slices:
        if s.id not in seen:
            errors.append(f"{s.id} ({s.name}) is not in any track")
    track_ids = [t.id for m in milestones for t in m.tracks]
    for tid in {t for t in track_ids if track_ids.count(t) > 1}:
        errors.append(f"track id {tid} is used twice")

    plan = Plan({f.id: f for f in features}, by_id, milestones, errors, [])

    # Dependency checks: a dependency scheduled in a later milestone, or later
    # in the same track, means the slice is built against a stub.
    for t in plan.tracks:
        order = {i.key: n for n, i in enumerate(t.items)}
        for n, item in enumerate(t.items):
            for dep in item.depends_on:
                targets = plan.items_for_slice(dep)
                if not targets:
                    continue
                first = min(targets, key=lambda i: (plan.milestone_index(i.milestone), i.part or 0))
                if plan.milestone_index(first.milestone) > plan.milestone_index(item.milestone):
                    plan.warnings.append((item.key, dep, f"lands later, in {first.milestone} {first.track}"))
                elif first.track == t.id and order.get(first.key, -1) > n:
                    plan.warnings.append((item.key, dep, f"comes later in the same track ({t.id})"))
    return plan


# --------------------------------------------------------------------------
# Rendering
# --------------------------------------------------------------------------


def spec_url(repo: str, s: Slice) -> str:
    return f"https://github.com/{repo}/blob/main/{s.spec_file}#L{s.line}"


def render_slice_body(plan: Plan, item: Item, repo: str, numbers: dict[str, int]) -> str:
    s = item.slice
    ms = next(m for m in plan.milestones if m.id == item.milestone)
    tr = next(t for t in ms.tracks if t.id == item.track)
    lines = [
        f"**Spec:** [{s.feature} §16 · {s.id}]({spec_url(repo, s)}) (`{s.spec_file}`)",
        f"**Plan:** {ms.title} › {tr.issue_title}",
    ]
    if item.part:
        others = [i for i in plan.items_for_slice(s.id) if i.key != item.key]
        other = ", ".join(f"part {i.part} in {i.milestone}" for i in others)
        lines.append(f"**Split:** this is part {item.part} of {s.id}; {other}.")
    lines += ["", "### Scope", s.scope or "_See the spec._", "", "### Depends on"]
    deps = [d for d in item.depends_on if plan.items_for_slice(d)]
    if deps:
        for d in deps:
            target = min(plan.items_for_slice(d), key=lambda i: i.part or 0)
            ref = f"#{numbers[target.key]}" if target.key in numbers else "(issue not created yet)"
            lines.append(f"- [ ] {ref} {target.title} · {target.milestone}")
    if s.depends_raw and s.depends_raw not in ("–", "-", ""):
        lines.append(f"\nSpec says: {s.depends_raw}")
    elif not deps:
        lines.append("Nothing.")
    lines += [
        "",
        "### Done when",
        s.done_when or "_See the slice row and the module's acceptance criteria in the spec._",
        "",
        "Definition of done and build rules: `spec/91-delivery-plan.md` › Ground rules.",
    ]
    return "\n".join(lines)


def render_track_body(plan: Plan, track: Track, numbers: dict[str, int]) -> str:
    ms = next(m for m in plan.milestones if m.id == track.milestone)
    lines = [f"**Milestone:** {ms.title}", "", f"Slices in build order ({len(track.items)}):", ""]
    for n, i in enumerate(track.items, 1):
        ref = f"#{numbers[i.key]}" if i.key in numbers else ""
        lines.append(f"{n}. {ref} {i.title}".replace("  ", " "))
    if track.notes:
        lines += ["", "**Changes from `spec/91-delivery-plan.md`:**", ""]
        lines += [f"- {n}" for n in track.notes]
    return "\n".join(lines)


def wrap_generated(key: str, generated: str, existing_body: str | None) -> str:
    block = f"{BEGIN}\n<!-- tracking:key={key} -->\n{generated}\n{END}"
    if existing_body and BEGIN in existing_body and END in existing_body:
        before, rest = existing_body.split(BEGIN, 1)
        _, after = rest.split(END, 1)
        return f"{before}{block}{after}"
    if existing_body:
        return f"{block}\n\n{existing_body}"
    return block + "\n\n<!-- Notes below this line are kept when the issue is regenerated. -->\n"


def write_mapping(plan: Plan) -> None:
    out = [
        "# Slice mapping for issue tracking",
        "",
        "Generated by `python3 tracking/sync_issues.py report` from `tracking/tracks.yaml`"
        " and the build-slice tables in `spec/features/*.md`. Edit `tracks.yaml`, not this file.",
        "",
        "| Milestone | Tracks | Slice issues |",
        "|---|---|---|",
    ]
    for m in plan.milestones:
        out.append(f"| {m.title} | {len(m.tracks)} | {sum(len(t.items) for t in m.tracks)} |")
    out.append(f"| **Total** | **{len(plan.tracks)}** | **{len(plan.items)}** |")

    if plan.errors:
        out += ["", "## Errors", ""] + [f"- {e}" for e in plan.errors]

    for m in plan.milestones:
        out += ["", f"## {m.title}", "", m.description]
        for t in m.tracks:
            out += ["", f"### {t.issue_title} ({len(t.items)})", ""]
            out.append(" → ".join(f"`{i.key}` {i.title.split(' ', 1)[1]}" for i in t.items))
            if t.notes:
                out.append("")
                out += [f"> {n}  " for n in t.notes]

    out += [
        "",
        "## Dependencies that land later",
        "",
        "These slices depend on a slice scheduled after them. Per the contract-first rule they are built"
        " against the interface named in the spec with a stub, or the dependency should move earlier.",
        "",
        "| Slice | Depends on | Where the dependency lands |",
        "|---|---|---|",
    ]
    for key, dep, why in plan.warnings:
        out.append(f"| {key} | {dep} | {why} |")
    MAPPING_FILE.write_text("\n".join(out) + "\n")


# --------------------------------------------------------------------------
# GitHub access through the gh CLI
# --------------------------------------------------------------------------


NETWORK_ERRORS = (
    "timed out", "timeout", "connection reset", "connection refused", "eof",
    "tls handshake", "no such host", "http 502", "http 503", "http 504",
    "error connecting", "network is unreachable", "check your internet",
)


class NetworkError(RuntimeError):
    """The request may or may not have reached GitHub."""


class GH:
    def __init__(self, repo: str, dry: bool, account: str | None = None):
        self.repo = repo
        self.dry = dry
        self.writes = 0
        self.env = None
        if account:
            # Run every call as this account, whichever one is active in gh.
            p = subprocess.run(["gh", "auth", "token", "--user", account], capture_output=True, text=True)
            if p.returncode != 0 or not p.stdout.strip():
                sys.exit(
                    f"gh is not signed in as {account}. Sign in once with:\n"
                    "  gh auth login --web --scopes project\n"
                    "then switch the active account back if you like: gh auth switch"
                )
            self.env = {**os.environ, "GH_TOKEN": p.stdout.strip()}

    def _run(self, args: list[str], stdin: str | None = None, retry_network: bool = True) -> str:
        delay = 60
        for attempt in range(8):
            p = subprocess.run(["gh", *args], input=stdin, capture_output=True, text=True, env=self.env)
            if p.returncode == 0:
                return p.stdout
            err = p.stderr + p.stdout
            if "rate limit" in err.lower() and attempt < 5:
                print(f"  rate limited, waiting {delay}s", file=sys.stderr)
                time.sleep(delay)
                delay = min(delay * 2, 900)
                continue
            if any(n in err.lower() for n in NETWORK_ERRORS):
                if not retry_network:
                    raise NetworkError(err.strip())
                if attempt < 7:
                    print(f"  network error, retrying in {15 * (attempt + 1)}s: {err.strip()[:120]}", file=sys.stderr)
                    time.sleep(15 * (attempt + 1))
                    continue
            raise RuntimeError(f"gh {' '.join(args[:3])}… failed: {err.strip()}")
        raise RuntimeError("unreachable")

    def get(self, path: str, jq: str | None = None, paginate: bool = False) -> str:
        args = ["api", path]
        if paginate:
            args.append("--paginate")
        if jq:
            args += ["--jq", jq]
        return self._run(args)

    def write(self, method: str, path: str, payload: dict, retry_network: bool = True) -> dict:
        if self.dry:
            raise RuntimeError("write in dry run")
        out = self._run(["api", "-X", method, path, "--input", "-"], json.dumps(payload), retry_network)
        self.writes += 1
        time.sleep(WRITE_PAUSE)
        return json.loads(out) if out.strip() else {}

    def cli(self, *args: str) -> str:
        if self.dry:
            raise RuntimeError("write in dry run")
        out = self._run(list(args))
        self.writes += 1
        time.sleep(WRITE_PAUSE)
        return out

    def lines(self, path: str, jq: str) -> list[dict]:
        out = self.get(path, jq=f"{jq} | @json", paginate=True)
        return [json.loads(line) for line in out.splitlines() if line.strip()]


def default_repo() -> str:
    url = subprocess.run(
        ["git", "-C", str(REPO_ROOT), "remote", "get-url", "origin"], capture_output=True, text=True
    ).stdout.strip()
    m = re.search(r"[:/]([^/:]+)/([^/]+?)(?:\.git)?$", url)
    if not m:
        sys.exit(f"Cannot read owner/repo from origin ({url!r}); pass --repo owner/name")
    return f"{m.group(1)}/{m.group(2)}"


@dataclass
class Remote:
    labels: set[str]
    milestones: dict[str, int]  # title -> number
    issues: dict[str, dict]  # key -> issue


def read_remote(gh: GH) -> Remote:
    labels = {l["name"] for l in gh.lines(f"repos/{gh.repo}/labels?per_page=100", ".[] | {name}")}
    milestones = {
        m["title"]: m["number"]
        for m in gh.lines(f"repos/{gh.repo}/milestones?state=all&per_page=100", ".[] | {title, number}")
    }
    issues: dict[str, dict] = {}
    jq = (
        ".[] | select(.pull_request == null) | {number, id, title, body, html_url, state,"
        " milestone: .milestone.number, labels: [.labels[].name]}"
    )
    for i in gh.lines(f"repos/{gh.repo}/issues?state=all&per_page=100", jq):
        m = KEY_RE.search(i.get("body") or "")
        if m:
            issues[m.group(1)] = i
    return Remote(labels, milestones, issues)


# --------------------------------------------------------------------------
# Sync
# --------------------------------------------------------------------------


def wanted_labels(plan: Plan) -> list[tuple[str, str, str]]:
    labels = [LABEL_SLICE, LABEL_TRACK, *LABEL_EXTRA]
    for f in plan.features.values():
        labels.append((f.id, FEATURE_COLOR, f.title[:100]))
    return labels


def create_issue(gh: GH, key: str, payload: dict) -> dict:
    """Create an issue. A request that times out may still have created it,
    so look for it by its key before trying again, to avoid duplicates."""
    for attempt in range(4):
        try:
            return gh.write("POST", f"repos/{gh.repo}/issues", payload, retry_network=False)
        except NetworkError as e:
            print(f"  network error creating {key}, checking whether it was created: {str(e)[:120]}", file=sys.stderr)
            time.sleep(20 * (attempt + 1))
            jq = ".[] | select(.pull_request == null) | {number, id, title, body, html_url}"
            for i in gh.lines(f"repos/{gh.repo}/issues?state=all&sort=created&direction=desc&per_page=30", jq):
                m = KEY_RE.search(i.get("body") or "")
                if m and m.group(1) == key:
                    return i
    raise RuntimeError(f"could not create the issue for {key}")


def add_link(gh: GH, path: str, payload: dict) -> None:
    """Add a sub-issue or blocked-by link. After a retried request the link
    may already exist, which GitHub reports as an error; that is fine."""
    try:
        gh.write("POST", path, payload)
    except NetworkError:
        raise
    except RuntimeError as e:
        if not re.search(r"already|duplicate|exists", str(e), re.I):
            raise


def sync(plan: Plan, gh: GH, only: set[str] | None, project: str | None, show: str | None) -> None:
    remote = read_remote(gh)
    dry = gh.dry
    stats = {k: 0 for k in ("labels", "milestones", "create", "update", "sub-issue", "blocked-by")}

    def selected(milestone: str) -> bool:
        return only is None or milestone in only

    # Labels and milestones (all of them, so the board is complete from day one).
    for name, color, desc in wanted_labels(plan):
        if name not in remote.labels:
            stats["labels"] += 1
            if not dry:
                gh.write("POST", f"repos/{gh.repo}/labels", {"name": name, "color": color, "description": desc})
    for m in plan.milestones:
        if m.title not in remote.milestones:
            stats["milestones"] += 1
            if not dry:
                res = gh.write("POST", f"repos/{gh.repo}/milestones", {"title": m.title, "description": m.description})
                remote.milestones[m.title] = res["number"]
    ms_number = {m.id: remote.milestones.get(m.title) for m in plan.milestones}

    # Issues to manage: tracks and slices of the selected milestones.
    tracks = [t for t in plan.tracks if selected(t.milestone)]
    items = [i for t in tracks for i in t.items]
    numbers = {k: v["number"] for k, v in remote.issues.items()}
    ids = {k: v["id"] for k, v in remote.issues.items()}

    if show:
        target = next((i for i in plan.items if i.key == show), None)
        track = next((t for t in plan.tracks if t.key == show), None)
        if target:
            print(f"# {target.title}\n\n" + render_slice_body(plan, target, gh.repo, numbers))
        elif track:
            print(f"# {track.issue_title}\n\n" + render_track_body(plan, track, numbers))
        else:
            sys.exit(f"No slice or track {show}")
        return

    def labels_for(obj) -> list[str]:
        return ["track"] if isinstance(obj, Track) else ["slice", obj.slice.feature]

    def title_for(obj) -> str:
        return obj.issue_title if isinstance(obj, Track) else obj.title

    # Pass 1: create what is missing, with bodies that do not reference numbers yet.
    for obj in [*tracks, *items]:
        if obj.key in remote.issues:
            continue
        stats["create"] += 1
        if dry:
            continue
        body = (
            render_track_body(plan, obj, numbers)
            if isinstance(obj, Track)
            else render_slice_body(plan, obj, gh.repo, numbers)
        )
        payload = {
            "title": title_for(obj),
            "body": wrap_generated(obj.key, body, None),
            "labels": labels_for(obj),
            "milestone": ms_number[obj.milestone],
        }
        res = create_issue(gh, obj.key, payload)
        remote.issues[obj.key] = {**res, "milestone": ms_number[obj.milestone], "labels": labels_for(obj)}
        numbers[obj.key], ids[obj.key] = res["number"], res["id"]
        print(f"  created #{res['number']} {title_for(obj)}")

    # Pass 2: bring title, milestone, labels and the generated block up to date.
    for obj in [*tracks, *items]:
        issue = remote.issues.get(obj.key)
        if not issue:
            continue  # dry run: would have been created
        body = (
            render_track_body(plan, obj, numbers)
            if isinstance(obj, Track)
            else render_slice_body(plan, obj, gh.repo, numbers)
        )
        new_body = wrap_generated(obj.key, body, issue.get("body"))
        patch: dict = {}
        if issue.get("body") != new_body:
            patch["body"] = new_body
        if issue.get("title") != title_for(obj):
            patch["title"] = title_for(obj)
        if issue.get("milestone") != ms_number[obj.milestone]:
            patch["milestone"] = ms_number[obj.milestone]
        missing = [l for l in labels_for(obj) if l not in (issue.get("labels") or [])]
        if missing:
            patch["labels"] = sorted(set(issue.get("labels") or []) | set(missing))
        if patch:
            stats["update"] += 1
            if not dry:
                gh.write("PATCH", f"repos/{gh.repo}/issues/{issue['number']}", patch)

    # Pass 3: sub-issues (track → slices) and blocked-by links.
    if not dry:
        for t in tracks:
            parent = numbers[t.key]
            have = {
                s["number"]
                for s in gh.lines(f"repos/{gh.repo}/issues/{parent}/sub_issues?per_page=100", ".[] | {number}")
            }
            for i in t.items:
                if numbers[i.key] not in have:
                    add_link(
                        gh,
                        f"repos/{gh.repo}/issues/{parent}/sub_issues",
                        {"sub_issue_id": ids[i.key], "replace_parent": True},
                    )
                    stats["sub-issue"] += 1
        dependencies_api = True
        for i in items:
            deps = [min(plan.items_for_slice(d), key=lambda x: x.part or 0) for d in i.depends_on]
            deps = [d for d in deps if d.key in numbers]
            if not deps or not dependencies_api:
                continue
            path = f"repos/{gh.repo}/issues/{numbers[i.key]}/dependencies/blocked_by"
            try:
                have = {x["number"] for x in gh.lines(path, ".[] | {number}")}
            except RuntimeError as e:
                print(f"  issue dependencies API unavailable, skipping blocked-by links: {e}", file=sys.stderr)
                dependencies_api = False
                continue
            for d in deps:
                if numbers[d.key] not in have:
                    add_link(gh, path, {"issue_id": ids[d.key]})
                    stats["blocked-by"] += 1
    else:
        stats["sub-issue"] = sum(len(t.items) for t in tracks)
        stats["blocked-by"] = sum(len([d for d in i.depends_on if plan.items_for_slice(d)]) for i in items)

    if project and not dry:
        sync_project(plan, gh, project, [*tracks, *items], remote)

    verb = "Would" if dry else "Did"
    print(
        f"\n{verb}: create {stats['labels']} labels, {stats['milestones']} milestones, "
        f"{stats['create']} issues; update {stats['update']} issues; "
        f"{'check' if dry else 'add'} {stats['sub-issue']} sub-issue links and "
        f"{stats['blocked-by']} blocked-by links."
    )
    if dry:
        n = stats["create"] + stats["update"] + stats["labels"] + stats["milestones"]
        n += stats["sub-issue"] + stats["blocked-by"]
        print(
            f"About {n} write calls. GitHub allows roughly 500 content-creating requests an hour,"
            f" so expect about {max(1, round(n / 500))} hour(s); --only M0,M1 makes a smaller first run."
        )
        print("If GitHub rate-limits the run, it waits; if it stops, re-run apply and it continues.")
    else:
        print(f"{gh.writes} write calls.")


def sync_project(plan: Plan, gh: GH, title: str, objs: list, remote: Remote) -> None:
    owner = gh.repo.split("/")[0]
    projects = json.loads(gh._run(["project", "list", "--owner", owner, "--format", "json", "--limit", "100"]))
    proj = next((p for p in projects.get("projects", []) if p["title"] == title), None)
    if not proj:
        proj = json.loads(gh.cli("project", "create", "--owner", owner, "--title", title, "--format", "json"))
        gh.cli("project", "link", str(proj["number"]), "--owner", owner, "--repo", gh.repo)
        print(f"  created project {title} (#{proj['number']})")
    number, pid = str(proj["number"]), proj["id"]

    options = [short_feature_name(f) for f in plan.features.values()]
    fields = json.loads(gh._run(["project", "field-list", number, "--owner", owner, "--format", "json", "--limit", "100"]))
    feature = next((f for f in fields["fields"] if f["name"] == "Feature"), None)
    if not feature:
        gh.cli(
            "project", "field-create", number, "--owner", owner, "--name", "Feature",
            "--data-type", "SINGLE_SELECT", "--single-select-options", ",".join(options),
        )
        fields = json.loads(gh._run(["project", "field-list", number, "--owner", owner, "--format", "json", "--limit", "100"]))
        feature = next(f for f in fields["fields"] if f["name"] == "Feature")
    option_id = {o["name"].split(" ")[0]: o["id"] for o in feature.get("options", [])}

    existing = json.loads(gh._run(["project", "item-list", number, "--owner", owner, "--format", "json", "--limit", "3000"]))
    in_project = {
        it["content"].get("number"): it for it in existing.get("items", []) if it.get("content", {}).get("number")
    }
    for obj in objs:
        issue = remote.issues[obj.key]
        item = in_project.get(issue["number"])
        if not item:
            item = json.loads(gh.cli("project", "item-add", number, "--owner", owner, "--url", issue["html_url"], "--format", "json"))
        if isinstance(obj, Item) and not item.get("feature"):
            oid = option_id.get(obj.slice.feature)
            if oid:
                gh.cli(
                    "project", "item-edit", "--id", item["id"], "--project-id", pid,
                    "--field-id", feature["id"], "--single-select-option-id", oid,
                )
    print(f"  project {title} is up to date")


# --------------------------------------------------------------------------


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("command", choices=["report", "plan", "apply"])
    ap.add_argument("--repo", help="owner/name; default: the origin remote")
    ap.add_argument("--account", help="gh account to run as; default: the repository owner")
    ap.add_argument("--only", help="comma-separated milestone ids to create issues for, e.g. M0,M1")
    ap.add_argument("--project", help="also add the issues to this GitHub Project (created if missing)")
    ap.add_argument("--show", help="plan only: print the rendered issue for a slice key or track id")
    args = ap.parse_args()

    plan = build_plan()
    if args.command == "report":
        write_mapping(plan)
        print(f"{len(plan.items)} slice issues in {len(plan.tracks)} tracks, {len(plan.milestones)} milestones.")
        print(f"{len(plan.warnings)} dependencies land later than the slice that needs them.")
        for e in plan.errors:
            print(f"ERROR {e}")
        print(f"Wrote {MAPPING_FILE.relative_to(REPO_ROOT)}")
        sys.exit(1 if plan.errors else 0)

    if plan.errors:
        sys.exit("tracks.yaml has errors; run `report` first:\n" + "\n".join(plan.errors))
    repo = args.repo or default_repo()
    only = set(args.only.split(",")) if args.only else None
    if only and (unknown := only - {m.id for m in plan.milestones}):
        sys.exit(f"Unknown milestone(s): {', '.join(sorted(unknown))}")

    account = args.account or repo.split("/")[0]
    gh = GH(repo, dry=args.command == "plan", account=account)
    if args.command == "apply":
        perm = json.loads(gh.get(f"repos/{repo}", jq="{p: .permissions}"))["p"] or {}
        if not (perm.get("push") or perm.get("maintain") or perm.get("admin")):
            sys.exit(f"The gh account {account} cannot write to {repo}.")
    print(f"{'Dry run against' if gh.dry else 'Syncing'} {repo} as {account}")
    sync(plan, gh, only, args.project, args.show)


if __name__ == "__main__":
    main()
