const mine = "u1"
const other = "u2"

const pendingSlug = (v, u) => v.pend[u].draft !== "None" ? v.pend[u].draft.slug : v.pend[u].update !== "None" ? v.pend[u].update.slug : "None"
const waiting = (v) => {
  const pc = v.pc[mine]
  const d1 = v.drafts.d1
  const heldDraft = v.locks.d1 === other && d1.live && (pc === "findOwned" || (pc === "findBySlug" && d1.slug === "s"))
  const heldURL = v.req[mine].slug === "s" && pendingSlug(v, other) === "s" && ["insertDraft", "setCurrent"].includes(pc)
  return heldDraft || heldURL
}

const state = (v) => {
  if (v.late) return "Stored on a deleted Draft"
  const pc = v.pc[mine]
  if (pc !== "done") {
    if (waiting(v)) return "Waiting for the other upload"
    return pc === "findBySlug" || pc === "findOwned" ? "Looking up the Draft" : "Storing"
  }
  return ({
    created: "Stored",
    updated: "Stored",
    unchanged: "Already the current Version",
    notFound: "Refused: no such Draft",
    elsewhere: "Refused: the URL names another Draft",
    taken: v.req[mine].draft === "None" ? "Refused, though the URL is yours" : "Refused: the URL was just taken",
    failed: "Failed: the Version number was taken"
  })[v.result[mine]]
}

const actor = (from, to) => ["u1", "u2"].find((u) => from.pc[u] !== to.pc[u])
const step = (action, from, to) => {
  if (action === "Delete") return "the owner deletes the Draft"
  if (actor(from, to) === other) {
    if (action === "Commit") return waiting(from) && from.pc[mine] !== "findBySlug" && from.pc[mine] !== "findOwned" ? "the other upload commits the URL" : "the other upload commits"
    if (to.tries[other] > from.tries[other]) return "the other upload starts again: the URL was just taken"
    if (to.result[other] === "taken") return "the other upload is told the URL was just taken"
    if (action === "FindBySlug" || action === "FindOwned") return to.locks.d1 === other ? "the other upload locks the Draft" : "the other upload looks up the Draft"
    if (action === "InsertDraft" || action === "SetCurrent") return "the other upload writes the URL"
    return "the other upload writes"
  }
  if (to.tries[mine] > from.tries[mine]) return "the URL was just taken: it starts again"
  if (state(to) === "Waiting for the other upload") return "it must wait for the other upload"
  if (to.result[mine] === "taken") return to.req[mine].draft === "None" ? "the other upload made the URL first" : "the URL is already taken"
  if (to.result[mine] === "notFound") return "the Draft is gone"
  if (to.result[mine] === "elsewhere") return "the URL names another Draft"
  if (action === "Commit") return to.result[mine] === "unchanged" ? "it commits the same Page" : "it commits"
  if (action === "FindBySlug") return to.pc[mine] === "findOwned" ? "no Draft has the URL" : to.pc[mine] === "insertDraft" ? "no Draft has the URL: it makes one" : "it finds the Draft by URL"
  if (action === "FindOwned") return "it finds the Draft by id"
  return "it writes"
}

const group = (v) => {
  const s = state(v)
  if (s.startsWith("Waiting")) return "waiting"
  if (s.startsWith("Refused") || s.startsWith("Failed")) return "refused"
  if (s === "Stored" || s.startsWith("Already")) return "stored"
  return s === "Stored on a deleted Draft" ? null : "working"
}

export const charts = [
  {
    title: "One upload, with another upload and a delete beside it",
    state,
    step,
    group,
    colors: { working: "blue", waiting: "yellow", refused: "orange", stored: "teal" }
  },
  {
    title: "The Draft that exists at the start",
    state: (v) => !v.drafts.d1.live ? "Deleted" : v.locks.d1 === "None" ? "Free" : "Held by an upload",
    step: (action, from, to) =>
      action === "Delete" ? "the owner deletes it"
        : from.locks.d1 === "None" && to.locks.d1 !== "None" ? "an upload finds it and locks the row"
        : "the upload commits or is refused"
  }
]
