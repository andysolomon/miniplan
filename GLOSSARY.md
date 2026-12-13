# miniplan

miniplan publishes static HTML documents from agents and serves them back unchanged. It follows Postplan's behaviour on a local cluster, and exists to rehearse **bigplan**.

## Language

### Publishing

**Draft**:
A published HTML document with a stable identity and a public URL. It is public from its first **Upload**, despite the name.
_Avoid_: Plan, post, document, site

**Version**:
An immutable snapshot of a **Draft**'s content, numbered from 1.
_Avoid_: Revision, release

**Current Version**:
The **Version** a **Draft**'s URL serves when no number is given.
_Avoid_: Latest, head

**Page**:
One HTML file inside a **Version**. Every **Version** has an index **Page**.
_Avoid_: File, route

**Upload**:
The act of submitting **Pages** to create a **Draft** or add a **Version** to one. Content identical to the **Current Version** adds nothing.
_Avoid_: Publish, push, deploy

**Receipt**:
The record returned for an **Upload**, naming the **Draft**, the **Version**, its URLs and its content hash.
_Avoid_: Response, result

**Provenance**:
Facts a client reports about where an **Upload** came from, such as its git commit or CI run. Kept for display and audit, never for authorization.
_Avoid_: Metadata, audit trail

**Slug**:
A human-chosen name for a **Draft**, usable wherever its ID is.
_Avoid_: Alias, vanity URL

**Favorite**:
A mark on a **Draft** that lists it before unmarked ones.
_Avoid_: Star, pin

**Disabled Draft**:
A **Draft** withdrawn from public serving without being deleted.
_Avoid_: Hidden, archived, unpublished

### Validation

**HTML Policy**:
The rules that decide which HTML may be published.
_Avoid_: Sanitizer, validator, linter

**Check**:
A test of **Pages** against the **HTML Policy** that publishes nothing.
_Avoid_: Lint, dry run, preflight

**Issue**:
One finding of the **HTML Policy** in a **Page**, located by line and column and paired with a fix. Not a GitHub issue.
_Avoid_: Error, violation, warning

### Access

**Account**:
The owner of **Drafts** and **API Keys**.
_Avoid_: User, tenant, workspace

**API Key**:
A secret credential that acts for exactly one **Account**.
_Avoid_: Token, password

**Bootstrap Key**:
The **API Key** that exists before any other and is used to mint the rest.
_Avoid_: Root key, admin key

**Flag**:
A per-**Account** switch that turns on an optional capability.
_Avoid_: Feature toggle, plan, tier

### Sharing

**Group**:
The people who read the same **Drafts**. It has a name and a page of its own.
_Avoid_: Team, room, workspace, channel

**Member**:
An **Account** in a **Group**, under the name that person chose there.
_Avoid_: User, participant, guest

**Invite**:
A link that lets one person into a **Group** once, and signs their browser in.
_Avoid_: Share link, access token

### Systems

**miniplan**:
This system: Postplan's behaviour on a local cluster.

**Greatplan**:
The part of **miniplan** that shares **Drafts** with a **Group**.

**bigplan**:
The successor to **miniplan** on cloud infrastructure, with the same behaviour.

**Cloud counterpart**:
The cloud service that replaces one part of the **miniplan** cluster in **bigplan**.
_Avoid_: Equivalent, production version
