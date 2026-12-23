import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, statSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const tracked = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
  cwd: root,
  encoding: "utf8"
}).split("\n").filter((file) => file !== "" && existsSync(join(root, file)) && statSync(join(root, file)).isFile())
const read = (file) => readFileSync(join(root, file), "utf8")
const json = (file) => JSON.parse(read(file))
const list = (items) => `\n  ${items.join("\n  ")}\n`

const pins = [
  { match: (name) => name === "effect" || name.startsWith("@effect/"), version: "4.1.7" },
  { match: (name) => name === "alchemy" || name.startsWith("@alchemy.run/"), version: "2.0.0-beta.87" }
]
const manifests = tracked.filter((file) => file === "package.json" || file.endsWith("/package.json"))
const source = tracked.filter((file) => /\.(ts|mts|mjs)$/.test(file))

test("effect and alchemy packages are pinned to one exact version; an upgrade is its own change", () => {
  const wrong = []
  const direct = new Set()
  for (const file of manifests) {
    const manifest = json(file)
    for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
      for (const [name, range] of Object.entries(manifest[field] ?? {})) {
        const pin = pins.find((candidate) => candidate.match(name))
        if (pin === undefined) continue
        direct.add(name)
        if (range !== pin.version) wrong.push(`${file}: ${name} is "${range}", expected "${pin.version}"`)
      }
    }
  }
  for (const [, name, version] of read("pnpm-lock.yaml").matchAll(/^ {2}'?((?:@[\w.-]+\/)?[\w.-]+)@([^(:']+)[^:]*'?:$/gm)) {
    const pin = pins.find((candidate) => candidate.match(name))
    if (pin !== undefined && direct.has(name) && version !== pin.version) {
      wrong.push(`pnpm-lock.yaml: ${name}@${version}, expected ${pin.version}`)
    }
  }
  assert.deepEqual(wrong, [], list(wrong))
})

test("relative imports end in .ts, because Node runs the source directly", () => {
  const wrong = []
  const allowed = /\.(ts|mts|mjs|js|json|html|css)$/
  for (const file of source) {
    const text = read(file)
    for (const [, specifier] of text.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|^\s*import\s+)["'](\.{1,2}\/[^"']*)["']/gm)) {
      if (!allowed.test(specifier)) wrong.push(`${file}: "${specifier}"`)
    }
  }
  assert.deepEqual(wrong, [], list(wrong))
})

test("infra is Alchemy only: no kind config, Helm chart or YAML manifest", () => {
  const allowed = (file) => file.startsWith(".github/") || file === "pnpm-lock.yaml" || file === "pnpm-workspace.yaml"
  const wrong = tracked.filter((file) =>
    (/\.ya?ml$/.test(file) && !allowed(file)) || /(^|\/)(Chart\.yaml|helmfile\.[\w.]+|kustomization\.[\w.]+)$/.test(file)
  )
  assert.deepEqual(wrong, [], `add Kubernetes objects as Kubernetes.Manifest in infra/ instead of:${list(wrong)}`)
})

test("the miniplan CLI has no runtime dependencies", () => {
  const manifest = json("packages/cli/package.json")
  for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
    assert.deepEqual(Object.keys(manifest[field] ?? {}), [], `packages/cli/package.json ${field}`)
  }
  const wrong = []
  for (const file of source.filter((name) => name.startsWith("packages/cli/src/"))) {
    for (const [, specifier] of read(file).matchAll(/\bfrom\s+["']([^"']+)["']/g)) {
      if (!specifier.startsWith("node:") && !specifier.startsWith(".")) wrong.push(`${file}: "${specifier}"`)
    }
  }
  assert.deepEqual(wrong, [], list(wrong))
})

