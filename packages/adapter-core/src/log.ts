export interface Logger {
  debug(msg: string, ...rest: unknown[]): void
  info(msg: string, ...rest: unknown[]): void
  warn(msg: string, ...rest: unknown[]): void
  error(msg: string, ...rest: unknown[]): void
}

export function consoleLogger(prefix: string): Logger {
  return {
    debug: (msg, ...rest) => console.debug(prefix, msg, ...rest),
    info: (msg, ...rest) => console.info(prefix, msg, ...rest),
    warn: (msg, ...rest) => console.warn(prefix, msg, ...rest),
    error: (msg, ...rest) => console.error(prefix, msg, ...rest),
  }
}

export const silentLogger: Logger = { debug() {}, info() {}, warn() {}, error() {} }
