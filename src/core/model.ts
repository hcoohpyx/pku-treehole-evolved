import type { SiteCapabilities } from './site-capabilities';

export type ThemeMode = 'light' | 'dark' | 'system';
export type CommentPosition = 'native' | 'below';

export interface FeatureSettings {
  search: boolean;
  favorites: boolean;
  hidden: boolean;
  copy: boolean;
  appearance: boolean;
}

export interface FilterSettings {
  excludeKeywords: string[];
  dateFrom: string;
  dateTo: string;
  minLength: number | null;
  maxLength: number | null;
}

export interface SavedFilterRule {
  id: string;
  name: string;
  filters: FilterSettings;
}

export interface ThemeSettings {
  mode: ThemeMode;
  commentPosition: CommentPosition;
  compact: boolean;
}

export interface Settings {
  version: 1;
  features: FeatureSettings;
  filters: FilterSettings;
  savedRules: SavedFilterRule[];
  theme: ThemeSettings;
}

export interface FavoritePost {
  id: string;
  content: string;
  replies: string[];
  publishedAt: string;
  sourceUrl: string;
  savedAt: number;
}

export interface FavoriteFolder {
  id: string;
  name: string;
  createdAt: number;
  posts: FavoritePost[];
}

export interface UserData {
  version: 1;
  folders: FavoriteFolder[];
  hiddenPostIds: string[];
}

export interface FilterablePost {
  id: string;
  content: string;
  searchText: string;
  date: Date | null;
}

export interface TreeholePost extends FilterablePost {
  isDetail?: boolean;
  row: HTMLElement;
  root: HTMLElement;
  publishedAt: string;
  replyElements: HTMLElement[];
  replyTexts: string[];
  sourceUrl?: string;
}

export type PanelCommand =
  | { type: 'move-launcher'; position: { x: number; y: number } }
  | { type: 'update-settings'; settings: Settings }
  | { type: 'create-folder'; name: string }
  | { type: 'delete-folder'; folderId: string }
  | { type: 'set-active-folder'; folderId: string }
  | {
      type: 'remove-favorite';
      folderId: string;
      postId: string;
    }
  | {
      type: 'move-favorite';
      fromFolderId: string;
      toFolderId: string;
      postId: string;
    }
  | { type: 'restore-hidden'; postId: string }
  | { type: 'stop-auto-load' }
  | { type: 'load-history' }
  | { type: 'retry-hot' }
  | { type: 'open-hot'; pid: number }
  | { type: 'locate'; postId: string };

export interface HotPost {
  pid: number;
  content: string;
}

export interface PanelState {
  launcherPosition?: { x: number; y: number };
  capabilities?: SiteCapabilities;
  settings: Settings;
  data: UserData;
  activeFolderId: string;
  totalPosts: number;
  visiblePosts: number;
  autoLoading: boolean;
  autoLoadMessage: string;
  historyActive: boolean;
  historyComplete: boolean;
  historyProgress: number | null;
  historyPauseReason?: 'stopped' | 'error' | 'filtered' | 'invalid' | null;
  hotStatus: 'loading' | 'ready' | 'error';
  hotError?: string;
  hotPosts: { byLikes: HotPost[]; byReplies: HotPost[]; byFavorites: HotPost[] };
}
