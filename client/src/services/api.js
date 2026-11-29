const configuredApiUrl = (import.meta.env.VITE_API_URL || "http://localhost:5000/api").replace(/\/+$/, "");
export const API_BASE_URL = configuredApiUrl.endsWith("/api") ? configuredApiUrl : `${configuredApiUrl}/api`;
export const API_ORIGIN = new URL(API_BASE_URL).origin;

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

function requestUrl(path) {
  const cleanPath = `/${String(path).replace(/^\/+/, "")}`.replace(/^\/api(?=\/|$)/, "");
  return `${API_BASE_URL}${cleanPath}`;
}

export async function apiRequest(path, { method = "GET", body, headers, ...options } = {}) {
  const requestHeaders = new Headers(headers || {});
  requestHeaders.set("Accept", "application/json");
  const isFormData = typeof FormData !== "undefined" && body instanceof FormData;
  if (body !== undefined && !isFormData) requestHeaders.set("Content-Type", "application/json");

  let response;
  try {
    response = await fetch(requestUrl(path), {
      ...options,
      method,
      headers: requestHeaders,
      credentials: "include",
      body: body === undefined ? undefined : isFormData ? body : JSON.stringify(body),
    });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new ApiError(
      "Cannot reach the LedgerGuard API. Check VITE_API_URL and the backend CLIENT_URL setting.",
      0
    );
  }

  const data = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(data?.message || `Request failed with status ${response.status}.`, response.status);
  }
  return data;
}

export function pingHealth(options = {}) {
  return apiRequest("/health", options);
}
