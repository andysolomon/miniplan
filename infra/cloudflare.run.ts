import * as Cloudflare from "@alchemy.run/cloudflare"
import * as Neon from "@alchemy.run/neon"
import * as Alchemy from "alchemy"
import * as Command from "alchemy/Command"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { appConfig } from "./app.config.ts"
import { stageFromArgv } from "./env.ts"

const cloudflareAccountId = "c0457f4f00b91d97692833320c5d21eb"
const neonOrgId = "org-curly-sound-89380543"

const stage = stageFromArgv()
const prod = stage === "prod"

const optionalEnv = (name: string): string | undefined => {
  const value = process.env[name]?.trim()
  return value ? value : undefined
}

const customDomain = optionalEnv("MINIPLAN_CUSTOM_DOMAIN")
const zoneId = optionalEnv("MINIPLAN_CLOUDFLARE_ZONE_ID")
const zoneName = optionalEnv("MINIPLAN_CLOUDFLARE_ZONE_NAME")
const wildcardEnabled = optionalEnv("MINIPLAN_WILDCARD_SUBDOMAINS") === "true" && customDomain !== undefined && zoneId !== undefined
const defaultWorkersDevUrl = prod ? "https://miniplan.andrewsolomon-edu.workers.dev" : undefined
const configuredPublicBaseUrl =
  optionalEnv("MINIPLAN_PUBLIC_BASE_URL") ??
  (wildcardEnabled ? `https://*.${customDomain}` : customDomain ? `https://${customDomain}` : defaultWorkersDevUrl)

export default Alchemy.Stack(
  appConfig.stackName,
  {
    providers: Layer.mergeAll(Cloudflare.providers(), Neon.providers()),
    state: Cloudflare.state({ accountId: cloudflareAccountId })
  },
  Effect.gen(function*() {
    const sessionSecret = yield* Alchemy.makeRandom("SessionSecret", { bytes: 32 })
    const bootstrapApiKey = yield* Alchemy.makeRandom("BootstrapApiKey", { bytes: 32 })

    const db = yield* Neon.Project("MiniplanDb", {
      ...(prod ? { name: "miniplan" } : {}),
      orgId: neonOrgId,
      pgVersion: 18,
      region: "aws-us-east-1",
      historyRetentionSeconds: 21600
    })

    yield* Command.Exec("Migrate", {
      command: "node src/migrate.ts",
      cwd: "../apps/server",
      memo: { include: ["src/db/**", "src/migrate.ts"] },
      timeout: "2 minutes",
      env: {
        DATABASE_URL: db.connectionUri,
        MINIPLAN_BOOTSTRAP_API_KEY: bootstrapApiKey
      }
    })

    const hyperdrive = yield* Cloudflare.Hyperdrive.Connection("Db", {
      ...(prod ? { name: "miniplan-db" } : {}),
      origin: db.origin,
      caching: { disabled: true }
    })

    const drafts = yield* Cloudflare.R2.Bucket("Drafts", {
      ...(prod ? { name: "miniplan-drafts" } : {})
    })

    const worker = yield* Cloudflare.Workers.Worker("Server", {
      ...(prod ? { name: "miniplan" } : {}),
      main: "../apps/server/src/worker.ts",
      compatibility: {
        date: "2026-10-01",
        flags: ["nodejs_compat"]
      },
      ...(customDomain
        ? {
          domain: {
            name: customDomain,
            ...(zoneId ? { zoneId } : zoneName ? { zoneName } : {})
          }
        }
        : {}),
      ...(wildcardEnabled ? { routes: [{ pattern: `*.${customDomain}/*`, zoneId }] } : {}),
      env: {
        HYPERDRIVE: hyperdrive,
        DRAFTS: drafts,
        MINIPLAN_SESSION_SECRET: sessionSecret,
        MINIPLAN_BOOTSTRAP_API_KEY: bootstrapApiKey,
        ...(configuredPublicBaseUrl ? { MINIPLAN_PUBLIC_BASE_URL: configuredPublicBaseUrl } : {})
      }
    })

    if (wildcardEnabled) {
      yield* Cloudflare.DNS.Record("WildcardDrafts", {
        zoneId,
        name: `*.${customDomain}`,
        type: "AAAA",
        content: "100::",
        proxied: true
      })
    }

    return {
      url: worker.url,
      workerName: worker.workerName,
      database: db.projectName,
      bucket: drafts.bucketName,
      publicBaseUrl: configuredPublicBaseUrl ?? worker.url
    }
  })
)
