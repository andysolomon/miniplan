import type { UploadLimits } from "../config.ts"

export const FLAGS = {
  largeUploads: "large-uploads",
  customUrls: "custom-urls"
} as const

export interface UploadCapabilities {
  readonly flags: ReadonlyArray<string>
  readonly maxBytes: number
  readonly maxPages: number
  readonly customUrls: boolean
}

export const uploadCapabilities = (flags: ReadonlyArray<string>, limits: UploadLimits): UploadCapabilities => ({
  flags,
  maxBytes: flags.includes(FLAGS.largeUploads) ? limits.largeBytes : limits.accountBytes,
  maxPages: limits.maxPages,
  customUrls: flags.includes(FLAGS.customUrls)
})

export const uploadBodyLimit = (maxBytes: number): number => maxBytes * 6 + 1024 * 1024
