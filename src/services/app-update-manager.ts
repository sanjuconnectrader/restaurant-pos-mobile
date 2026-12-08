import Constants from 'expo-constants';
import { nativeApplicationVersion, nativeBuildVersion } from 'expo-application';
import * as FileSystem from 'expo-file-system/legacy';
import * as IntentLauncher from 'expo-intent-launcher';
import * as Linking from 'expo-linking';
import * as SecureStore from 'expo-secure-store';
import { Alert, Platform } from 'react-native';
import { create } from 'zustand';

const LATEST_RELEASE_URL = 'https://api.github.com/repos/sanjuconnectrader/restaurant-pos-mobile/releases/latest';
const CHECK_INTERVAL_MS = 30 * 60 * 1000;
const APK_MIME_TYPE = 'application/vnd.android.package-archive';
const FLAG_GRANT_READ_URI_PERMISSION = 1;

type GitHubRelease = {
  tag_name: string;
  html_url: string;
  body: string | null;
  published_at: string;
  assets: { name: string; browser_download_url: string }[];
};

export type ReleasePolicy = { mandatory: boolean; minimumVersion: string | null; notes: string };

type UpdatePhase = 'hidden' | 'available' | 'downloading' | 'opening' | 'error';

type AppUpdateState = {
  phase: UpdatePhase;
  progress: number;
  release: GitHubRelease | null;
  error: string | null;
  showRelease: (release: GitHubRelease) => void;
  setProgress: (progress: number) => void;
  setPhase: (phase: UpdatePhase) => void;
  setError: (error: string) => void;
  dismiss: () => void;
};

let dismissedReleaseTag: string | null = null;
let dismissedUntil = 0;
let dismissalLoaded: Promise<void> | null = null;

export const useAppUpdate = create<AppUpdateState>((set) => ({
  phase: 'hidden',
  progress: 0,
  release: null,
  error: null,
  showRelease: (release) => set({ phase: 'available', progress: 0, release, error: null }),
  setProgress: (progress) => set({ progress }),
  setPhase: (phase) => set({ phase, error: null }),
  setError: (error) => set({ phase: 'error', error }),
  dismiss: () => set((state) => {
    if (state.release && !releasePolicy(state.release).mandatory) {
      dismissedReleaseTag = state.release.tag_name;
      dismissedUntil = Date.now() + 24 * 60 * 60 * 1000;
      void SecureStore.setItemAsync('serveflow_update_reminder', JSON.stringify({ tag: dismissedReleaseTag, until: dismissedUntil })).catch(() => {});
    }
    return { phase: 'hidden', progress: 0, release: null, error: null };
  }),
}));

let lastCheckedAt = 0;
let activeCheck: Promise<void> | null = null;
let activeDownload: Promise<void> | null = null;

async function fetchLatestRelease() {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);
    try {
      const response = await fetch(`${LATEST_RELEASE_URL}?t=${Date.now()}`, {
        signal: controller.signal,
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
      });
      if (response.status >= 500 && attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 500 * (2 ** attempt)));
        continue;
      }
      return response;
    } catch (error) {
      if (attempt === 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500 * (2 ** attempt)));
    } finally {
      clearTimeout(timeout);
    }
  }
  throw new Error('GitHub release check failed.');
}

export const currentAppVersion = nativeApplicationVersion ?? Constants.expoConfig?.version ?? '0.0.0';
export const currentBuildVersion = nativeBuildVersion ?? 'unknown';

export function releasePolicy(release: GitHubRelease | null): ReleasePolicy {
  const body = release?.body ?? '';
  const marker = body.match(/<!--\s*serveflow-update:\s*(\{[^]*?\})\s*-->/i);
  let mandatory = false;
  let minimumVersion: string | null = null;
  if (marker) {
    try {
      const config = JSON.parse(marker[1]) as { mandatory?: unknown; minimumVersion?: unknown };
      mandatory = config.mandatory === true;
      if (typeof config.minimumVersion === 'string' && versionNumbers(config.minimumVersion)) {
        minimumVersion = config.minimumVersion;
      }
    } catch { /* An invalid policy marker is ignored and treated as optional. */ }
  }
  const notes = body.replace(/<!--\s*serveflow-update:[^]*?-->/i, '').trim();
  return { mandatory, minimumVersion, notes };
}

function versionNumbers(value: string) {
  const match = value.trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  return match ? match.slice(1).map(Number) : null;
}

export function isNewerVersion(candidate: string, current: string) {
  const next = versionNumbers(candidate);
  const installed = versionNumbers(current);
  if (!next || !installed) return false;
  for (let index = 0; index < 3; index += 1) {
    if (next[index] !== installed[index]) return next[index] > installed[index];
  }
  return false;
}

export function shouldRequireUpdate(release: GitHubRelease | null, current = currentAppVersion) {
  const policy = releasePolicy(release);
  return policy.mandatory && (!policy.minimumVersion || isNewerVersion(policy.minimumVersion, current));
}

function releaseApk(release: GitHubRelease | null) {
  if (!release) return undefined;
  const expectedName = `serveflow-pos-${release.tag_name}.apk`.toLowerCase();
  return release.assets.find((asset) => asset.name.toLowerCase() === expectedName && asset.browser_download_url.startsWith('https://github.com/'));
}

export function latestVersionLabel(release: GitHubRelease | null) {
  return release?.tag_name.replace(/^v/i, '') ?? '';
}

