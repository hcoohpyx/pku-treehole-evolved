import { browser } from 'wxt/browser';
import { DEFAULT_FOLDER_ID, DEFAULT_SETTINGS, DEFAULT_USER_DATA } from './defaults';
import type { Settings, UserData } from './model';

export const SETTINGS_KEY = 'settings';
export const USER_DATA_KEY = 'userData';

export function normalizeSettings(value?: Partial<Settings> | null): Settings {
  const mode = value?.theme?.mode;
  const commentPosition = value?.theme?.commentPosition;
  return {
    ...structuredClone(DEFAULT_SETTINGS),
    ...value,
    version: 1,
    features: {
      ...DEFAULT_SETTINGS.features,
      ...value?.features,
    },
    filters: {
      ...DEFAULT_SETTINGS.filters,
      ...value?.filters,
    },
    theme: {
      mode:
        mode === 'light' || mode === 'dark' || mode === 'system'
          ? mode
          : DEFAULT_SETTINGS.theme.mode,
      commentPosition:
        commentPosition === 'native' || commentPosition === 'below'
          ? commentPosition
          : DEFAULT_SETTINGS.theme.commentPosition,
      compact: value?.theme?.compact ?? DEFAULT_SETTINGS.theme.compact,
    },
    savedRules: value?.savedRules ?? [],
  };
}

export function normalizeUserData(value?: Partial<UserData> | null): UserData {
  const folders = value?.folders?.length
    ? value.folders
    : structuredClone(DEFAULT_USER_DATA.folders);
  if (!folders.some((folder) => folder.id === DEFAULT_FOLDER_ID)) {
    folders.unshift(structuredClone(DEFAULT_USER_DATA.folders[0]!));
  }
  return {
    version: 1,
    folders,
    hiddenPostIds: value?.hiddenPostIds ?? [],
  };
}

export async function getSettings(): Promise<Settings> {
  const result = await browser.storage.local.get(SETTINGS_KEY);
  return normalizeSettings(result[SETTINGS_KEY] as Partial<Settings> | undefined);
}

export async function saveSettings(settings: Settings): Promise<void> {
  await browser.storage.local.set({ [SETTINGS_KEY]: settings });
}

export async function getUserData(): Promise<UserData> {
  const result = await browser.storage.local.get(USER_DATA_KEY);
  return normalizeUserData(result[USER_DATA_KEY] as Partial<UserData> | undefined);
}

export async function saveUserData(data: UserData): Promise<void> {
  await browser.storage.local.set({ [USER_DATA_KEY]: data });
}
