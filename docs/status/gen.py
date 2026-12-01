#!/usr/bin/env python3
"""Builds the miniplan status page. Usage: gen.py <template.html> <out.html>

The data block at the top is the only part that changes when a slice merges.
Everything is static SVG and CSS so the page passes the Postplan contract.
"""
import sys

REPO = "https://github.com/andysolomon/miniplan"
AS_OF = "2026-11-30"

# id, issue, title, short title, size, estimate in working days, state, adds, waits on
STORIES = [
    (1, 2, "Walking skeleton", "Walking skeleton", "M", 2, "In review",
     "An Effect v4 server in its own kind cluster, health checks, CI.", "nothing"),
    (2, 3, "Postgres and Garage, with persistence", "Postgres + Garage", "L", 4, "Waiting on PR #12",
     "The two stores on persistent volumes, the first migration, the storage boundary.", "#2"),
    (3, 4, "API Key auth", "API Key auth", "M", 2, "Later",
     "The Bootstrap Key, whoami, mint and revoke, and the end-to-end runner.", "#3"),
    (4, 5, "Check", "Check", "L", 4, "Later",
     "The HTML Policy and the check route.", "#4"),
    (5, 6, "Upload and serve a single-page Draft", "Upload and serve", "L", 4, "Later",
     "Upload, Versions, the Receipt, and serving bytes back unchanged.", "#5"),
    (6, 7, "Multi-page Drafts", "Multi-page Drafts", "M", 2, "Later",
     "Folder upload and Page serving.", "#6"),
    (7, 8, "Manage Drafts", "Manage Drafts", "M", 2, "Later",
     "List, Favorite, download, delete, disable.", "#6"),
    (8, 9, "Exit gate", "Exit gate", "M", 2, "Later",
     "The full end-to-end run from a clean checkout, and clean failures for deferred features.", "#7, #8"),
    (9, 10, "Register miniplan elsewhere", "Register ports", "S", 1, "Waiting on PR #12",
     "Rows in the platform catalog and the template port table. Needs a person.", "#2"),
]
# start day and length of each Gantt bar, by story id
GANTT = {1: (0, 2), 2: (2, 4), 3: (6, 2), 4: (8, 4), 5: (12, 4), 6: (16, 2), 7: (16, 2), 8: (18, 2), 9: (2, 1)}
GANTT_KIND = {1: "done", 2: "key", 9: "wait"}
# wave number -> story ids. A wave starts when every pull request of the wave before it is merged.
WAVES = {1: [1], 2: [2, 9], 3: [3], 4: [4], 5: [5], 6: [6, 7], 7: [8]}
WAVE_NOTE = {1: "IN REVIEW", 2: "NEXT"}
WAVE_OF = {sid: wave for wave, ids in WAVES.items() for sid in ids}


def esc(s):
    return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def elbow(points, r=8):
    """An orthogonal polyline with rounded corners."""
    d = [f"M{points[0][0]} {points[0][1]}"]
    for i in range(1, len(points) - 1):
        (ax, ay), (px, py), (bx, by) = points[i - 1], points[i], points[i + 1]
        la = abs(px - ax) + abs(py - ay)
        lb = abs(bx - px) + abs(by - py)
        rr = min(r, la / 2, lb / 2)
        ux, uy = (px - ax) / la, (py - ay) / la
        vx, vy = (bx - px) / lb, (by - py) / lb
        d.append(f"L{px - ux * rr:g} {py - uy * rr:g} Q{px} {py} {px + vx * rr:g} {py + vy * rr:g}")
    d.append(f"L{points[-1][0]} {points[-1][1]}")
    return " ".join(d)


