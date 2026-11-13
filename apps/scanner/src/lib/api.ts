export const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";

export class NetworkError extends Error {}

let csrfToken: string | null = null;

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const method = init?.method?.toUpperCase() ?? "GET";
  const headers = new Headers(init?.headers);
  headers.set("Content-Type", "application/json");

  if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
    if (!csrfToken) {
      const response = await fetch(`${API_URL}/api/csrf-token`, { credentials: "include" });
      if (!response.ok) throw new NetworkError("Không lấy được CSRF token từ API.");
      csrfToken = ((await response.json()) as { token?: string }).token ?? null;
    }
    if (!csrfToken) throw new NetworkError("CSRF token không hợp lệ.");
    headers.set("X-CSRF-Token", csrfToken);
  }

  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, { ...init, headers, credentials: "include", signal: init?.signal ?? AbortSignal.timeout(10000) });
  } catch {
    throw new NetworkError(`Không kết nối được API tại ${API_URL}.`);
  }
  if (response.status === 204) return undefined as T;
  if (!response.ok) {
    const text = await response.text();
    try {
      const body = JSON.parse(text) as { message?: string; error?: string };
      throw new Error(body.message ?? body.error ?? text);
    } catch (error) {
      if (error instanceof SyntaxError) throw new Error(text);
      throw error;
    }
  }
  return response.json() as Promise<T>;
}
