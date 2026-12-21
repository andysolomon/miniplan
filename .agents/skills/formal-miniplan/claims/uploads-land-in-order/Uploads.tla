------------------------------- MODULE Uploads -------------------------------
\* Uploads to miniplan at the same time, each one storeUpload in one Postgres
\* transaction at READ COMMITTED, and the owner deleting a Draft meanwhile.
\* One step is one SQL statement. A statement that waits for a row lock or for
\* another transaction's key is not enabled until that wait is over.
EXTENDS Naturals, FiniteSets
CONSTANTS Uploads, None

Old == "d1"
Ids == {Old} \cup Uploads
Slug == "s"
Retries == 3  \* slugRaceRetries
Requests == [draft : {None, Old}, slug : {None, Slug}, content : {"A", "B"}]
Outcomes == {"created", "updated", "unchanged", "notFound", "elsewhere", "taken", "failed"}

VARIABLES
  req,       \* what each upload asks for: draftId, slug and the content of the Page
  drafts,    \* the drafts table as committed: made, live (deleted_at IS NULL), slug, current version number
  versions,  \* draft_versions as committed: draft, version_number, content
  locks,     \* the row lock on each drafts row: the upload that holds it, or None
  pc,        \* the next statement each upload sends, or "done"
  existing,  \* the Draft the upload found, or None
  current,   \* the content of that Draft's current Version
  number,    \* the Version number the upload will store
  pend,      \* what the upload has written and not committed: draft, version, update
  result,    \* how storeUpload ended
  receipt,   \* the Draft and Version number in the reply
  deleted,   \* the owner deleted d1
  late,      \* a Version was committed to a Draft that was already deleted
  tries      \* how often the upload started again because its custom URL was just taken

vars == <<req, drafts, versions, locks, pc, existing, current, number, pend, result, receipt, deleted, late, tries>>

