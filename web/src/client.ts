import { persist } from './native';

/** Anonymous per-browser id, used only for per-user request limits on the server. */
export function clientId(): string {
  try {
    let id = localStorage.getItem('dealwise.client');
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem('dealwise.client', id);
      persist('dealwise.client', id);
    }
    return id;
  } catch {
    return 'no-storage-client';
  }
}

export function loadJson<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function saveJson(key: string, v: unknown) {
  try {
    const s = JSON.stringify(v);
    localStorage.setItem(key, s);
    persist(key, s);
  } catch {
    /* storage full or blocked */
  }
}
