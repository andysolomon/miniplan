/** A failure to report as one line and exit 1, without a stack trace. */
export class CliError extends Error {}

/** The server could not be reached at all: DNS, TLS, timeouts, refused sockets. */
export class NetworkError extends CliError {}
