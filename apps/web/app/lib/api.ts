export class AuthError extends Error {}

/** Fetch from the API through the /api proxy. Throws AuthError when the session is missing. */
export async function api<T = unknown>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`/api${path}`, { credentials: "same-origin", ...init });
  if (r.status === 401) throw new AuthError("sign in with your invite link");
  const body = r.headers.get("content-type")?.includes("json") ? await r.json() : await r.text();
  if (!r.ok) {
    const msg = typeof body === "object" && body ? (body as { message?: unknown }).message : body;
    throw Object.assign(new Error(Array.isArray(msg) ? msg.join("; ") : String(msg ?? r.status)), { status: r.status, body });
  }
  return body as T;
}

export const postJson = <T = unknown>(path: string, data: unknown) =>
  api<T>(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
