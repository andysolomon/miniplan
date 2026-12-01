import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Builds the miniplan status page: the stories that can run side by side, a
 * Gantt chart, and a table, from the sub-issues of the PRD.
 *
 *   node scripts/status-page/build.mts [out.html]
 *
 * GitHub is the source for each story's title, size label, "blocked by"
 * links and state. plan.json adds only the phase and the short label. The
 * token comes from GITHUB_TOKEN, or from `gh auth token` when that is unset.
 * The status-page workflow runs this after a pull request merges and uploads
 * the page to the Postplan draft named in plan.json.
 *
 * Ported from arc-chalk's scripts/redesign-schedule/build.ts. Node 24 runs
 * this file as it is; it uses only type syntax that can be erased.
 */

interface Plan {
  repo: { owner: string; name: string };
  spec: number;
  draft: string;
  phases: Record<string, string>;
  stories: { issue: number; phase: number; short: string }[];
}

type Status = "built" | "review" | "todo";

interface Story {
  issue: number;
  id: string;
  title: string;
  phase: number;
  short: string;
  size: string;
  days: number;
  deps: number[];
  status: Status;
  closedOn: string | undefined;
  openPrs: number[];
}

interface IssueNode {
  number: number;
  title: string;
  state: "OPEN" | "CLOSED";
  closedAt: string | null;
  labels: { nodes: { name: string }[] };
  blockedBy: { nodes: { number: number }[] };
  closedByPullRequestsReferences: {
    nodes: { number: number; state: string }[];
  };
}

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const out = path.resolve(
  process.argv[2] ?? path.join(root, "dist/status-page/index.html"),
);

/** Midpoints of the size labels' day ranges. */
const DAYS: Record<string, number> = { S: 1, M: 2, L: 4, XL: 6 };
const UNPLACED = 99;

const plan = JSON.parse(
  await readFile(path.join(here, "plan.json"), "utf8"),
) as Plan;

function token(): string {
  const fromEnv = process.env.GITHUB_TOKEN;
  if (fromEnv) return fromEnv;
  return execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim();
}

async function fetchStories(): Promise<IssueNode[]> {
  const query = `{
    repository(owner: "${plan.repo.owner}", name: "${plan.repo.name}") {
      issue(number: ${plan.spec}) {
        subIssues(first: 100) {
          nodes {
            number title state closedAt
            labels(first: 20) { nodes { name } }
            blockedBy(first: 50) { nodes { number } }
            closedByPullRequestsReferences(first: 10, includeClosedPrs: true) {
              nodes { number state }
            }
          }
        }
      }
    }
  }`;
  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      authorization: `bearer ${token()}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ query }),
  });
  const body = (await response.json()) as {
    data?: {
      repository: { issue: { subIssues: { nodes: IssueNode[] } } | null };
    };
    errors?: { message: string }[];
  };
  if (!response.ok || body.errors || !body.data?.repository.issue) {
    throw new Error(
      `GitHub refused the query (${response.status}): ${JSON.stringify(body.errors ?? body)}`,
    );
  }
  return body.data.repository.issue.subIssues.nodes;
}

const nodes = await fetchStories();
const placed = new Map(plan.stories.map((story) => [story.issue, story]));
const inSet = new Set(nodes.map((node) => node.number));

const unordered: Story[] = nodes.map((node) => {
  const match = /^\[(W-\d+)\]\s*(.*)$/.exec(node.title);
  const size =
    node.labels.nodes
      .map((label) => /^size: (\w+)$/.exec(label.name)?.[1])
      .find((value) => value !== undefined) ?? "M";
  const openPrs = node.closedByPullRequestsReferences.nodes
    .filter((pr) => pr.state === "OPEN")
    .map((pr) => pr.number);
  const status: Status =
    node.state === "CLOSED" ? "built" : openPrs.length > 0 ? "review" : "todo";
  const title = match?.[2] ?? node.title;
  return {
    issue: node.number,
    id: match?.[1] ?? `#${node.number}`,
    title,
    phase: placed.get(node.number)?.phase ?? UNPLACED,
    short: placed.get(node.number)?.short ?? title,
    size,
    days: DAYS[size] ?? 2,
    deps: node.blockedBy.nodes
      .map((dep) => dep.number)
      .filter((dep) => inSet.has(dep)),
    status,
    closedOn: node.closedAt?.slice(0, 10),
    openPrs,
  };
});

