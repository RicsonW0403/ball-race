// Thin fetch wrapper for the admin API. Errors carry the server's message and status.

export class ApiError extends Error {
  readonly status: number
  /** The server's machine-readable reason, when it gives one (e.g. 'verify_email'). */
  readonly code: string | undefined
  constructor(status: number, message: string, code?: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

async function request<T>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string }
  if (!res.ok) throw new ApiError(res.status, data.error ?? `${method} ${url}: HTTP ${res.status}`, data.code)
  return data as T
}

export const api = {
  get: <T>(url: string) => request<T>('GET', url),
  post: <T>(url: string, body: unknown = {}, headers?: Record<string, string>) => request<T>('POST', url, body, headers),
  put: <T>(url: string, body: unknown) => request<T>('PUT', url, body),
}
