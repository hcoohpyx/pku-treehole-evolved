import type { FilterSettings, Settings, UserData } from './model';

export const DEFAULT_FILTERS: FilterSettings = {
  excludeKeywords: [],
  dateFrom: '',
  dateTo: '',
  minLength: null,
  maxLength: null,
};

export const DEFAULT_SETTINGS: Settings = {
  version: 1,
  features: {
    search: true,
    favorites: true,
    hidden: true,
    copy: true,
    appearance: true,
  },
  filters: { ...DEFAULT_FILTERS },
  savedRules: [],
  theme: {
    mode: 'light',
    backgroundColor: '#f5f6f8',
    textColor: '#24292f',
    cardColor: '#ffffff',
    replyColor: '#f0f2f5',
    compact: false,
  },
};

export const DEFAULT_FOLDER_ID = 'default';

export const DEFAULT_USER_DATA: UserData = {
  version: 1,
  folders: [
    {
      id: DEFAULT_FOLDER_ID,
      name: '默认收藏夹',
      createdAt: 0,
      posts: [],
    },
  ],
  hiddenPostIds: [],
};
