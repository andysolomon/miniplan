/**
 * The knobs of the miniplan stack. The modules next to this file read them.
 *
 * Ports follow the kind-app-template series: `nodePort = hostPort + 26000`
 * and `registryPort = hostPort + 820`. They are recorded in that repo's
 * PORTS.md so no other kind app takes them.
 *
 * `replicas: 1` and `strategy: "Recreate"` keep one server pod at a time.
 * The server holds no state of its own, so this can become a rolling update
 * later; it stays simple while the machine is short on memory.
 *
 * `postgres` and `garage` size the two stores. Memory requests stay small
 * because the machine is short on memory; limits leave headroom for bursts.
 *
 * `keyPage` switches on the "Connect your CLI" page (MINIPLAN_KEY_PAGE=open),
 * only while `publish` is "none", so the page is never behind a tunnel.
 *
 * `publish`:
 *   "none"  — loopback only, http://127.0.0.1:<hostPort>
 *   "quick" — Cloudflare quick tunnel (new hostname whenever the tunnel pod starts)
 *   "named" — `cloudflared tunnel run` with CLOUDFLARE_TUNNEL_TOKEN from .env
 */

export type PublishMode = 'none' | 'quick' | 'named'
export type RolloutStrategy = 'Recreate' | 'RollingUpdate'

export interface AppConfig {
  readonly name: string
  readonly stackName: string
  readonly appPort: number
  readonly nodePort: number
  readonly hostPort: number
  readonly registryPort: number
  readonly replicas: number
  readonly strategy: RolloutStrategy
  readonly publish: PublishMode
  readonly env: Readonly<Record<string, string>>
  /**
   * The "Connect your CLI" page, which mints keys with no sign-in. Honoured
   * only while `publish` is `"none"`: a tunnel would put it on the internet.
   */
  readonly keyPage: boolean
  /** Extra `.env` keys copied into the server's Secret. Credentials are added by secrets.ts. */
  readonly secretKeys: readonly string[]
  readonly resources: Resources
  readonly postgres: {
    readonly image: string
    readonly user: string
    readonly database: string
    readonly storage: string
    readonly resources: Resources
  }
  readonly garage: {
    readonly image: string
    readonly bucket: string
    /** Garage's `s3_region`. Signatures must use the same region. */
    readonly region: string
    readonly storage: string
    readonly resources: Resources
  }
}

export interface Resources {
  readonly requests: { readonly cpu: string; readonly memory: string }
  readonly limits: { readonly memory: string }
}

export const appConfig = {
  name: 'miniplan',
  stackName: 'Miniplan',
  appPort: 3000,
  nodePort: 30210,
  hostPort: 4210,
  registryPort: 5030,
  replicas: 1,
  strategy: 'Recreate',
  publish: 'none',
  env: {},
  keyPage: true,
  secretKeys: [] as readonly string[],
  resources: {
    requests: { cpu: '50m', memory: '64Mi' },
    limits: { memory: '256Mi' },
  },
  postgres: {
    image: 'postgres:18.7',
    user: 'miniplan',
    database: 'miniplan',
    storage: '1Gi',
    resources: {
      requests: { cpu: '50m', memory: '128Mi' },
      limits: { memory: '384Mi' },
    },
  },
  garage: {
    image: 'dxflrs/garage:v2.6.0',
    bucket: 'drafts',
    region: 'garage',
    storage: '1Gi',
    resources: {
      requests: { cpu: '20m', memory: '64Mi' },
      limits: { memory: '256Mi' },
    },
  },
} satisfies AppConfig

const dnsLabel = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/
const envKey = /^[A-Z][A-Z0-9_]*$/

if (!dnsLabel.test(appConfig.name) || appConfig.name.length > 40) {
  throw new Error(`app name must be a DNS label of at most 40 characters, got ${appConfig.name}`)
}
for (const [label, port] of [
  ['appPort', appConfig.appPort],
  ['hostPort', appConfig.hostPort],
  ['registryPort', appConfig.registryPort],
] as const) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${label} is out of range: ${port}`)
  }
}
if (!Number.isInteger(appConfig.nodePort) || appConfig.nodePort < 30000 || appConfig.nodePort > 32767) {
  throw new Error(`nodePort must be 30000-32767, got ${appConfig.nodePort}`)
}
if (appConfig.replicas < 1) throw new Error('replicas must be at least 1')
if (new Set(appConfig.secretKeys).size !== appConfig.secretKeys.length) {
  throw new Error('secretKeys contains a duplicate')
}
for (const key of appConfig.secretKeys) {
  if (!envKey.test(key)) throw new Error(`secret key is not an env var name: ${key}`)
}
