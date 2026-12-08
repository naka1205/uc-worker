export type LogLevel = 'info' | 'warn' | 'error'

export function logJson(
  level: LogLevel,
  message: string,
  fields: Record<string, unknown> = {}
): void {
  const payload = JSON.stringify({
    level,
    message,
    ts: new Date().toISOString(),
    ...fields
  })
  if (level === 'error') {
    console.error(payload)
  } else if (level === 'warn') {
    console.warn(payload)
  } else {
    console.log(payload)
  }
}