export async function openUpdateRelease() {
  const release = useAppUpdate.getState().release;
  if (release) await Linking.openURL(release.html_url);
}

export function downloadAndInstallUpdate() {
  if (activeDownload) return activeDownload;

  const release = useAppUpdate.getState().release;
  const apk = releaseApk(release);
  if (!release || !apk || !FileSystem.cacheDirectory) {
    useAppUpdate.getState().setError('The APK download is unavailable. Try opening the release page instead.');
    return Promise.resolve();
  }

  const version = latestVersionLabel(release).replace(/[^0-9A-Za-z.-]/g, '-');
  const destination = `${FileSystem.cacheDirectory}ServeFlow-POS-v${version}.apk`;
  useAppUpdate.getState().setPhase('downloading');

  activeDownload = (async () => {
    const task = FileSystem.createDownloadResumable(
      apk.browser_download_url,
      destination,
      {},
      ({ totalBytesWritten, totalBytesExpectedToWrite }) => {
        if (totalBytesExpectedToWrite <= 0) return;
        useAppUpdate.getState().setProgress(
          Math.min(1, totalBytesWritten / totalBytesExpectedToWrite),
        );
      },
    );

    const result = await task.downloadAsync();
    if (!result?.uri) throw new Error('The APK download did not complete.');

    useAppUpdate.getState().setProgress(1);
    useAppUpdate.getState().setPhase('opening');
    await SecureStore.setItemAsync('serveflow_update_pending', latestVersionLabel(release));
    const contentUri = await FileSystem.getContentUriAsync(result.uri);
    await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
      data: contentUri,
      flags: FLAG_GRANT_READ_URI_PERMISSION,
      type: APK_MIME_TYPE,
    });
    useAppUpdate.getState().setPhase('available');
  })()
    .catch(() => {
      useAppUpdate.getState().setError(
        'The update could not be installed. Check your connection and allow ServeFlow POS to install unknown apps, then try again.',
      );
    })
    .finally(() => {
      activeDownload = null;
    });

  return activeDownload;
}

async function runCheck(interactive: boolean) {
  if (Platform.OS !== 'android') {
    if (interactive) Alert.alert('Android updates only', 'APK updates are available on Android devices.');
    return;
  }

  try {
    const response = await fetchLatestRelease();

    if (response.status === 404) {
      if (interactive) Alert.alert('No release available', 'No APK release has been published yet.');
      return;
    }
    if (!response.ok) throw new Error(`GitHub returned ${response.status}`);

    const release = await response.json() as GitHubRelease;
    if (!isNewerVersion(release.tag_name, currentAppVersion)) {
      if (interactive) Alert.alert('App is up to date', `Version ${currentAppVersion} is the latest version.`);
      return;
    }

    if (!release.tag_name || !release.html_url.startsWith('https://github.com/sanjuconnectrader/restaurant-pos-mobile/releases/') || !releaseApk(release)) {
      if (interactive) Alert.alert('Update unavailable', 'The latest release does not contain an APK.');
      return;
    }

    if (release.tag_name === dismissedReleaseTag && Date.now() < dismissedUntil && !releasePolicy(release).mandatory) return;

    useAppUpdate.getState().showRelease(release);
  } catch {
    if (interactive) Alert.alert('Update check failed', 'Check your internet connection and try again.');
  }
}

export function checkForAppUpdate({ force = false, interactive = false } = {}) {
  if (!force && Date.now() - lastCheckedAt < CHECK_INTERVAL_MS) return Promise.resolve();
  if (activeCheck) return activeCheck;

  lastCheckedAt = Date.now();
  dismissalLoaded ||= Promise.all([
    SecureStore.getItemAsync('serveflow_update_reminder'),
    SecureStore.getItemAsync('serveflow_update_pending'),
  ]).then(async ([storedReminder, pendingVersion]) => {
    if (pendingVersion && !isNewerVersion(pendingVersion, currentAppVersion)) {
      const previous = await SecureStore.getItemAsync('serveflow_update_history');
      let history: string[] = [];
      try { history = previous ? JSON.parse(previous) as string[] : []; } catch { history = []; }
      if (Array.isArray(history) && !history.includes(pendingVersion)) {
        await SecureStore.setItemAsync('serveflow_update_history', JSON.stringify([pendingVersion, ...history].slice(0, 10)));
      }
      await SecureStore.deleteItemAsync('serveflow_update_pending');
    }
    const stored = storedReminder;
    if (!stored) return;
    try {
      const reminder = JSON.parse(stored) as { tag?: unknown; until?: unknown };
      if (typeof reminder.tag === 'string' && typeof reminder.until === 'number' && reminder.until > Date.now()) {
        dismissedReleaseTag = reminder.tag;
        dismissedUntil = reminder.until;
      } else {
        void SecureStore.deleteItemAsync('serveflow_update_reminder');
      }
    } catch { void SecureStore.deleteItemAsync('serveflow_update_reminder'); }
  }).catch(() => {});
  activeCheck = dismissalLoaded.then(() => runCheck(interactive)).finally(() => { activeCheck = null; });
  return activeCheck;
}

export async function getInstalledUpdateHistory(): Promise<string[]> {
  try {
    const raw = await SecureStore.getItemAsync('serveflow_update_history');
    const history = raw ? JSON.parse(raw) as unknown : [];
    return Array.isArray(history) ? history.filter((version): version is string => typeof version === 'string') : [];
  } catch { return []; }
}