# ---------------------------------------------------------------- kanban
def kanban():
    colw, gap = 158, 16
    cols = [
        ("Merged", "0", []),
        ("In review", "1", [("Walking skeleton", "W-000001 · PR #12", "key")]),
        ("Waiting on #12", "2", [("Postgres + Garage", "W-000002 · #3", "opt"),
                                 ("Register ports", "W-000009 · HITL", "opt")]),
        ("Later", "6", [("API Key auth", "W-000003 · #4", ""),
                        ("Check", "W-000004 · #5", ""),
                        ("Upload and serve", "W-000005 · #6", ""),
                        ("+3 more", "W-000006 to 08", "")]),
    ]
    out = []
    height = 44 + 4 * 56 + 3 * 12 + 12
    for i, (name, n, cards) in enumerate(cols):
        x = i * (colw + gap)
        out.append(f'<rect class="kb-col" x="{x}" y="0" width="{colw}" height="{height}" rx="6"/>')
        out.append(f'<text class="name" x="{x + 8}" y="22">{esc(name)}</text>')
        out.append(f'<rect class="kb-chip" x="{x + colw - 36}" y="8" width="28" height="18" rx="2"/>')
        out.append(f'<text class="lab" x="{x + colw - 22}" y="21" text-anchor="middle">{n}</text>')
        out.append(f'<line class="rule" x1="{x}" y1="34" x2="{x + colw}" y2="34"/>')
        if not cards:
            out.append(f'<text class="subl" x="{x + 8}" y="66">none yet</text>')
            out.append(f'<text class="subl" x="{x + 8}" y="84">0 of 9 slices</text>')
        for j, (title, sub, kind) in enumerate(cards):
            y = 44 + j * 68
            out.append(f'<rect class="box {kind}" x="{x + 8}" y="{y}" width="{colw - 16}" height="56" rx="6"/>')
            out.append(f'<text class="name" x="{x + 18}" y="{y + 24}">{esc(title)}</text>')
            out.append(f'<text class="subl" x="{x + 18}" y="{y + 42}">{esc(sub)}</text>')
    ly = height + 12
    out.append(f'<line class="rule" x1="0" y1="{ly}" x2="680" y2="{ly}"/>')
    ty = ly + 20
    out.append(f'<rect class="box key" x="0" y="{ty - 10}" width="16" height="12" rx="2"/><text class="legend" x="22" y="{ty}">BUILT, IN REVIEW</text>')
    out.append(f'<rect class="box opt" x="168" y="{ty - 10}" width="16" height="12" rx="2"/><text class="legend" x="190" y="{ty}">CAN START WHEN #12 MERGES</text>')
    out.append(f'<rect class="box" x="400" y="{ty - 10}" width="16" height="12" rx="2"/><text class="legend" x="422" y="{ty}">WAITS ON AN EARLIER SLICE</text>')
    vb = ty + 12
    return f'''<div class="dd-wrap">
      <svg class="dd" viewBox="0 0 680 {vb}" role="img" aria-labelledby="kb-title kb-desc">
        <title id="kb-title">The nine slices by state on {AS_OF}</title>
        <desc id="kb-desc">Nothing is merged. Slice 1, the walking skeleton, is built and in review as pull request 12. Slices 2 and 9 can start when it merges. The other six wait on earlier slices.</desc>
        {"".join(out)}
      </svg>
    </div>'''


