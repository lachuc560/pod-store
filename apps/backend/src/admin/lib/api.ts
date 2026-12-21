import { useCallback, useEffect, useRef, useState } from "react"

export class ApiError extends Error {
  readonly status: number
  readonly body: Record<string, unknown>
  constructor(status: number, message: string, body: Record<string, unknown>) {
    super(message)
    this.status = status
    this.body = body
  }
}

export async function adminApi<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, {
      method: options.method || "GET",
      credentials: "include",
      headers: options.body === undefined ? undefined : { "Content-Type": "application/json" },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    })
  } catch {
    throw new ApiError(0, "The server did not answer. Check your connection, then try again.", {})
  }
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    const message =
      typeof json.error === "string"
        ? json.error
        : typeof json.message === "string"
          ? json.message
          : res.status === 401
            ? "Your session ended. Sign in again."
            : `The server returned an error (${res.status}).`
    throw new ApiError(res.status, message, json)
  }
  return json as T
}

export async function adminUpload<T>(path: string, formData: FormData): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, {
      method: "POST",
      credentials: "include",
      body: formData,
    })
  } catch {
    throw new ApiError(0, "The server did not answer. Check your connection, then try again.", {})
  }
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    const message =
      typeof json.error === "string"
        ? json.error
        : typeof json.message === "string"
          ? json.message
          : `Upload failed (${res.status}).`
    throw new ApiError(res.status, message, json)
  }
  return json as T
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : "Something went wrong."
}

/** Loads `path` and reloads when it changes. Keeps the old data on screen while reloading. */
export function useAdminData<T>(path: string | null): {
  data: T | null
  error: string | null
  loading: boolean
  reload: () => Promise<void>
} {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({
    data: null,
    error: null,
    loading: true,
  })
  const latest = useRef(0)
  const reload = useCallback(async () => {
    if (!path) return
    const call = ++latest.current
    setState((s) => ({ ...s, loading: true }))
    try {
      const data = await adminApi<T>(path)
      if (call === latest.current) setState({ data, error: null, loading: false })
    } catch (err) {
      // A slow, older answer must never replace a newer one.
      if (call === latest.current) setState((s) => ({ ...s, error: errorText(err), loading: false }))
    }
  }, [path])
  useEffect(() => {
    void reload()
    return () => {
      latest.current++
    }
  }, [reload])
  return { ...state, reload }
}

/** Text that settles before it is used in a query. */
export function useDebounced(value: string, ms = 300): string {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return settled
}
