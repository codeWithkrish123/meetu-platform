export function getApiBaseUrl(): string {
  const raw = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";
  return raw.replace(/\/+$/, "");
}

export function getSocketBaseUrl(): string {
  const raw = process.env.NEXT_PUBLIC_SOCKET_URL || getApiBaseUrl();
  return raw.replace(/\/+$/, "");
}
