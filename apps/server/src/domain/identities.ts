import * as Effect from "effect/Effect"
import { SqlClient, SqlError } from "effect/sql"
import { newInternalId } from "./ids.ts"

export interface IdentityProfile {
  readonly email?: string | null
  readonly emailVerified?: boolean | null
  readonly displayName?: string | null
  readonly pictureUrl?: string | null
  readonly piiSubject?: string | null
}

export interface IdentityAccount {
  readonly accountId: string
  readonly accountName: string
  readonly email: string | null
  readonly pictureUrl: string | null
}

const isUniqueViolation = (error: unknown): boolean =>
  SqlError.isSqlError(error) && error.reason._tag === "UniqueViolation"

const deriveAccountName = (subject: string, profile: IdentityProfile): string =>
  profile.displayName || profile.email || `miniplan ${subject.slice(-6)}`

export const findOrCreateAccountForIdentity = Effect.fn("findOrCreateAccountForIdentity")(function*(input: {
  readonly provider: string
  readonly subject: string
  readonly profile?: IdentityProfile
}) {
  const sql = yield* SqlClient.SqlClient
  const profile = input.profile ?? {}
  const email = profile.email ?? null
  const emailVerified = profile.emailVerified ?? null
  const displayName = profile.displayName ?? null
  const pictureUrl = profile.pictureUrl ?? null
  const piiSubject = profile.piiSubject ?? null

  const upsert = sql.withTransaction(Effect.gen(function*() {
    const [existing] = yield* sql<{ readonly account_id: string; readonly account_name: string }>`
      SELECT identities.account_id, accounts.name AS account_name
      FROM identities
      JOIN accounts ON accounts.id = identities.account_id
      WHERE identities.provider = ${input.provider} AND identities.subject = ${input.subject}
      LIMIT 1
    `

    const accountName = deriveAccountName(input.subject, profile)

    if (existing !== undefined) {
      yield* sql`
        UPDATE identities
        SET last_login_at = now(),
            email = ${email},
            email_verified = ${emailVerified},
            display_name = ${displayName},
            picture_url = ${pictureUrl},
            pii_subject = COALESCE(${piiSubject}, pii_subject)
        WHERE provider = ${input.provider} AND subject = ${input.subject}
      `
      if (accountName !== existing.account_name) {
        yield* sql`UPDATE accounts SET name = ${accountName}, updated_at = now() WHERE id = ${existing.account_id}`
      }
      return { accountId: existing.account_id, accountName, email, pictureUrl } satisfies IdentityAccount
    }

    const accountId = `acct_${newInternalId()}`
    yield* sql`INSERT INTO accounts (id, name) VALUES (${accountId}, ${accountName})`
    yield* sql`
      INSERT INTO identities (
        id, account_id, provider, subject,
        email, email_verified, display_name, picture_url, pii_subject,
        last_login_at
      )
      VALUES (
        ${newInternalId()}, ${accountId}, ${input.provider}, ${input.subject},
        ${email}, ${emailVerified}, ${displayName}, ${pictureUrl}, ${piiSubject},
        now()
      )
    `
    return { accountId, accountName, email, pictureUrl } satisfies IdentityAccount
  }))

  return yield* upsert.pipe(Effect.retry({ times: 1, while: isUniqueViolation }))
})