# ---------------------------------------------------------------- gantt
def gantt():
    x0, pitch, row, head, gap = 196, 24, 32, 20, 4
    top = 32
    by_id = {st[0]: st for st in STORIES}
    body, y = [], top
    for wave, ids in WAVES.items():
        zone_h = head + len(ids) * row
        body.append(f'<rect class="gt-zone" x="0" y="{y}" width="680" height="{zone_h}" rx="4"/>')
        note = WAVE_NOTE.get(wave)
        label = f"WAVE {wave}" + (f" · {note}" if note else "")
        body.append(f'<text class="lab" x="8" y="{y + 14}">{label}</text>')
        for i, sid in enumerate(ids):
            ry = y + head + i * row
            _, issue, title, short, size, est, state, adds, waits = by_id[sid]
            start_day, length = GANTT[sid]
            kind = GANTT_KIND.get(sid, "")
            body.append(f'<text class="name" x="8" y="{ry + 19}">{sid} · {esc(short)}</text>')
            bx, bw = x0 + start_day * pitch, length * pitch
            body.append(f'<rect class="gt-bar {kind}" x="{bx}" y="{ry + 4}" width="{bw}" height="20" rx="4"/>')
            body.append(f'<text class="gt-val" x="{bx + bw / 2:g}" y="{ry + 18}" text-anchor="middle">{length}d</text>')
        y += zone_h + gap
    bottom = y - gap
    out = []
    # zones first, then the grid over them, then the rows
    zones = [b for b in body if 'class="gt-zone"' in b]
    rest = [b for b in body if 'class="gt-zone"' not in b]
    out += zones
    for d in range(0, 21, 4):
        x = x0 + d * pitch
        out.append(f'<line class="gt-grid" x1="{x}" y1="28" x2="{x}" y2="{bottom}"/>')
        anchor = "end" if d == 20 else "middle"
        out.append(f'<text class="lab" x="{x}" y="18" text-anchor="{anchor}">{"DAY " if d == 0 else ""}{d}</text>')
    out.append('<line class="rule" x1="0" y1="28" x2="680" y2="28"/>')
    out += rest
    nowx = x0 + 2 * pitch
    out.append(f'<line class="gt-now" x1="{nowx}" y1="28" x2="{nowx}" y2="{bottom}"/>')
    ly = bottom + 12
    out.append(f'<line class="rule" x1="0" y1="{ly}" x2="680" y2="{ly}"/>')
    ty = ly + 20
    out.append(f'<rect class="gt-bar done" x="0" y="{ty - 10}" width="16" height="12" rx="2"/><text class="legend" x="22" y="{ty}">BUILT</text>')
    out.append(f'<rect class="gt-bar key" x="80" y="{ty - 10}" width="16" height="12" rx="2"/><text class="legend" x="102" y="{ty}">NEXT</text>')
    out.append(f'<rect class="gt-bar" x="156" y="{ty - 10}" width="16" height="12" rx="2"/><text class="legend" x="178" y="{ty}">LATER</text>')
    out.append(f'<rect class="gt-bar wait" x="236" y="{ty - 10}" width="16" height="12" rx="2"/><text class="legend" x="258" y="{ty}">NEEDS A PERSON</text>')
    out.append(f'<line class="gt-now" x1="388" y1="{ty - 10}" x2="388" y2="{ty + 2}"/><text class="legend" x="396" y="{ty}">BUILT UP TO HERE</text>')
    vb = ty + 12
    return f'''<div class="dd-wrap">
      <svg class="dd" viewBox="0 0 680 {vb}" role="img" aria-labelledby="gt-title gt-desc">
        <title id="gt-title">The nine stories in seven waves, in estimated working days</title>
        <desc id="gt-desc">Wave 1 is story 1, days 0 to 2, built and in review. Wave 2 is story 2 for four days and story 9 for one day, side by side; it is next. Waves 3, 4 and 5 hold stories 3, 4 and 5, one after another. Wave 6 holds stories 6 and 7 side by side. Wave 7 is story 8 and ends at day 20.</desc>
        {"".join(out)}
      </svg>
    </div>'''


