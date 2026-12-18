export class UnauthorizedError extends Error {
  constructor(message = 'PIN required') {
    super(message);
    this.name = 'UnauthorizedError';
  }
}

export class OfflineNetworkError extends Error {
  constructor(message = 'Server unreachable (offline mode)') {
    super(message);
    this.name = 'OfflineNetworkError';
  }
}

type AuthListener = () => void;
const unauthorizedListeners = new Set<AuthListener>();

export function onUnauthorized(cb: AuthListener): () => void {
  unauthorizedListeners.add(cb);
  return () => unauthorizedListeners.delete(cb);
}

type ConnectivityListener = (online: boolean) => void;
const connectivityListeners = new Set<ConnectivityListener>();
let serverReachableState = true;

export function isServerReachable(): boolean {
  return serverReachableState;
}

export function setServerReachable(online: boolean): void {
  if (serverReachableState !== online) {
    serverReachableState = online;
    connectivityListeners.forEach((cb) => cb(online));
  }
}

export function onConnectivityChange(cb: ConnectivityListener): () => void {
  connectivityListeners.add(cb);
  return () => connectivityListeners.delete(cb);
}

export async function apiFetch<T>(
  url: string,
  init?: RequestInit & { timeoutMs?: number }
): Promise<T> {
  const timeoutMs = init?.timeoutMs ?? 12000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      ...init,
      credentials: 'same-origin',
      headers: {
        ...(init?.body && !(init.body instanceof FormData)
          ? { 'Content-Type': 'application/json' }
          : {}),
        ...(init?.headers || {}),
      },
      signal: controller.signal,
    });

    setServerReachable(true);

    if (res.status === 401) {
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        requiresPin?: boolean;
      };
      if (data.requiresPin) {
        unauthorizedListeners.forEach((cb) => cb());
      }
      throw new UnauthorizedError(data.error || 'Authentication required');
    }

    if (!res.ok) {
      const errJson = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
      };
      throw new Error(
        errJson.error || errJson.message || `Request failed (${res.status})`
      );
    }

    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof UnauthorizedError) throw err;
    if (
      err instanceof TypeError ||
      (err instanceof DOMException && err.name === 'AbortError')
    ) {
      setServerReachable(false);
      throw new OfflineNetworkError();
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export function normalizeScannedTag(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/\/t\/([^/?#]+)/i);
  if (match) {
    return decodeURIComponent(match[1]).trim();
  }
  return trimmed;
}