// Blockers before the stories they block.
const byIssue = new Map(unordered.map((story) => [story.issue, story]));
const stories: Story[] = [];
const visiting = new Set<number>();
function visit(story: Story): void {
  if (stories.includes(story)) return;
  if (visiting.has(story.issue)) {
    throw new Error(`The "blocked by" links loop through #${story.issue}.`);
  }
  visiting.add(story.issue);
  for (const dep of story.deps) visit(byIssue.get(dep)!);
  visiting.delete(story.issue);
  stories.push(story);
}
[...unordered]
  .sort((a, b) => a.phase - b.phase || a.issue - b.issue)
  .forEach(visit);

const get = (issue: number): Story => byIssue.get(issue)!;
const num = (story: Story): string =>
  story.id.replace(/^W-0*/, "").padStart(2, "0");

// Each story starts as soon as its blockers finish.
const start = new Map<number, number>();
const end = new Map<number, number>();
for (const story of stories) {
  const s = Math.max(0, ...story.deps.map((dep) => end.get(dep)!));
  start.set(story.issue, s);
  end.set(story.issue, s + story.days);
}

// Work left on the longest chain, counting a built story as done.
const left = new Map<number, number>();
for (const story of stories) {
  const own = story.status === "built" ? 0 : story.days;
  left.set(
    story.issue,
    Math.max(0, ...story.deps.map((dep) => left.get(dep)!)) + own,
  );
}
function chainTo(issue: number): number[] {
  const deps = get(issue).deps;
  if (deps.length === 0) return [issue];
  const longest = deps.reduce((a, b) => (left.get(b)! > left.get(a)! ? b : a));
  return [...chainTo(longest), issue];
}
const last = stories.reduce((a, b) =>
  left.get(b.issue)! > left.get(a.issue)! ? b : a,
);
const chain = chainTo(last.issue);
const daysLeft = left.get(last.issue)!;
const focal = chain.find((issue) => get(issue).status !== "built");

// Waves: a story's wave is one more than the latest wave among its unbuilt
// blockers. Wave 1 is every story whose blockers are all built.
const wave = new Map<number, number>();
for (const story of stories) {
  if (story.status === "built") continue;
  const before = story.deps
    .filter((dep) => get(dep).status !== "built")
    .map((dep) => wave.get(dep)!);
  wave.set(story.issue, Math.max(0, ...before) + 1);
}
const waves: Story[][] = [];
for (const story of stories) {
  const w = wave.get(story.issue);
  if (w !== undefined) (waves[w - 1] ??= []).push(story);
}

// ---------- markup ----------
const esc = (text: string): string =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const issueUrl = (issue: number): string =>
  `https://github.com/${plan.repo.owner}/${plan.repo.name}/issues/${issue}`;
const link = (issue: number, text = `#${issue}`): string =>
  `<a href="${issueUrl(issue)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`;
const phaseName = (phase: number): string =>
  plan.phases[String(phase)] ?? "Not placed in a phase";
const afterText = (story: Story): string => {
  const open = story.deps.filter((dep) => get(dep).status !== "built");
  if (open.length === 0) return "ready now";
  if (open.length > 5) return `after ${open.length} stories`;
  return `after ${open.map((dep) => num(get(dep))).join(", ")}`;
};

function lanes(): string {
  if (waves.length === 0) return `<p class="sub">Every story is built.</p>`;
  return `<div class="lanes still">${waves
    .map((group, index) => {
      const label =
        index === 0
          ? `<span>Wave 1</span>Ready now`
          : `<span>Wave ${index + 1}</span>${group.length === 1 ? "1 story" : `${group.length} side by side`}`;
      const chips = group
        .map((story) => {
          const key = story.issue === focal ? " key" : "";
          const tag =
            story.status === "review"
              ? `<span class="tagw">IN REVIEW</span>`
              : "";
          return `<li class="chip${key}"><b>${num(story)}</b> ${link(story.issue, story.short)}${tag}<span class="af">${afterText(story)}</span></li>`;
        })
        .join("");
      return `<div class="lane"><div class="ph">${label}</div><ul>${chips}</ul></div>`;
    })
    .join("\n")}</div>`;
}

