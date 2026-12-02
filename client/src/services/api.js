import { signRequestPayload } from "../crypto/payloadSigner.js";

const configuredApiUrl = (import.meta.env.VITE_API_URL || "http://localhost:5000/api").replace(/\/+$/, "");
export const API_BASE_URL = configuredApiUrl.endsWith("/api") ? configuredApiUrl : `${configuredApiUrl}/api`;
export const API_ORIGIN = new URL(API_BASE_URL).origin;

const UNSIGNED_MUTATION_PATHS = new Set([
  "/auth/login",
  "/auth/register-tenant",
  "/auth/logout",
  "/auth/signing-key",
]);

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

function normalizePath(path) {
  return `/${String(path).replace(/^\/+/, "")}`.replace(/^\/api(?=\/|$)/, "");
}

function requestUrl(path) {
  return `${API_BASE_URL}${normalizePath(path)}`;
}

export async function apiRequest(path, { method = "GET", body, headers, ...options } = {}) {
  const normalizedMethod = method.toUpperCase();
  const cleanPath = normalizePath(path);
  const url = requestUrl(path);
  const requestHeaders = new Headers(headers || {});
  requestHeaders.set("Accept", "application/json");
  const isFormData = typeof FormData !== "undefined" && body instanceof FormData;
  const serializedBody = body === undefined ? undefined : isFormData ? body : JSON.stringify(body);
  if (body !== undefined && !isFormData) requestHeaders.set("Content-Type", "application/json");

  if (
    ["POST", "PUT", "PATCH", "DELETE"].includes(normalizedMethod) &&
    !isFormData &&
    !UNSIGNED_MUTATION_PATHS.has(cleanPath.split("?")[0])
  ) {
    const pathname = new URL(url).pathname;
    const sigHeaders = await signRequestPayload({
      method: normalizedMethod,
      pathname,
      serializedBody: serializedBody || "",
    }).catch(() => ({}));
    for (const [key, value] of Object.entries(sigHeaders)) {
      requestHeaders.set(key, value);
    }
  }

  let response;
  try {
    response = await fetch(url, {
      ...options,
      method: normalizedMethod,
      headers: requestHeaders,
      credentials: "include",
      body: serializedBody,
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
