const PREFIX = "[masp]"

export const log = {
  debug: (msg: string, ...rest: unknown[]) => console.debug(PREFIX, msg, ...rest),
  info: (msg: string, ...rest: unknown[]) => console.info(PREFIX, msg, ...rest),
  warn: (msg: string, ...rest: unknown[]) => console.warn(PREFIX, msg, ...rest),
  error: (msg: string, ...rest: unknown[]) => console.error(PREFIX, msg, ...rest),
}

export type Logger = typeof log