const X0 = 220;
const PX = 18;
const ROW = 40;
const PHASE_ROW = 24;
// At least 24 days wide, so a tag beside the last bar still fits in 680.
const axisDays = Math.max(24, Math.ceil(Math.max(...end.values()) / 4) * 4);
const px = Math.min(PX, Math.floor((672 - X0) / axisDays));

function gantt(
  slug: string,
  phases: number[],
  title: string,
  desc: string,
): string {
  const groups = phases
    .map((phase) => stories.filter((story) => story.phase === phase))
    .filter((group) => group.length > 0);
  if (groups.length === 0) return "";
  const zones: string[] = [];
  const marks: string[] = [];
  let y = 72;
  for (const group of groups) {
    const phase = group[0]!.phase;
    zones.push(
      `<rect class="zone" x="0" y="${y}" width="680" height="${PHASE_ROW + ROW * group.length - 4}" rx="6"/>`,
    );
    const eyebrow =
      phase === UNPLACED
        ? "NOT PLACED IN A PHASE"
        : `PHASE ${phase} · ${phaseName(phase).toUpperCase()}`;
    marks.push(
      `<text class="eyebrow" x="12" y="${y + 16}">${esc(eyebrow)}</text>`,
    );
    y += PHASE_ROW;
    for (const story of group) {
      const isFocal = story.issue === focal;
      const cls =
        story.status === "built"
          ? "built"
          : story.status === "review"
            ? "review"
            : isFocal
              ? "key"
              : "todo";
      const x = X0 + start.get(story.issue)! * px;
      const w = story.days * px - 4;
      marks.push(
        `<text class="num" x="12" y="${y + 25}">${num(story)}</text>`,
        `<text class="name${isFocal ? " key" : ""}" x="36" y="${y + 25}">${esc(story.short)}</text>`,
        `<rect class="bar ${cls}" x="${x}" y="${y + 8}" width="${w}" height="24" rx="4"><title>${esc(`${story.id} · #${story.issue} · days ${start.get(story.issue)} to ${end.get(story.issue)}`)}</title></rect>`,
      );
      const tag =
        story.status === "built"
          ? "BUILT"
          : story.status === "review"
            ? "IN REVIEW"
            : isFocal
              ? "NEXT ON CHAIN"
              : "";
      if (tag) {
        marks.push(
          `<text class="tag ${cls}" x="${x + w + 8}" y="${y + 24}">${tag}</text>`,
        );
      }
      y += ROW;
    }
    y += 4;
  }
  const ticks: string[] = [];
  for (let d = 0; d <= axisDays; d += 4) {
    const x = X0 + d * px;
    ticks.push(
      `<line class="grid" x1="${x}" y1="60" x2="${x}" y2="${y - 4}"/>`,
      `<text class="lab" x="${x}" y="52" text-anchor="middle">${d}</text>`,
    );
  }
  const ly = y + 28;
  const legend = [
    `<line class="rule" x1="0" y1="${y + 8}" x2="680" y2="${y + 8}"/>`,
    `<rect class="bar built" x="0" y="${ly - 10}" width="20" height="12" rx="3"/><text class="legend" x="28" y="${ly}">built</text>`,
    `<rect class="bar review" x="96" y="${ly - 10}" width="20" height="12" rx="3"/><text class="legend" x="124" y="${ly}">in review</text>`,
    `<rect class="bar key" x="232" y="${ly - 10}" width="20" height="12" rx="3"/><text class="legend" x="260" y="${ly}">next on the longest chain</text>`,
    `<rect class="bar todo" x="484" y="${ly - 10}" width="20" height="12" rx="3"/><text class="legend" x="512" y="${ly}">not started</text>`,
  ].join("");
  return `<div class="dd-wrap"><svg class="dd" viewBox="0 0 680 ${y + 52}" role="img" aria-labelledby="${slug}-title ${slug}-desc"><title id="${slug}-title">${esc(title)}</title><desc id="${slug}-desc">${esc(desc)}</desc><text class="eyebrow" x="12" y="28">STORY</text><text class="eyebrow" x="${X0}" y="28">WORKING DAYS FROM THE FIRST START, ESTIMATED</text>${zones.join("")}${ticks.join("")}${marks.join("")}${legend}</svg></div>`;
}

