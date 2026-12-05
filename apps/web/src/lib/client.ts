"use client";
import { useCallback, useEffect, useState } from "react";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public field?: string,
  ) {
    super(message);
  }
}

const PUBLIC = ["/login", "/signup", "/forgot", "/reset", "/invite", "/till"];

/** Calls the Go API through the same origin (/api is proxied by Next.js). */
export async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: init?.method ?? "GET",
      headers: init?.body !== undefined ? { "content-type": "application/json" } : undefined,
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
      credentials: "same-origin",
    });
  } catch {
    throw new ApiError(0, "network", "Could not reach Restrodine. Check your connection and try again.");
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = (json as { error?: { code?: string; message?: string; field?: string } }).error;
    if (typeof window !== "undefined") {
      const here = window.location.pathname;
      if (res.status === 401 && !PUBLIC.some((p) => here.startsWith(p)) && here !== "/" && here !== "/pricing") {
        window.location.href = `/login?next=${encodeURIComponent(here + window.location.search)}`;
      }
      if (res.status === 403 && e?.code === "email_unverified" && !here.startsWith("/verify")) {
        window.location.href = "/verify";
      }
      if (res.status === 403 && e?.code === "two_factor_required" && !here.startsWith("/security")) {
        window.location.href = "/security";
      }
      // The subscription ended: everything except billing and settings is closed.
      if (res.status === 402 && here.startsWith("/app") && !here.startsWith("/app/billing")) {
        window.location.href = "/app/billing?expired=1";
      }
    }
    throw new ApiError(res.status, e?.code ?? "error", e?.message ?? `Request failed (${res.status}).`, e?.field);
  }
  return json as T;
}

/** Load data on mount, with reload. */
export function useApi<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    if (!path) return;
    setLoading(true);
    try {
      setData(await api<T>(path));
      setError(null);
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setLoading(false);
    }
  }, [path]);
  useEffect(() => {
    void load();
  }, [load]);
  return { data, error, loading, reload: load, setData };
}

/** Field errors from the API, keyed by field name, plus a message for anything else. */
export function useFormError() {
  const [err, setErr] = useState<ApiError | null>(null);
  return {
    /** An API error, or a local check: { field, message }. */
    set: (e: unknown) => {
      if (e instanceof ApiError) return setErr(e);
      const local = e as { field?: string; message?: string } | null;
      setErr(local?.message ? new ApiError(400, "invalid_input", local.message, local.field) : new ApiError(0, "error", "Something went wrong."));
    },
    clear: () => setErr(null),
    field: (name: string) => (err?.field === name ? err.message : null),
    general: err && !err.field ? err.message : null,
    /** Any error, field or not: for a message near a fixed save button. */
    any: err?.message ?? null,
  };
}