NoPend == [draft |-> None, version |-> None, update |-> None]
Target(u) == IF existing[u] = None THEN u ELSE existing[u]
Running == {u \in Uploads : pc[u] # "done"}
NumbersOf(d) == {v.number : v \in {w \in versions : w.draft = d}}
KeyOf(v) == IF v = None THEN None ELSE [draft |-> v.draft, number |-> v.number]
Max(S) == CHOOSE n \in S : \A m \in S : m <= n

\* The slug as each running upload has written it and not committed.
PendingSlug(u) ==
  IF pend[u].draft # None THEN pend[u].draft.slug
  ELSE IF pend[u].update # None THEN pend[u].update.slug ELSE None
\* drafts_slug_idx: the committed row that already has the slug, other than d.
SlugTakenBy(d) == {e \in Ids : drafts[e].made /\ drafts[e].slug = Slug /\ e # d}
SlugPendingBy(u) == {w \in Running \ {u} : PendingSlug(w) = Slug}

Init ==
  /\ req \in [Uploads -> Requests]
  /\ \E s \in {None, Slug} :
       drafts = [d \in Ids |-> IF d = Old THEN [made |-> TRUE, live |-> TRUE, slug |-> s, current |-> 1]
                               ELSE [made |-> FALSE, live |-> FALSE, slug |-> None, current |-> 0]]
  /\ versions = {[draft |-> Old, number |-> 1, content |-> "A"]}
  /\ locks = [d \in Ids |-> None]
  /\ pc = [u \in Uploads |-> IF req[u].slug # None THEN "findBySlug"
                             ELSE IF req[u].draft # None THEN "findOwned" ELSE "insertDraft"]
  /\ existing = [u \in Uploads |-> None]
  /\ current = [u \in Uploads |-> None]
  /\ number = [u \in Uploads |-> IF req[u].slug = None /\ req[u].draft = None THEN 1 ELSE 0]
  /\ pend = [u \in Uploads |-> NoPend]
  /\ result = [u \in Uploads |-> None]
  /\ receipt = [u \in Uploads |-> None]
  /\ deleted = FALSE
  /\ late = FALSE
  /\ tries = [u \in Uploads |-> 0]

\* The transaction ends without a commit: what it wrote is gone and its locks are free.
Refuse(u, why) ==
  /\ pc' = [pc EXCEPT ![u] = "done"]
  /\ result' = [result EXCEPT ![u] = why]
  /\ pend' = [pend EXCEPT ![u] = NoPend]
  /\ locks' = [d \in Ids |-> IF locks[d] = u THEN None ELSE locks[d]]

\* drafts_slug_idx refused the slug: the transaction rolls back, and Effect.retry runs it again from the lookup.
LostSlugRace(u) ==
  IF tries[u] < Retries
  THEN /\ tries' = [tries EXCEPT ![u] = @ + 1]
       /\ pc' = [pc EXCEPT ![u] = "findBySlug"]
       /\ existing' = [existing EXCEPT ![u] = None]
       /\ current' = [current EXCEPT ![u] = None]
       /\ number' = [number EXCEPT ![u] = 0]
       /\ pend' = [pend EXCEPT ![u] = NoPend]
       /\ locks' = [d \in Ids |-> IF locks[d] = u THEN None ELSE locks[d]]
       /\ UNCHANGED result
  ELSE Refuse(u, "taken") /\ UNCHANGED <<tries, existing, current, number>>

\* After the Draft is found: read its current Version, or start a new Draft.
Found(u, d) ==
  /\ existing' = [existing EXCEPT ![u] = d]
  /\ locks' = [locks EXCEPT ![d] = u]
  /\ pc' = [pc EXCEPT ![u] = "readCurrent"]

\* SELECT * FROM drafts WHERE slug = $slug AND deleted_at IS NULL LIMIT 1 FOR UPDATE
FindBySlug(u) ==
  /\ pc[u] = "findBySlug"
  /\ LET hits == {d \in Ids : drafts[d].made /\ drafts[d].live /\ drafts[d].slug = Slug} IN
     /\ \A d \in hits : locks[d] \in {None, u}
     /\ IF hits = {} THEN
          /\ pc' = [pc EXCEPT ![u] = IF req[u].draft # None THEN "findOwned" ELSE "insertDraft"]
          /\ number' = [number EXCEPT ![u] = IF req[u].draft # None THEN 0 ELSE 1]
          /\ UNCHANGED <<existing, locks, result, pend>>
        ELSE LET d == CHOOSE e \in hits : TRUE IN
          IF req[u].draft # None /\ req[u].draft # d
          THEN Refuse(u, "elsewhere") /\ UNCHANGED <<existing, number>>
          ELSE Found(u, d) /\ UNCHANGED <<result, pend, number>>
  /\ UNCHANGED <<req, drafts, versions, current, receipt, deleted, late, tries>>

\* SELECT * FROM drafts WHERE id = $draftId AND account_id = $account AND deleted_at IS NULL LIMIT 1 FOR UPDATE
FindOwned(u) ==
  /\ pc[u] = "findOwned"
  /\ LET d == req[u].draft IN
     IF drafts[d].made /\ drafts[d].live
     THEN /\ locks[d] \in {None, u}
          /\ Found(u, d) /\ UNCHANGED <<result, pend>>
     ELSE Refuse(u, "notFound") /\ UNCHANGED existing
  /\ UNCHANGED <<req, drafts, versions, current, number, receipt, deleted, late, tries>>

\* SELECT id, version_number, content_hash FROM draft_versions WHERE id = $current_version_id
ReadCurrent(u) ==
  /\ pc[u] = "readCurrent"
  /\ LET d == existing[u]
         v == CHOOSE w \in versions : w.draft = d /\ w.number = drafts[d].current IN
     /\ current' = [current EXCEPT ![u] = v.content]
     /\ number' = [number EXCEPT ![u] = IF v.content = req[u].content THEN drafts[d].current ELSE 0]
     /\ pc' = [pc EXCEPT ![u] = IF v.content = req[u].content THEN "setCurrent" ELSE "nextNumber"]
  /\ UNCHANGED <<req, drafts, versions, locks, existing, pend, result, receipt, deleted, late, tries>>

\* SELECT COALESCE(MAX(version_number), 0) + 1 FROM draft_versions WHERE draft_id = $id
NextNumber(u) ==
  /\ pc[u] = "nextNumber"
  /\ number' = [number EXCEPT ![u] = Max(NumbersOf(existing[u]) \cup {0}) + 1]
  /\ pc' = [pc EXCEPT ![u] = "insertVersion"]
  /\ UNCHANGED <<req, drafts, versions, locks, existing, current, pend, result, receipt, deleted, late, tries>>

\* INSERT INTO drafts (id, ..., slug): drafts_slug_idx waits for a transaction that holds the slug, then refuses, and the upload starts again.
InsertDraft(u) ==
  /\ pc[u] = "insertDraft"
  /\ req[u].slug = None \/ SlugPendingBy(u) = {}
  /\ IF req[u].slug # None /\ SlugTakenBy(u) # {}
     THEN LostSlugRace(u)
     ELSE /\ pend' = [pend EXCEPT ![u].draft = [slug |-> req[u].slug]]
          /\ locks' = [locks EXCEPT ![u] = u]
          /\ pc' = [pc EXCEPT ![u] = "insertVersion"]
          /\ UNCHANGED <<result, tries, existing, current, number>>
  /\ UNCHANGED <<req, drafts, versions, receipt, deleted, late>>

\* INSERT INTO draft_versions: UNIQUE (draft_id, version_number) waits for a transaction with that key, then refuses.
InsertVersion(u) ==
  /\ pc[u] = "insertVersion"
  /\ LET key == [draft |-> Target(u), number |-> number[u]] IN
     /\ \A w \in Running \ {u} : KeyOf(pend[w].version) # key
     /\ IF \E v \in versions : v.draft = key.draft /\ v.number = key.number
        THEN Refuse(u, "failed")
        ELSE /\ pend' = [pend EXCEPT ![u].version = [draft |-> key.draft, number |-> key.number, content |-> req[u].content]]
             /\ pc' = [pc EXCEPT ![u] = "setCurrent"]
             /\ UNCHANGED <<locks, result>>
  /\ UNCHANGED <<req, drafts, versions, existing, current, number, receipt, deleted, late, tries>>

\* UPDATE drafts SET current_version_id = $version, slug = COALESCE($slug, slug), ... WHERE id = $id
SetCurrent(u) ==
  /\ pc[u] = "setCurrent"
  /\ LET d == Target(u)
         slug == IF req[u].slug # None THEN req[u].slug
                 ELSE IF existing[u] = None THEN None ELSE drafts[d].slug
         renames == existing[u] # None /\ slug # None /\ drafts[d].slug # slug IN
     /\ ~renames \/ SlugPendingBy(u) = {}
     /\ IF renames /\ SlugTakenBy(d) # {}
        THEN LostSlugRace(u)
        ELSE /\ pend' = [pend EXCEPT ![u].update = [slug |-> slug, current |-> number[u]]]
             /\ pc' = [pc EXCEPT ![u] = "commit"]
             /\ UNCHANGED <<locks, result, tries, existing, current, number>>
  /\ UNCHANGED <<req, drafts, versions, receipt, deleted, late>>

\* COMMIT, and storeUpload returns its receipt.
Commit(u) ==
  /\ pc[u] = "commit"
  /\ LET d == Target(u) IN
     /\ drafts' = [drafts EXCEPT ![d] =
          [made |-> TRUE,
           live |-> IF existing[u] = None THEN TRUE ELSE @.live,
           slug |-> pend[u].update.slug,
           current |-> pend[u].update.current]]
     /\ versions' = IF pend[u].version = None THEN versions ELSE versions \cup {pend[u].version}
     /\ late' = (late \/ (pend[u].version # None /\ existing[u] # None /\ ~drafts[d].live))
     /\ result' = [result EXCEPT ![u] = IF existing[u] = None THEN "created"
                                         ELSE IF pend[u].version = None THEN "unchanged" ELSE "updated"]
     /\ receipt' = [receipt EXCEPT ![u] = [draft |-> d, number |-> number[u]]]
  /\ pc' = [pc EXCEPT ![u] = "done"]
  /\ pend' = [pend EXCEPT ![u] = NoPend]
  /\ locks' = [d \in Ids |-> IF locks[d] = u THEN None ELSE locks[d]]
  /\ UNCHANGED <<req, existing, current, number, deleted, tries>>

\* The owner: UPDATE drafts SET deleted_at = now(), slug = NULL WHERE id = $id AND deleted_at IS NULL
Delete ==
  /\ ~deleted /\ drafts[Old].live
  /\ locks[Old] = None
  /\ drafts' = [drafts EXCEPT ![Old].live = FALSE, ![Old].slug = None]
  /\ deleted' = TRUE
  /\ UNCHANGED <<req, versions, locks, pc, existing, current, number, pend, result, receipt, late, tries>>

Next ==
  \/ \E u \in Uploads : FindBySlug(u)
  \/ \E u \in Uploads : FindOwned(u)
  \/ \E u \in Uploads : ReadCurrent(u)
  \/ \E u \in Uploads : NextNumber(u)
  \/ \E u \in Uploads : InsertDraft(u)
  \/ \E u \in Uploads : InsertVersion(u)
  \/ \E u \in Uploads : SetCurrent(u)
  \/ \E u \in Uploads : Commit(u)
  \/ Delete

\* Postgres answers every statement whose wait is over.
Fairness == \A u \in Uploads :
  /\ WF_vars(FindBySlug(u)) /\ WF_vars(FindOwned(u)) /\ WF_vars(ReadCurrent(u)) /\ WF_vars(NextNumber(u))
  /\ WF_vars(InsertDraft(u)) /\ WF_vars(InsertVersion(u)) /\ WF_vars(SetCurrent(u)) /\ WF_vars(Commit(u))

Spec == Init /\ [][Next]_vars /\ Fairness

\* Promises ------------------------------------------------------------------------
\* A Draft's Versions are numbered 1, 2, 3 and on, with no number used twice and none skipped.
VersionsCountUp == \A d \in Ids :
  LET vs == {v \in versions : v.draft = d} IN NumbersOf(d) = 1..Cardinality(vs)
\* A Draft shows its newest Version.
ShowsNewest == \A d \in Ids : drafts[d].made => drafts[d].current = Max(NumbersOf(d))
\* The Version number in the reply holds the Page that was uploaded.
ReceiptIsTrue == \A u \in Uploads : receipt[u] # None =>
  [draft |-> receipt[u].draft, number |-> receipt[u].number, content |-> req[u].content] \in versions
\* An upload is never told it was stored on a Draft that was deleted before it.
NothingStoredOnDeleted == ~late
\* An upload never fails, and is never told its URL was just taken, because another upload ran at the same time.
NoUploadFails == \A u \in Uploads : result[u] \notin {"failed", "taken"}
\* An upload that names only a custom URL lands on that URL: it is never refused.
OwnURLLands == \A u \in Uploads : req[u].draft = None /\ req[u].slug # None =>
  result[u] \in {None, "created", "updated", "unchanged"}
\* Every upload ends.
Ends == <>(\A u \in Uploads : pc[u] = "done")
=============================================================================
