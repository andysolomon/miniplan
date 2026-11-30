# Wire-compatible with the Postplan CLI

miniplan speaks the HTTP protocol of `postplan@0.0.6` instead of defining its own API, and it has no CLI of its own. The unmodified upstream CLI is both the client and the acceptance suite. Postplan publishes no protocol spec, so the MIT-licensed server source in its npm tarball is our behavioural spec: we port behaviour to Effect and keep the MIT notice.

This is why route names, JSON field names, error statuses and environment variable names follow Postplan even where a fresh design would choose differently.

## Considered Options

- **Our own API and CLI.** Cleaner names, but we would have to write a client, and nothing outside our own tests would tell us the service is right.
- **Clean-room from the README.** No reading of upstream source, but the HTML Policy alone is about 20 KB of rules we would be guessing at.

## Consequences

- Upgrading past `0.0.6` is a deliberate change: pin the CLI version in the end-to-end suite and move it on purpose.
- Deferred features must fail the way upstream fails when they are switched off, because the CLI interprets those failures.
