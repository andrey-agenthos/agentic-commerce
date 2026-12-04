"""Read the build slices (section 16) out of every feature spec.

Each feature doc ends with a "## 16. Build slices" table. The tables differ a
little between docs (some have a separate Name column, some put the name in
bold inside the Slice cell, F27 has an MVP column), so columns are matched by
header name rather than position.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path

SPEC_DIR = Path(__file__).resolve().parent.parent / "spec"
FEATURE_DIR = SPEC_DIR / "features"

SLICE_ID = re.compile(r"\bF\d{2}\.\d+[a-z]?\b")
FEATURE_ID = re.compile(r"\bF\d{2}\b(?!\.)")


@dataclass
class Slice:
    id: str  # "F07.1"
    feature: str  # "F07"
    name: str
    scope: str
    depends_raw: str
    done_when: str
    spec_file: str  # repo-relative path
    line: int  # 1-based line of the row in the spec file
    depends_on: list[str] = field(default_factory=list)  # slice ids only

    @property
    def number(self) -> int:
        return int(re.match(r"F\d{2}\.(\d+)", self.id).group(1))


@dataclass
class Feature:
    id: str  # "F07"
    title: str  # "Products & Variants"
    spec_file: str
    slices_line: int


def _cells(row: str) -> list[str]:
    # "\|" is a literal pipe inside a cell, not a column break.
    parts = re.split(r"(?<!\\)\|", row.strip().strip("|"))
    return [p.replace("\\|", "|").strip() for p in parts]


def _column(headers: list[str], *names: str) -> int | None:
    for i, h in enumerate(headers):
        if h.lower() in names:
            return i
    return None


def _clean(text: str) -> str:
    return text.replace("**", "").strip()


def load_features() -> tuple[list[Feature], list[Slice]]:
    features: list[Feature] = []
    slices: list[Slice] = []
    for path in sorted(FEATURE_DIR.glob("F*.md")):
        rel = str(path.relative_to(SPEC_DIR.parent))
        lines = path.read_text().split("\n")
        fid = path.name[:3]
        title = _clean(lines[0].lstrip("# "))
        title = re.sub(rf"^{fid}\s*[—–-]\s*", "", title)

        start = next(i for i, l in enumerate(lines) if l.startswith("## 16."))
        features.append(Feature(fid, title, rel, start + 1))

        headers: list[str] | None = None
        for i in range(start + 1, len(lines)):
            line = lines[i]
            if line.startswith("## "):
                break
            if not line.startswith("|"):
                continue
            cells = _cells(line)
            if headers is None:
                headers = [h.lower() for h in cells]
                continue
            if set(cells[0]) <= set("-: "):
                continue  # separator row
            m = re.match(r"\*\*(F\d{2}\.\d+[a-z]?)\s*(.*?)\*\*\s*(.*)", cells[0])
            if not m:
                continue
            sid = m.group(1)
            name = _clean(m.group(2) or m.group(3))

            i_name = _column(headers, "name")
            i_scope = _column(headers, "scope", "contents")
            i_dep = _column(headers, "depends on")
            i_done = _column(
                headers,
                "done when",
                "deliverable / done when",
                "deliverables / done when",
                "deliverables / acs",
                "deliverables",
                "acs",
            )
            if i_name is not None:
                name = _clean(cells[i_name])
            dep = cells[i_dep] if i_dep is not None else ""
            # Dependencies on a slice of the same or another module. A bare
            # module reference ("F09 picker") is kept in depends_raw only.
            deps = [d for d in dict.fromkeys(SLICE_ID.findall(dep)) if d != sid]
            slices.append(
                Slice(
                    id=sid,
                    feature=fid,
                    name=name,
                    scope=cells[i_scope] if i_scope is not None else "",
                    depends_raw=dep,
                    done_when=cells[i_done] if i_done is not None else "",
                    spec_file=rel,
                    line=i + 1,
                    depends_on=deps,
                )
            )
    return features, slices


if __name__ == "__main__":
    feats, sl = load_features()
    print(f"{len(feats)} features, {len(sl)} slices")
    for s in sl:
        print(f"{s.id:7} {s.name[:60]:60} deps={','.join(s.depends_on)}")
