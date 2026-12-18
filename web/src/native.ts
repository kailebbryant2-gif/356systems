import { Capacitor } from '@capacitor/core';
import { Browser } from '@capacitor/browser';
import { LocalNotifications } from '@capacitor/local-notifications';
import { Preferences } from '@capacitor/preferences';
import { Share } from '@capacitor/share';
import { SplashScreen } from '@capacitor/splash-screen';
import { StatusBar, Style } from '@capacitor/status-bar';

/** True inside the iOS/Android app (Capacitor), false on the website. */
export const isNative = Capacitor.isNativePlatform();

/**
 * The app's pages are bundled inside the app, so API calls must go to the server by full URL.
 * Set at build time (web/.env.app → VITE_API_BASE). The website keeps using relative /api paths.
 */
const API_BASE = isNative ? String(import.meta.env.VITE_API_BASE ?? '').replace(/\/+$/, '') : '';
export const apiUrl = (path: string) => API_BASE + path;

// ---------------- Storage ----------------

/** Keys mirrored to native storage, which iOS won't clear the way it can clear web storage. */
const PERSISTED = ['dealwise.pipeline.v1', 'dealwise.finder.form.v1', 'dealwise.client'];

/** On launch, restore saved data from native storage into localStorage (which the app reads). */
async function hydrate() {
  for (const key of PERSISTED) {
    try {
      const { value } = await Preferences.get({ key });
      if (value !== null) localStorage.setItem(key, value);
      else {
        const local = localStorage.getItem(key);
        if (local !== null) await Preferences.set({ key, value: local });
      }
    } catch {
      /* keep whatever localStorage has */
    }
  }
}

/** Called after every localStorage write of a persisted key. */
export function persist(key: string, value: string) {
  if (isNative && PERSISTED.includes(key)) Preferences.set({ key, value }).catch(() => {});
}

// ---------------- Links ----------------

/** Links that open a new tab on the web (Zillow, Street View) open in an in-app browser instead. */
function routeExternalLinks() {
  document.addEventListener(
    'click',
    (e) => {
      const a = (e.target as HTMLElement | null)?.closest?.('a[target="_blank"]') as HTMLAnchorElement | null;
      if (!a?.href || !/^https?:/i.test(a.href)) return;
      e.preventDefault();
      Browser.open({ url: a.href }).catch(() => window.open(a.href, '_blank'));
    },
    true,
  );
}

// ---------------- Sharing ----------------

/** Native share sheet in the app; the browser's share sheet or the clipboard on the web. */
export async function shareText(title: string, text: string): Promise<'shared' | 'copied' | 'cancelled'> {
  try {
    if (isNative) {
      await Share.share({ title, text, dialogTitle: title });
      return 'shared';
    }
    if (navigator.share) {
      await navigator.share({ title, text });
      return 'shared';
    }
    await navigator.clipboard.writeText(text);
    return 'copied';
  } catch {
    return 'cancelled';
  }
}

// ---------------- Follow-up reminders ----------------

export interface Reminder {
  dealId: string;
  date: string; // YYYY-MM-DD
  title: string;
  body: string;
}

/** Stable positive 31-bit id per deal, so a deal's reminder is replaced rather than duplicated. */
const idFor = (s: string) => {
  let h = 7;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return (h & 0x7fffffff) || 1;
};

let asked = false;

/**
 * Schedule a phone notification at 9:00 local time on each deal's follow-up date (app only).
 * Replaces all previously scheduled reminders, so edits and removals take effect.
 */
export async function syncReminders(reminders: Reminder[]) {
  if (!isNative) return;
  try {
    const now = Date.now();
    const due = reminders
      .map((r) => {
        const [y, m, d] = r.date.split('-').map(Number);
        return { ...r, at: new Date(y, (m || 1) - 1, d || 1, 9, 0, 0) };
      })
      .filter((r) => r.at.getTime() > now)
      .slice(0, 60); // iOS keeps at most 64 pending notifications per app
    const pending = await LocalNotifications.getPending();
    if (pending.notifications.length) await LocalNotifications.cancel({ notifications: pending.notifications.map((n) => ({ id: n.id })) });
    if (!due.length) return;
    let perm = await LocalNotifications.checkPermissions();
    if (perm.display === 'prompt' && !asked) {
      asked = true;
      perm = await LocalNotifications.requestPermissions();
    }
    if (perm.display !== 'granted') return;
    await LocalNotifications.schedule({
      notifications: due.map((r) => ({ id: idFor(r.dealId), title: r.title, body: r.body, schedule: { at: r.at }, extra: { dealId: r.dealId } })),
    });
  } catch {
    /* reminders are a convenience; the pipeline still shows the dates */
  }
}

// ---------------- Startup ----------------

export async function startNative() {
  if (!isNative) return;
  document.documentElement.classList.add('native');
  // Never let a slow storage read hold the app on the splash screen.
  await Promise.race([hydrate(), new Promise((r) => setTimeout(r, 1500))]);
  routeExternalLinks();
  StatusBar.setStyle({ style: Style.Light }).catch(() => {});
  // Tapping a reminder opens the pipeline.
  LocalNotifications.addListener('localNotificationActionPerformed', () => {
    window.location.hash = '/pipeline';
  }).catch(() => {});
}

export const hideSplash = () => {
  if (isNative) SplashScreen.hide().catch(() => {});
};
