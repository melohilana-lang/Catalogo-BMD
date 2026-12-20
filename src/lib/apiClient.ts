import { auth } from './firebase.ts';

// Hold custom B2B/Admin Bearer token strictly in JS memory (never localStorage/sessionStorage)
let memoryBearerToken: string | null = null;

export function setSessionToken(token: string | null): void {
  memoryBearerToken = token;
}

export function getSessionToken(): string | null {
  return memoryBearerToken;
}

async function resolveAuthHeader(): Promise<string | null> {
  if (memoryBearerToken) {
    return `Bearer ${memoryBearerToken}`;
  }
  await auth.authStateReady();
  const fbUser = auth.currentUser;
  if (fbUser) {
    const idToken = await fbUser.getIdToken();
    return `Bearer ${idToken}`;
  }
  return null;
}

export async function apiRequest<T = unknown>(
  url: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers);
  if (typeof options.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const authHeader = await resolveAuthHeader();
  if (authHeader && !headers.has('Authorization')) {
    headers.set('Authorization', authHeader);
  }

  const res = await fetch(url, { ...options, headers });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = { error: text || 'Resposta inválida do servidor.' };
  }

  if (!res.ok) {
    const message =
      (typeof data['error'] === 'string' && data['error']) ||
      `Erro HTTP ${res.status}`;
    throw new Error(message);
  }

  return data as T;
}