const statusWord: Record<Status, string> = {
  built: `<span class="st built">BUILT</span>`,
  review: `<span class="st review">IN REVIEW</span>`,
  todo: `<span class="st todo">NOT STARTED</span>`,
};
const rows = stories
  .map((story) => {
    const deps =
      story.deps.length === 0
        ? "none"
        : story.deps.length > 5
          ? `${story.deps.length} stories`
          : story.deps.map((dep) => num(get(dep))).join(", ");
    const when =
      story.closedOn ??
      `days ${start.get(story.issue)} to ${end.get(story.issue)}`;
    const prs = story.openPrs.map((pr) => ` · PR #${pr}`).join("");
    const w = wave.get(story.issue);
    const pick = story.issue === focal ? ` class="pick"` : "";
    return `<tr><td${pick}>${num(story)}</td><td>${link(story.issue)} ${esc(story.title)}</td><td data-label="status">${statusWord[story.status]}${prs}</td><td data-label="wave">${w ?? "done"}</td><td data-label="when">${when}</td><td data-label="blocked by">${deps}</td></tr>`;
  })
  .join("\n");

const built = stories.filter((story) => story.status === "built").length;
const review = stories.filter((story) => story.status === "review").length;
const ready = waves[0]?.length ?? 0;
const widest = Math.max(0, ...waves.map((group) => group.length));
const total = stories.reduce((sum, story) => sum + story.days, 0);
const allPhases = [
  ...Object.keys(plan.phases)
    .map(Number)
    .sort((a, b) => a - b),
  UNPLACED,
];
// A story in review is "ready" by its blockers, but nobody can start it.
const startable = (waves[0] ?? []).filter(
  (story) => story.status === "todo",
).length;
const plural = (n: number, one: string, many: string): string =>
  `${n} ${n === 1 ? one : many}`;
const inReview =
  review === 0 ? "" : ` and ${review} ${review === 1 ? "is" : "are"} in review`;
const headline =
  built === stories.length
    ? `All ${stories.length} stories are <em>built</em>.`
    : `${built} of ${stories.length} stories are built${inReview}. <em>${startable === 0 ? "None" : startable} can start now</em>, and up to ${widest} can run side by side.`;

const fill: Record<string, string> = {
  HEADLINE: headline,
  SPEC: link(plan.spec),
  TODAY: new Date().toISOString().slice(0, 10),
  N: String(stories.length),
  BUILT: String(built),
  REVIEW: String(review),
  READY: String(ready),
  STARTABLE: plural(startable, "story is", "stories are"),
  WAVESTEXT: plural(waves.length, "wave", "waves"),
  WIDEST: String(widest),
  WAVES: String(waves.length),
  LEFT: String(daysLeft),
  TOTAL: String(total),
  CHAIN: chain.map((issue) => num(get(issue))).join(" then "),
  CHAINLEN: String(chain.length),
  FOCAL: focal
    ? `${get(focal).id}, ${link(focal)}, "${esc(get(focal).title)}"`
    : "none",
  LANES: lanes(),
  G1: gantt(
    "gantt",
    allPhases,
    "miniplan v1 schedule",
    "Every story from the walking skeleton to the exit gate, each placed where its blockers finish and coloured by its state on GitHub.",
  ),
  ROWS: rows,
};
const template = await readFile(path.join(here, "page.html"), "utf8");
const page = template.replace(
  /\{\{(\w+)\}\}/g,
  (whole, key: string) => fill[key] ?? whole,
);
await mkdir(path.dirname(out), { recursive: true });
await writeFile(out, page);
console.log(
  `${out}: ${built} built, ${review} in review, ${ready} ready now, ${waves.length} waves, ${daysLeft} days left`,
);