# ---------------------------------------------------------------- BPMN
def bpmn(prefix, after):
    lanes = [8, 88, 160, 232, 304]          # lane tops, last value is the bottom
    cy = [56, 124, 196, 268]                 # lane centres
    colx = [100, 220, None, 404, 524]        # task left edges; the gateway sits between col 2 and col 4
    w, h = 104, 48
    tip = f"url(#{prefix}-tip)"
    tipk = f"url(#{prefix}-tip-key)"
    hand = "wire key" if after else "wire"
    handtip = tipk if after else tip
    svc = "svc" if after else "ext"
    store = "store" if after else "ext"
    lane_names = (["AGENT", "POSTPLAN CLI", "MINIPLAN SERVER · KIND", "POSTGRES + GARAGE · KIND"] if after
                  else ["AGENT", "POSTPLAN CLI", "POSTPLAN.DEV · HOSTED", "ITS POSTGRES + BUCKET"])
    out = []
    # lane frame
    out.append(f'<rect class="bp-pool" x="0" y="{lanes[0]}" width="680" height="{lanes[-1] - lanes[0]}" rx="6"/>')
    for y in lanes[1:-1]:
        out.append(f'<line class="rule" x1="0" y1="{y}" x2="680" y2="{y}"/>')
    # wires first
    wires = [
        ("wire", tip, [(89, cy[0]), (colx[0], cy[0])]),                                        # start -> write
        ("wire", tip, [(colx[0] + w, cy[0]), (212, cy[0]), (212, cy[1]), (colx[1], cy[1])]),   # write -> check
        (hand, handtip, [(colx[1] + w / 2, cy[1] + h / 2), (colx[1] + w / 2, cy[2] - h / 2)]), # check -> policy
        ("wire", tip, [(colx[1] + w, cy[2]), (348, cy[2])]),                                   # policy -> gateway
        ("wire", tip, [(364, cy[2] - 16), (364, 18), (colx[0] + w / 2, 18), (colx[0] + w / 2, cy[0] - h / 2)]),  # issues -> write
        ("wire", tip, [(380, cy[2]), (392, cy[2]), (392, cy[1]), (colx[3], cy[1])]),           # ready -> upload
        (hand, handtip, [(colx[3] + w / 2, cy[1] + h / 2), (colx[3] + w / 2, cy[2] - h / 2)]), # upload -> store version
        ("wire opt", tip, [(colx[3] + w / 2, cy[2] + h / 2), (colx[3] + w / 2, cy[3] - h / 2)]),            # -> postgres
        ("wire opt", tip, [(colx[3] + w, cy[2] + 12), (colx[4] + w / 2 + 16, cy[2] + 12), (colx[4] + w / 2 + 16, cy[3] - h / 2)]),  # -> bucket
        ("wire", tip, [(colx[3] + w, cy[2] - 12), (colx[4] + w / 2 - 16, cy[2] - 12), (colx[4] + w / 2 - 16, cy[0] + h / 2)]),      # receipt -> open
        ("wire", tip, [(colx[4] + w, cy[0]), (649, cy[0])]),                                   # open -> end
    ]
    for cls, marker, pts in wires:
        out.append(f'<path class="{cls}" d="{elbow(pts)}" marker-end="{marker}"/>')
    # lane labels and branch labels
    for name, y in zip(lane_names, lanes):
        out.append(f'<text class="lab" x="8" y="{y + 16}">{name}</text>')
    labels = [
        (372, cy[0] + 4, "ISSUES"),
        (400, cy[1] + h / 2 + 16, "READY"),
        (colx[4] + w / 2 - 8, cy[1] + 4, "RECEIPT"),
        (colx[1] + w / 2 + 8, cy[1] + h / 2 + 16, "LOCAL :4210" if after else "HTTPS"),
        (colx[3] + w / 2 + 8, cy[1] + h / 2 + 16, "LOCAL :4210" if after else "HTTPS"),
    ]
    for x, y, text in labels:
        wpx = len(text) * 7 + 6
        out.append(f'<rect class="mask" x="{x - 3:g}" y="{y - 10:g}" width="{wpx}" height="14"/>')
        out.append(f'<text class="lab" x="{x:g}" y="{y:g}">{text}</text>')
    # events
    out.append(f'<circle class="bp-ev" cx="80" cy="{cy[0]}" r="9"/>')
    out.append(f'<circle class="bp-ev bp-end" cx="660" cy="{cy[0]}" r="9"/>')

    def task(col, lane, name, sub, cls):
        x, y = colx[col], cy[lane] - h / 2
        mid = x + w / 2
        return (f'<rect class="box {cls}" x="{x}" y="{y:g}" width="{w}" height="{h}" rx="6"/>'
                f'<text class="name" x="{mid:g}" y="{y + 20:g}" text-anchor="middle">{esc(name)}</text>'
                f'<text class="subl" x="{mid:g}" y="{y + 37:g}" text-anchor="middle">{esc(sub)}</text>')

    def data_store(col, lane, name, sub):
        x, y = colx[col], cy[lane] - h / 2
        mid = x + w / 2
        body = f'M{x} {y + 6:g} a{w / 2:g} 6 0 0 1 {w} 0 v{h - 12} a{w / 2:g} 6 0 0 1 -{w} 0 z'
        lid = f'M{x} {y + 6:g} a{w / 2:g} 6 0 0 0 {w} 0'
        return (f'<path class="box {store}" d="{body}"/><path class="bp-lid {store}" d="{lid}"/>'
                f'<text class="name" x="{mid:g}" y="{y + 28:g}" text-anchor="middle">{esc(name)}</text>'
                f'<text class="subl" x="{mid:g}" y="{y + 42:g}" text-anchor="middle">{esc(sub)}</text>')

    out.append(task(0, 0, "Write page", "the agent", ""))
    out.append(task(1, 1, "check", "no publish", ""))
    out.append(task(1, 2, "Run Policy", "issue #5" if after else "theirs", svc))
    out.append(f'<path class="box {svc}" d="M364 {cy[2] - 16} L380 {cy[2]} L364 {cy[2] + 16} L348 {cy[2]} z"/>')
    out.append(f'<path class="bp-x" d="M359 {cy[2] - 5} L369 {cy[2] + 5} M369 {cy[2] - 5} L359 {cy[2] + 5}"/>')
    out.append(task(3, 1, "upload", "sends Pages", ""))
    out.append(task(3, 2, "Store Version", "issue #6" if after else "theirs", svc))
    out.append(data_store(3, 3, "Postgres", "issue #3" if after else "rows"))
    out.append(data_store(4, 3, "Garage" if after else "Bucket", "issue #3" if after else "HTML bytes"))
    out.append(task(4, 0, "Open the URL", "same bytes", ""))
    # legend
    ly = lanes[-1] + 12
    out.append(f'<line class="rule" x1="0" y1="{ly}" x2="680" y2="{ly}"/>')
    ty = ly + 20
    out.append(f'<circle class="bp-ev" cx="7" cy="{ty - 4}" r="6"/><text class="legend" x="20" y="{ty}">START</text>')
    out.append(f'<circle class="bp-ev bp-end" cx="78" cy="{ty - 4}" r="6"/><text class="legend" x="91" y="{ty}">END</text>')
    out.append(f'<path class="box" d="M136 {ty - 12} L144 {ty - 4} L136 {ty + 4} L128 {ty - 4} z"/><text class="legend" x="150" y="{ty}">EITHER-OR</text>')
    out.append(f'<path class="wire opt" d="M224 {ty - 4} H252"/><text class="legend" x="258" y="{ty}">WRITES DATA</text>')
    if after:
        out.append(f'<path class="wire key" d="M350 {ty - 4} H378"/><text class="legend" x="384" y="{ty}">NOW GOES TO OUR CLUSTER</text>')
    else:
        out.append(f'<rect class="box ext" x="350" y="{ty - 10}" width="16" height="12" rx="2"/><text class="legend" x="372" y="{ty}">RUNS OUTSIDE OUR SYSTEM</text>')
    vb = ty + 12
    title = ("Publishing a Draft after miniplan v1" if after else "Publishing a Draft today, through hosted Postplan")
    desc = ("The agent writes a page. The Postplan CLI checks it against the miniplan server on local port 4210, which runs the HTML Policy. "
            "With Issues the agent fixes the page. When it is ready the CLI uploads it, the miniplan server stores the Version in Postgres and Garage inside the kind cluster, "
            "and returns a Receipt. The agent opens the URL and gets the same bytes."
            if after else
            "The agent writes a page. The Postplan CLI checks it against postplan.dev over HTTPS, which runs the HTML Policy. "
            "With Issues the agent fixes the page. When it is ready the CLI uploads it, postplan.dev stores the Version in its own Postgres and bucket, "
            "and returns a Receipt. The agent opens the URL and gets the same bytes.")
    return f'''<div class="dd-wrap">
      <svg class="dd" viewBox="0 0 680 {vb}" role="img" aria-labelledby="{prefix}-title {prefix}-desc">
        <title id="{prefix}-title">{title}</title>
        <desc id="{prefix}-desc">{desc}</desc>
        <defs>
          <marker id="{prefix}-tip" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path class="tip" d="M0,0 L10,5 L0,10 z"/></marker>
          <marker id="{prefix}-tip-key" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path class="tip key" d="M0,0 L10,5 L0,10 z"/></marker>
        </defs>
        {"".join(out)}
      </svg>
    </div>'''