test("only DraftStorage imports the S3 client, so bigplan swaps one layer", () => {
  const wrong = source.filter((file) =>
    file.startsWith("apps/") && file !== "apps/server/src/storage/DraftStorage.ts" && /["']@aws-sdk\//.test(read(file))
  )
  assert.deepEqual(wrong, [], list(wrong))
})

test("miniplan never imports Greatplan: app.ts mounts its routes, and nothing else reaches in", () => {
  const wrong = []
  for (const file of source.filter((name) => name.startsWith("apps/server/") && !name.includes("/greatplan/"))) {
    for (const [, specifier] of read(file).matchAll(/["'](\.{1,2}\/[^"']*)["']/g)) {
      const target = join(dirname(file), specifier)
      const mount = file === "apps/server/src/http/app.ts" && target === "apps/server/src/greatplan/routes.ts"
      if (target.includes("/greatplan/") && !mount) wrong.push(`${file}: "${specifier}"`)
    }
  }
  assert.deepEqual(wrong, [], `move what both need to miniplan's side instead of:${list(wrong)}`)
})

test("no test or script replaces process.env, which would detach os.homedir() from HOME", () => {
  const wrong = source.filter((file) => file !== "scripts/repo-rules.test.mjs" && /\bprocess\.env\s*=(?!=)/.test(read(file)))
  assert.deepEqual(wrong, [], `set process.env.HOME instead of replacing process.env in:${list(wrong)}`)
})

test("every mention of the upstream CLI names the same pinned version", () => {
  const versions = new Map()
  for (const file of tracked) {
    if (/\.(png|jpg|ico|lock)$/.test(file) || file === "pnpm-lock.yaml") continue
    for (const [, version] of read(file).matchAll(/postplan@(\d+\.\d+\.\d+)/g)) {
      versions.set(version, [...(versions.get(version) ?? []), file])
    }
  }
  const pinned = /^version=(\S+)$/m.exec(read("scripts/fetch-upstream.sh"))?.[1]
  assert.ok(pinned, "scripts/fetch-upstream.sh sets version=")
  const wrong = [...versions].filter(([version]) => version !== pinned).map(([version, files]) => `${version}: ${files.join(", ")}`)
  assert.deepEqual(wrong, [], `scripts/fetch-upstream.sh pins ${pinned}, but:${list(wrong)}`)
})

test("nothing generated or secret is committed", () => {
  const committed = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).split("\n")
  const wrong = committed.filter((file) =>
    /(^|\/)(node_modules|dist|\.alchemy|\.upstream)\//.test(file) || /(^|\/)\.env(\.(?!example$)[\w.]+)?$/.test(file)
  )
  assert.deepEqual(wrong, [], list(wrong))
})

test("docs name only pnpm scripts, files and ports that exist", () => {
  const scripts = Object.keys(json("package.json").scripts)
  const builtins = new Set(["install", "run", "test", "exec", "add", "dlx", "pack", "publish"])
  const config = read("infra/app.config.ts")
  const ports = ["hostPort", "nodePort", "registryPort"].map((key) => new RegExp(`${key}: (\\d+)`).exec(config)?.[1])
  const wrong = []
  for (const file of tracked.filter((name) => name.endsWith(".md"))) {
    const text = read(file)
    for (const [, script] of text.matchAll(/`pnpm ([a-z][\w:-]*)[^`]*`/g)) {
      if (!scripts.includes(script) && !builtins.has(script)) wrong.push(`${file}: \`pnpm ${script}\` is not a script`)
    }
    for (const [, target] of text.matchAll(/\]\((?!https?:|#|mailto:)([^)#\s]+)(?:#[^)]*)?\)/g)) {
      const copiedAtPack = file === "packages/cli/README.md" && existsSync(join(root, target))
      if (!copiedAtPack && !existsSync(join(root, dirname(file), target))) wrong.push(`${file}: link to ${target} is dead`)
    }
    for (const [, port] of text.matchAll(/127\.0\.0\.1:(\d{4,5})/g)) {
      if (!ports.includes(port) && port !== "3000") wrong.push(`${file}: port ${port} is not in infra/app.config.ts`)
    }
  }
  assert.deepEqual(wrong, [], list(wrong))
})

test("scripts/app.env repeats infra/app.config.ts exactly", () => {
  const config = read("infra/app.config.ts").split("export const appConfig")[1]
  const env = Object.fromEntries(read("scripts/app.env").split("\n").filter(Boolean).map((line) => line.split("=")))
  const value = (key) => new RegExp(`\\b${key}: '?([\\w-]+)'?`).exec(config)?.[1]
  assert.deepEqual(
    { APP_NAME: env.APP_NAME, HOST_PORT: env.HOST_PORT, NODE_PORT: env.NODE_PORT, REGISTRY_PORT: env.REGISTRY_PORT },
    { APP_NAME: value("name"), HOST_PORT: value("hostPort"), NODE_PORT: value("nodePort"), REGISTRY_PORT: value("registryPort") }
  )
})

test("source files carry no comments: put the reason in a test name or the commit message", () => {
  const wrong = []
  const vendored = (file) => /^\.agents\/skills\/formal-[\w-]+\/scripts\/formal\.mjs$/.test(file)
  for (const file of source.filter((name) => !vendored(name))) {
    read(file).split("\n").forEach((line, index) => {
      if (/^\s*(\/\/|\/\*)/.test(line)) wrong.push(`${file}:${index + 1}: ${line.trim().slice(0, 60)}`)
    })
  }
  assert.deepEqual(wrong, [], list(wrong))
})
