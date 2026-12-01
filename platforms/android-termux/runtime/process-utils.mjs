/** Small, independently tested helpers for reading Linux /proc process entries. */
export function isPidEntry(value) {
  return typeof value === 'string' && /^\d+$/.test(value)
}

export function formatPidFile(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new TypeError('PID must be a positive safe integer')
  return String(pid) + '\n'
}