# ---------------------------------------------------------------- table
def table():
    rows = []
    for sid, issue, title, short, size, est, state, adds, waits in STORIES:
        rows.append(
            f'<tr><td><a href="{REPO}/issues/{issue}" target="_blank" rel="noopener noreferrer">W-00000{sid}</a> {esc(title)}</td>'
            f'<td data-label="wave">{WAVE_OF[sid]}</td>'
            f'<td data-label="state">{esc(state)}</td>'
            f'<td data-label="adds">{esc(adds)}</td>'
            f'<td data-label="waits on">{esc(waits)}</td>'
            f'<td data-label="size">{size}, {est}d</td></tr>')
    return ('<div class="wide"><table class="stack-sm">'
            '<tr><th>story</th><th>wave</th><th>state</th><th>adds</th><th>waits on</th><th>size</th></tr>'
            + "".join(rows) + '</table></div>')


CSS = """
/* component: diagram */
.dd-wrap{width:100%;overflow-x:auto}
.dd{width:100%;min-width:680px;height:auto;display:block}
.dd .box{fill:var(--surface);stroke:var(--line);stroke-width:1}
.dd .box.key{fill:color-mix(in srgb,var(--hi) 10%,var(--surface));stroke:var(--hi);stroke-width:1.5}
.dd .box.svc{stroke:var(--fg)}
.dd .box.store{fill:color-mix(in srgb,var(--fg) 5%,transparent);stroke:var(--dim)}
.dd .box.ext{fill:color-mix(in srgb,var(--fg) 3%,transparent);stroke:var(--dim);stroke-dasharray:2 3}
.dd .box.opt{fill:color-mix(in srgb,var(--fg) 3%,transparent);stroke:var(--dim);stroke-dasharray:5 4}
.dd .name{fill:var(--fg);font-family:var(--sans);font-size:13px;font-weight:600}
.dd .subl{fill:var(--dim);font-family:var(--mono);font-size:11px}
.dd .wire{fill:none;stroke:var(--dim);stroke-width:1.5}
.dd .wire.key{stroke:var(--hi)}
.dd .wire.opt{stroke-dasharray:5 4}
.dd .tip{fill:var(--dim)} .dd .tip.key{fill:var(--hi)}
.dd .mask{fill:var(--paper)}
.dd .lab{fill:var(--dim);font-family:var(--mono);font-size:10px;letter-spacing:.06em}
.dd .rule{stroke:var(--line);stroke-width:1}
.dd .legend{fill:var(--dim);font-family:var(--mono);font-size:10px}
@media print{.dd-wrap{overflow-x:visible}.dd{min-width:0}}
/* kanban: a column tint and a count chip */
.dd .kb-col{fill:color-mix(in srgb,var(--fg) 3%,transparent)}
.dd .kb-chip{fill:none;stroke:var(--dim);stroke-width:1}
/* gantt: bars by state, day gridlines, the built-up-to-here line */
.dd .gt-zone{fill:color-mix(in srgb,var(--fg) 3%,transparent);stroke:var(--line);stroke-width:1}
.dd .gt-grid{stroke:var(--line);stroke-width:1}
.dd .gt-bar{fill:color-mix(in srgb,var(--fg) 6%,transparent);stroke:var(--dim);stroke-width:1}
.dd .gt-bar.done{fill:color-mix(in srgb,var(--fg) 22%,transparent);stroke:var(--fg)}
.dd .gt-bar.key{fill:color-mix(in srgb,var(--hi) 14%,var(--surface));stroke:var(--hi);stroke-width:1.5}
.dd .gt-bar.wait{stroke-dasharray:5 4}
.dd .gt-val{fill:var(--fg);font-family:var(--mono);font-size:10px}
.dd .gt-now{stroke:var(--fg);stroke-width:1.5;stroke-dasharray:3 3}
/* BPMN: the pool frame, start and end events, the either-or mark, a data store's lid */
.dd .bp-pool{fill:none;stroke:var(--line);stroke-width:1}
.dd .bp-ev{fill:var(--surface);stroke:var(--fg);stroke-width:1.5}
.dd .bp-ev.bp-end{stroke-width:4}
.dd .bp-x{fill:none;stroke:var(--fg);stroke-width:1.5}
.dd .bp-lid{fill:none;stroke:var(--dim);stroke-width:1}
.dd .bp-lid.ext{stroke-dasharray:2 3}
.gate{list-style:none;margin:0;padding:0;border-top:1px solid var(--line)}
.gate li{border-bottom:1px solid var(--line);padding:10px 0;display:grid;grid-template-columns:minmax(0,220px) minmax(0,1fr);gap:4px 16px}
@media (max-width:560px){.gate li{grid-template-columns:minmax(0,1fr)}}
"""


