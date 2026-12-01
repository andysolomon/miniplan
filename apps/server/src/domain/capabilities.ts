import type { UploadLimits } from "../config.ts"

/**
 * Per-Account Flags, stored in `accounts.flags`. miniplan v1 sets none, so
 * both capabilities report as unavailable unless a row is changed by hand.
 */
export const FLAGS = {
  largeUploads: "large-uploads",
  customUrls: "custom-urls"
} as const

/** What an Account may publish. Shared by Check and Upload, so a passing Check means the Upload passes too. */
export interface UploadCapabilities {
  readonly flags: ReadonlyArray<string>
  readonly maxBytes: number
  readonly maxPages: number
  readonly customUrls: boolean
}

/** Upstream's `uploadCapabilities`. */
export const uploadCapabilities = (flags: ReadonlyArray<string>, limits: UploadLimits): UploadCapabilities => ({
  flags,
  maxBytes: flags.includes(FLAGS.largeUploads) ? limits.largeBytes : limits.accountBytes,
  maxPages: limits.maxPages,
  customUrls: flags.includes(FLAGS.customUrls)
})

/**
 * The largest request body read for an HTML budget of `maxBytes`. JSON can
 * spend up to 6 bytes per HTML byte (`<` written as `<`), so 6x accepts
 * any encoding of an in-limit page, and the extra MiB covers the rest of the
 * body. The HTML Policy then enforces the decoded limit. Upstream's
 * `uploadJson` uses the same figure.
 */
export const uploadBodyLimit = (maxBytes: number): number => maxBytes * 6 + 1024 * 1024
