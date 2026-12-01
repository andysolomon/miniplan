import { createHash, randomBytes } from "node:crypto"

/** Lowercase hex SHA-256. API Keys are stored only as this hash. Upstream's `sha256`. */
export const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex")

/** `bytes` random bytes as base64url. Upstream's `randomToken`. */
export const randomToken = (bytes = 32): string => randomBytes(bytes).toString("base64url")