def main():
    template, out_path = sys.argv[1], sys.argv[2]
    src = open(template, encoding="utf-8").read()
    head, rest = src.split("<main>", 1)
    head = head.replace("<title>Two To Four Words</title>", "<title>Miniplan Status</title>")
    head = head.replace("</style>", CSS + "</style>")
    body = f"""<main>
  <!-- figure-plan
  claim: one slice is built and in review, two can start when it merges, six wait | considered: dd:kanban, dd:schedule-network, dd:unit-grid, kit:stats | pick: dd:kanban | hero
  claim: the nine stories run in seven waves and about 18 working days remain | considered: dd:gantt, dd:schedule-network, dd:timeline, dd:story-map | pick: dd:gantt
  claim: the rules of a wave | pick: none (a list of rules with no shape)
  claim: today a Draft is published through hosted Postplan | considered: dd:swimlane, dd:process, dd:sequence, dd:service-blueprint | pick: dd:swimlane
  claim: after v1 the same steps land in our own cluster | considered: dd:swimlane, dd:architecture-delta, dd:process, dd:sequence | pick: dd:swimlane
  claim: what done means | pick: none (a list of commands with no shape)
  claim: what each story adds | pick: none (a table of facts, one row per story)
  -->
  <div class="kicker">miniplan · status on {AS_OF}</div>
  <h1>Slice 1 of 9 is built and in review. <em>Nothing is stored yet.</em></h1>
  <p class="lede">An Effect v4 server was built and verified in its own kind cluster, where it answers health checks. The goal has not changed: the unmodified <code>postplan@0.0.6</code> CLI works against miniplan, proven from a clean checkout.</p>

  <section>
    <h2>One slice is in review, two wait on it, six come later</h2>
    <p class="sub">Nothing is merged yet. Everything else is blocked until pull request 12 lands.</p>
    {kanban()}
    <p class="note">Sources: <a href="{REPO}/issues/1" target="_blank" rel="noopener noreferrer">the PRD, issue #1</a>, and <a href="{REPO}/pull/12" target="_blank" rel="noopener noreferrer">pull request 12</a>, whose CI run passed on {AS_OF}.</p>
  </section>

  <section>
    <h2>Seven waves, one at a time, and about 18 working days remain</h2>
    <p class="sub">Stories in the same wave are built side by side. Days are an estimate from the size labels, not a commitment: S is 1 day, M is 2, L is 4.</p>
    {gantt()}
    <p class="note">Longest path: 2 + 4 + 2 + 4 + 4 + 2 + 2 = 20 days. Slice 1 is built, so 18 remain. One story after another would be 23 days, so waves save 3: only waves 2 and 6 hold two stories. Slice 1 itself was built in one day against its 2-day estimate. No calendar dates are set.</p>
  </section>

  <section>
    <h2>A wave ships before the next one starts</h2>
    <p class="sub">Each issue carries its wave as a label, <code>wave: 1</code> to <code>wave: 7</code>.</p>
    <ul class="gate">
      <li><b>One wave at a time</b><span>A wave starts only when every pull request of the wave before it is merged.</span></li>
      <li><b>One story, one worktree</b><span>Each story in a wave gets its own branch, worktree and pull request. Nobody builds in the main checkout.</span></li>
      <li><b>The parent ships</b><span>Workers edit and test inside their own worktree. The parent session reads each diff, runs the checks, commits and opens the pull request.</span></li>
      <li><b>One cluster</b><span>The machine holds one miniplan cluster on one set of ports, so cluster and end-to-end checks run one story at a time, even inside a wave.</span></li>
      <li><b>Wave 6 shares two files</b><span>Stories 6 and 7 both change <code>src/http/serve.ts</code> and <code>e2e/run.mjs</code>. Story 6 merges first and story 7 rebases onto it.</span></li>
      <li><b>After each wave</b><span>This page is rebuilt and republished.</span></li>
    </ul>
    <p class="note">On {AS_OF} wave 1 is in review and no later wave has started.</p>
  </section>

  <section>
    <h2>Before: a Draft is published through hosted Postplan</h2>
    <p class="sub">This is the process miniplan copies. The service and its stores are not ours.</p>
    {bpmn("before", False)}
  </section>

  <section>
    <h2>After: the same steps land in our own cluster</h2>
    <p class="sub">The agent and the CLI do not change. Only the address does, and behind it everything is ours.</p>
    {bpmn("after", True)}
    <p class="note">On {AS_OF} only the server and the stack that deploys it exist; the cluster is brought up on demand. The issue number on each box is the story that builds it. Slugs, web sign-in and rate limits are left out of both pictures; miniplan defers them.</p>
  </section>

  <section>
    <h2>Done means five commands pass from a fresh clone</h2>
    <p class="sub">The last one drives the real Postplan CLI against the cluster.</p>
    <ul class="gate">
      <li><code>pnpm install</code><span>Dependencies install from the lockfile.</span></li>
      <li><code>pnpm typecheck</code><span>The server and the infra code typecheck.</span></li>
      <li><code>pnpm test</code><span>Unit and integration tests pass.</span></li>
      <li><code>pnpm infra:up</code><span>The cluster, Postgres, Garage and the server come up.</span></li>
      <li><code>pnpm e2e</code><span>Check, upload, re-upload, folder upload, list, favorite and download pass, and served bytes still match after every pod is deleted.</span></li>
    </ul>
    <p class="note">Today the first four exist and pass for slice 1. <code>pnpm e2e</code> arrives with slice 3.</p>
  </section>

  <section>
    <h2>What each story adds</h2>
    <p class="sub">Each row links to its issue, which holds the acceptance criteria.</p>
    {table()}
    <p class="note">The task-level plan is <code>plans/miniplan-v1.md</code> in the repository, and the vocabulary is <code>GLOSSARY.md</code>. This page is rebuilt when a slice merges; its source is <code>docs/status/</code>.</p>
  </section>
</main>
</body>
</html>
"""
    open(out_path, "w", encoding="utf-8").write(head + body)


main()
