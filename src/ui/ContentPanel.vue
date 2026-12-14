<script setup lang="ts">
import { computed, onBeforeUnmount, ref, toRaw, watch } from 'vue';
import { DEFAULT_FILTERS, DEFAULT_FOLDER_ID } from '../core/defaults';
import { applyDateShortcut, type DateShortcut } from '../core/date-shortcuts';
import { parseDate } from '../core/date-history';
import { getSiteCapabilities } from '../core/site-capabilities';
import launcherIcon from '../../assets/launcher.png?inline';
import { usePanelLayout } from './use-panel-layout';
import type {
  FilterSettings,
  PanelCommand,
  PanelState,
  SavedFilterRule,
  Settings,
  ThemeMode,
  ThemeSettings,
  CommentPosition,
} from '../core/model';

const props = defineProps<{
  state: PanelState;
}>();

const emit = defineEmits<{
  command: [command: PanelCommand];
}>();

const isOpen = ref(false);
const {
  launcher,
  launcherStyle,
  dragging,
  pointerDown,
  pointerMove,
  pointerEnd,
  activate,
} = usePanelLayout(
  isOpen,
  () => props.state.launcherPosition,
  (position) => emit('command', { type: 'move-launcher', position }),
);
const activeTab = ref<'filters' | 'hot' | 'favorites' | 'manage' | 'appearance'>(
  'filters',
);
const hotMetric = ref<'likes' | 'replies' | 'favorites'>('likes');
const excludeInput = ref('');
const dateFrom = ref('');
const dateTo = ref('');
const minLength = ref<string | number>('');
const maxLength = ref<string | number>('');
const ruleName = ref('');
const editingRuleId = ref<string | null>(null);
let filtersBeforeRuleEdit: FilterSettings | null = null;
const folderName = ref('');
const themeMode = ref<ThemeMode>('system');
const commentPosition = ref<CommentPosition>('below');
const compact = ref(false);
const dateShortcutError = ref('');
const dateRangeError = ref('');
const lengthRangeError = ref('');

function quickDate(action: DateShortcut): void {
  const range = applyDateShortcut(action, dateFrom.value, dateTo.value);
  if (!range) {
    dateShortcutError.value = '请先设置有效的起止日期';
    return;
  }
  dateShortcutError.value = '';
  dateFrom.value = range.dateFrom;
  dateTo.value = range.dateTo;
  applyFilters();
}

const showHistoryProgress = computed(
  () =>
    props.state.historyActive &&
    props.state.autoLoading &&
    !props.state.historyComplete,
);
const canResumeHistory = computed(() =>
  Boolean(
    props.state.historyActive &&
    props.state.historyPauseReason &&
    props.state.historyPauseReason !== 'invalid' &&
    !props.state.autoLoading &&
    !props.state.historyComplete,
  ),
);
const capabilities = computed(() => props.state.capabilities ?? getSiteCapabilities());
const activeFolder = computed(
  () =>
    props.state.data.folders.find(
      (folder) => folder.id === props.state.activeFolderId,
    ) ?? props.state.data.folders[0],
);
const visibleHotPosts = computed(() => {
  if (hotMetric.value === 'likes') return props.state.hotPosts.byLikes;
  if (hotMetric.value === 'replies') return props.state.hotPosts.byReplies;
  return props.state.hotPosts.byFavorites;
});

function hotDateLabel(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

const hiddenPostIds = computed(() =>
  [...props.state.data.hiddenPostIds].slice(-100).reverse(),
);
let filterTimer: ReturnType<typeof setTimeout> | undefined;

function readFilterDraft(): FilterSettings {
  return {
    excludeKeywords: excludeInput.value
      .split(/[\s,，;；]+/u)
      .map((keyword) => keyword.trim())
      .filter(Boolean),
    dateFrom: dateFrom.value,
    dateTo: dateTo.value,
    minLength: optionalNumber(minLength.value),
    maxLength: optionalNumber(maxLength.value),
  };
}

function toDateTimeDraft(value: string, end = false): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return `${value}T${end ? '23:59' : '00:00'}`;
}

function syncFilterDraft(filters: FilterSettings): void {
  if (JSON.stringify(readFilterDraft()) === JSON.stringify(filters)) return;
  excludeInput.value = filters.excludeKeywords.join(', ');
  dateFrom.value = toDateTimeDraft(filters.dateFrom);
  dateTo.value = toDateTimeDraft(filters.dateTo, true);
  minLength.value = filters.minLength?.toString() ?? '';
  maxLength.value = filters.maxLength?.toString() ?? '';
}

function syncThemeDraft(theme: ThemeSettings): void {
  themeMode.value = theme.mode;
  commentPosition.value = theme.commentPosition;
  compact.value = theme.compact;
}

watch(
  () => props.state.settings.filters,
  (filters) => {
    if (!editingRuleId.value) syncFilterDraft(filters);
  },
  { deep: true, immediate: true },
);
watch(() => props.state.settings.theme, syncThemeDraft, {
  deep: true,
  immediate: true,
});

function updateSettings(update: (settings: Settings) => void): void {
  const settings = structuredClone(toRaw(props.state.settings));
  update(settings);
  emit('command', { type: 'update-settings', settings });
}

function optionalNumber(value: string | number): number | null {
  if (!String(value).trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.floor(number)) : null;
}

function cancelScheduledFilters(): void {
  if (filterTimer !== undefined) clearTimeout(filterTimer);
  filterTimer = undefined;
}

function validateFilters(filters: FilterSettings): boolean {
  dateRangeError.value = '';
  lengthRangeError.value = '';
  try {
    const from = parseDate(filters.dateFrom);
    const to = parseDate(filters.dateTo);
    if (from && to && from.getTime() > to.getTime()) {
      dateRangeError.value = '开始时间不能晚于结束时间。';
    }
  } catch (error) {
    dateRangeError.value = error instanceof Error ? error.message : '请输入有效日期。';
  }
  if (
    filters.minLength !== null &&
    filters.maxLength !== null &&
    filters.minLength > filters.maxLength
  ) {
    lengthRangeError.value = '最少字数不能大于最多字数。';
  }
  return !dateRangeError.value && !lengthRangeError.value;
}

function applyFilters(): void {
  cancelScheduledFilters();
  dateShortcutError.value = '';
  const filters = readFilterDraft();
  if (!validateFilters(filters) || editingRuleId.value) return;
  updateSettings((settings) => {
    settings.filters = filters;
  });
}

function scheduleFilters(): void {
  cancelScheduledFilters();
  if (!validateFilters(readFilterDraft()) || editingRuleId.value) return;
  filterTimer = setTimeout(applyFilters, 180);
}

onBeforeUnmount(cancelScheduledFilters);

function resetFilters(): void {
  cancelScheduledFilters();
  if (editingRuleId.value) {
    syncFilterDraft(DEFAULT_FILTERS);
    validateFilters(readFilterDraft());
    return;
  }
  updateSettings((settings) => {
    settings.filters = { ...DEFAULT_FILTERS };
  });
}

function saveRule(): void {
  const name = ruleName.value.trim();
  if (!name) return;
  cancelScheduledFilters();
  const filters = readFilterDraft();
  if (!validateFilters(filters)) return;
  const editing = Boolean(editingRuleId.value);
  updateSettings((settings) => {
    if (!editing) settings.filters = filters;
    const existingRule = settings.savedRules.find(
      (rule) => rule.id === editingRuleId.value,
    );
    if (existingRule) {
      existingRule.name = name;
      existingRule.filters = structuredClone(filters);
    } else {
      settings.savedRules.push({
        id: crypto.randomUUID(),
        name,
        filters: structuredClone(filters),
      });
    }
  });
  cancelRuleEdit();
}

function editRule(rule: SavedFilterRule): void {
  cancelScheduledFilters();
  if (!editingRuleId.value) {
    filtersBeforeRuleEdit = structuredClone(toRaw(props.state.settings.filters));
  }
  editingRuleId.value = rule.id;
  ruleName.value = rule.name;
  syncFilterDraft(rule.filters);
  validateFilters(rule.filters);
}

function cancelRuleEdit(): void {
  cancelScheduledFilters();
  editingRuleId.value = null;
  ruleName.value = '';
  if (filtersBeforeRuleEdit) syncFilterDraft(filtersBeforeRuleEdit);
  filtersBeforeRuleEdit = null;
  validateFilters(readFilterDraft());
}

function applyRule(rule: SavedFilterRule): void {
  cancelScheduledFilters();
  cancelRuleEdit();
  updateSettings((settings) => {
    settings.filters = structuredClone(toRaw(rule.filters));
  });
}

function deleteRule(ruleId: string): void {
  if (editingRuleId.value === ruleId) cancelRuleEdit();
  updateSettings((settings) => {
    settings.savedRules = settings.savedRules.filter((rule) => rule.id !== ruleId);
  });
}

function applyTheme(): void {
  updateSettings((settings) => {
    settings.theme = {
      mode: themeMode.value,
      commentPosition: commentPosition.value,
      compact: compact.value,
    };
  });
}

function createFolder(): void {
  const name = folderName.value.trim();
  if (!name) return;
  emit('command', { type: 'create-folder', name });
  folderName.value = '';
}

function selectValue(event: Event): string {
  return (event.target as HTMLSelectElement).value;
}
</script>

<template>
  <button
    v-if="!isOpen"
    ref="launcher"
    class="pte-launcher"
    :class="{ 'is-dragging': dragging }"
    :style="launcherStyle"
    type="button"
    aria-label="打开树洞增强面板"
    title="树洞增强 · 点击打开，拖动调整位置"
    aria-controls="pte-panel"
    :aria-expanded="isOpen"
    @pointerdown="pointerDown"
    @pointermove="pointerMove"
    @pointerup="pointerEnd"
    @pointercancel="pointerEnd"
    @lostpointercapture="pointerEnd"
    @click="activate"
    @dragstart.prevent
  >
    <img :src="launcherIcon" alt="" draggable="false" width="64" height="64" />
  </button>

  <aside v-else id="pte-panel" class="pte-panel" aria-label="PKU Treehole Evolved">
    <header class="pte-panel-header">
      <div class="pte-brand">
        <img class="pte-brand-mark" :src="launcherIcon" alt="" width="40" height="40" />
        <div class="pte-panel-heading">
          <h1>PKU Treehole Evolved</h1>
          <p class="pte-panel-subtitle">树洞增强 · 定制你的阅读空间</p>
        </div>
      </div>
      <button
        class="pte-panel-close"
        type="button"
        aria-label="关闭面板"
        @click="isOpen = false"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m7 7 10 10M17 7 7 17" />
        </svg>
      </button>
    </header>

    <nav class="pte-tabs" aria-label="功能分类">
      <button
        type="button"
        :class="{ active: activeTab === 'filters' }"
        :aria-current="activeTab === 'filters' ? 'page' : undefined"
        @click="activeTab = 'filters'"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 7h9M17 7h3M4 17h3M11 17h9M13 4v6M7 14v6" />
        </svg>
        <span>筛选</span>
      </button>
      <button
        type="button"
        :class="{ active: activeTab === 'hot' }"
        :aria-current="activeTab === 'hot' ? 'page' : undefined"
        @click="activeTab = 'hot'"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M12 3c.7 3.3-2.1 4.5-2.1 7 0 1.3.9 2.2 2 2.2 1.7 0 2.5-1.5 2.1-3.5 2.1 1.6 3.5 3.8 3.5 6.1a5.5 5.5 0 0 1-11 0c0-4.1 2.5-8 5.5-11.8Z"
          />
        </svg>
        <span>热帖</span>
      </button>
      <button
        type="button"
        :class="{ active: activeTab === 'favorites' }"
        :aria-current="activeTab === 'favorites' ? 'page' : undefined"
        @click="activeTab = 'favorites'"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6.5 4.5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v16L12 17l-5.5 3.5Z" />
        </svg>
        <span>收藏</span>
      </button>
      <button
        type="button"
        :class="{ active: activeTab === 'manage' }"
        :aria-current="activeTab === 'manage' ? 'page' : undefined"
        @click="activeTab = 'manage'"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 7h16M6 7v13h12V7M3 3h18v4H3zM9 11h6" />
        </svg>
        <span>管理</span>
      </button>
      <button
        type="button"
        :class="{ active: activeTab === 'appearance' }"
        :aria-current="activeTab === 'appearance' ? 'page' : undefined"
        @click="activeTab = 'appearance'"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M12 3a9 9 0 1 0 0 18h1.2a1.8 1.8 0 0 0 1.3-3.1 1.8 1.8 0 0 1 1.3-3.1H18a3 3 0 0 0 3-3A9 9 0 0 0 12 3Z"
          />
          <path d="M7.5 10h.01M9.5 6.8h.01M14 6.5h.01M17 9h.01" />
        </svg>
        <span>外观</span>
      </button>
    </nav>

    <div class="pte-panel-body">
      <template v-if="activeTab === 'filters'">
        <section class="pte-section">
          <h2>筛选与屏蔽</h2>
          <h3 class="pte-group-title">屏蔽词</h3>
          <p class="pte-help">
            正文或回复命中即隐藏，输入自动生效，也适用于新加载帖子。
          </p>
          <label class="pte-field">
            <span>屏蔽词（空格或逗号分隔）</span>
            <input
              v-model="excludeInput"
              type="search"
              placeholder="例如：广告, 拼车"
              @input="scheduleFilters"
              @keyup.enter="applyFilters"
            />
          </label>
          <h3 class="pte-group-title">时间范围</h3>
          <div class="pte-field-row">
            <label class="pte-field">
              <span>开始时间</span>
              <input
                v-model="dateFrom"
                type="datetime-local"
                step="60"
                @input="scheduleFilters"
                @change="applyFilters"
              />
            </label>
            <label class="pte-field">
              <span>结束时间</span>
              <input
                v-model="dateTo"
                type="datetime-local"
                step="60"
                @input="scheduleFilters"
                @change="applyFilters"
              />
            </label>
          </div>
          <p v-if="dateRangeError" class="pte-help" role="alert">
            {{ dateRangeError }}
          </p>
          <p class="pte-help">
            精确到分钟，含起止时间；滚动到底部自动加载，清空后返回当前列表。
          </p>
          <div
            class="pte-button-row pte-date-shortcuts"
            role="group"
            aria-label="日期快捷操作"
          >
            <button
              class="pte-button secondary"
              type="button"
              @click="quickDate('today')"
            >
              今天
            </button>
            <button
              class="pte-button secondary"
              type="button"
              @click="quickDate('yesterday')"
            >
              昨天
            </button>
            <button
              class="pte-button secondary"
              type="button"
              @click="quickDate('last7')"
            >
              最近七天
            </button>
            <button
              class="pte-button secondary"
              type="button"
              title="将当前日期范围向前平移一天"
              @click="quickDate('previous')"
            >
              上一天
            </button>
            <button
              class="pte-button secondary"
              type="button"
              title="将当前日期范围向后平移一天"
              @click="quickDate('next')"
            >
              下一天
            </button>
          </div>
          <p v-if="dateShortcutError" class="pte-help" role="alert">
            {{ dateShortcutError }}
          </p>
          <h3 class="pte-group-title">正文长度</h3>
          <div class="pte-field-row">
            <label class="pte-field">
              <span>最少字数</span>
              <input
                v-model="minLength"
                type="number"
                min="0"
                @input="scheduleFilters"
              />
            </label>
            <label class="pte-field">
              <span>最多字数</span>
              <input
                v-model="maxLength"
                type="number"
                min="0"
                @input="scheduleFilters"
              />
            </label>
          </div>
          <p v-if="lengthRangeError" class="pte-help" role="alert">
            {{ lengthRangeError }}
          </p>
          <p class="pte-help">仅计主帖，忽略空白；文字、数字与标点均计入。</p>
          <div class="pte-button-row">
            <button
              class="pte-button"
              type="button"
              :disabled="Boolean(editingRuleId)"
              :title="editingRuleId ? '保存或取消规则编辑后可应用筛选' : undefined"
              @click="applyFilters"
            >
              应用筛选
            </button>
            <button class="pte-button secondary" type="button" @click="resetFilters">
              重置
            </button>
          </div>
          <p class="pte-status">
            当前显示 {{ state.visiblePosts }} / {{ state.totalPosts }} 条{{
              state.historyActive ? '已加载历史帖子' : '已识别帖子'
            }}
          </p>
          <div v-if="state.autoLoadMessage" class="pte-auto-load-status" role="status">
            <span>{{ state.autoLoadMessage }}</span>
            <div
              v-if="showHistoryProgress"
              class="pte-history-progress"
              :class="{ 'is-indeterminate': state.historyProgress === null }"
              :data-progress="state.historyProgress"
            >
              <div
                class="pte-progress-track"
                role="progressbar"
                :aria-label="
                  state.historyProgress === null ? '日期定位进度' : '本批加载进度'
                "
                aria-valuemin="0"
                aria-valuemax="100"
                :aria-valuenow="state.historyProgress ?? undefined"
              >
                <div
                  class="pte-progress-fill"
                  :style="{
                    '--pte-progress':
                      state.historyProgress === null ? 0 : state.historyProgress / 100,
                  }"
                ></div>
              </div>
            </div>
            <button
              v-if="state.autoLoading"
              class="pte-button secondary"
              type="button"
              @click="emit('command', { type: 'stop-auto-load' })"
            >
              停止自动加载
            </button>
            <button
              v-if="canResumeHistory"
              class="pte-button secondary"
              type="button"
              @click="emit('command', { type: 'load-history' })"
            >
              {{ state.historyPauseReason === 'error' ? '重试加载' : '恢复自动加载' }}
            </button>
          </div>
        </section>

        <section class="pte-section">
          <h2>筛选规则管理</h2>
          <label class="pte-field">
            <span>
              {{
                editingRuleId ? '编辑规则名称和上方筛选条件' : '保存当前全部筛选条件'
              }}
            </span>
            <input v-model="ruleName" placeholder="规则名称" @keyup.enter="saveRule" />
          </label>
          <p v-if="editingRuleId" class="pte-help">
            正在编辑独立草稿，不会自动应用；保存修改仅更新规则，点击「应用」可启用。
          </p>
          <div class="pte-button-row">
            <button class="pte-button secondary" type="button" @click="saveRule">
              {{ editingRuleId ? '保存修改' : '保存规则' }}
            </button>
            <button
              v-if="editingRuleId"
              class="pte-button secondary"
              type="button"
              @click="cancelRuleEdit"
            >
              取消编辑
            </button>
          </div>
          <div v-if="state.settings.savedRules.length" class="pte-list">
            <div
              v-for="rule in state.settings.savedRules"
              :key="rule.id"
              class="pte-list-item"
              :class="{ active: editingRuleId === rule.id }"
            >
              <div class="pte-list-item-header">
                <strong>{{ rule.name }}</strong>
                <div class="pte-button-row">
                  <button
                    class="pte-button secondary"
                    type="button"
                    @click="applyRule(rule)"
                  >
                    应用
                  </button>
                  <button
                    class="pte-button secondary"
                    type="button"
                    @click="editRule(rule)"
                  >
                    编辑
                  </button>
                  <button
                    class="pte-button danger"
                    type="button"
                    @click="deleteRule(rule.id)"
                  >
                    删除
                  </button>
                </div>
              </div>
            </div>
          </div>
          <p v-else class="pte-empty">尚未保存筛选规则。</p>
        </section>
      </template>

      <template v-else-if="activeTab === 'hot'">
        <section class="pte-section">
          <h2 class="pte-hot-heading">
            <span>今日热帖</span>
            <time class="pte-hot-date">{{ hotDateLabel() }}</time>
          </h2>
          <p v-if="!capabilities.nativeDetail" class="pte-help">
            旧版页面可查看榜单，但不能在原站侧栏打开详情；请切换到新版树洞页面。
          </p>
          <p v-if="state.hotStatus === 'loading'" class="pte-empty" role="status">
            加载中
          </p>
          <div v-else-if="state.hotStatus === 'error'">
            <p class="pte-empty" role="alert">
              {{ state.hotError || '加载失败，请稍后重试。' }}
            </p>
            <button
              class="pte-button secondary"
              type="button"
              @click="emit('command', { type: 'retry-hot' })"
            >
              重试
            </button>
          </div>
          <template v-else>
            <div class="pte-hot-metrics" role="group" aria-label="热帖排序方式">
              <button
                type="button"
                :class="{ active: hotMetric === 'likes' }"
                :aria-pressed="hotMetric === 'likes'"
                @click="hotMetric = 'likes'"
              >
                按点赞
              </button>
              <button
                type="button"
                :class="{ active: hotMetric === 'replies' }"
                :aria-pressed="hotMetric === 'replies'"
                @click="hotMetric = 'replies'"
              >
                按评论
              </button>
              <button
                type="button"
                :class="{ active: hotMetric === 'favorites' }"
                :aria-pressed="hotMetric === 'favorites'"
                @click="hotMetric = 'favorites'"
              >
                最多收藏
              </button>
            </div>
            <ol v-if="visibleHotPosts.length" class="pte-hot-list">
              <li v-for="(post, index) in visibleHotPosts" :key="post.pid">
                <button
                  class="pte-hot-item"
                  type="button"
                  :disabled="!capabilities.nativeDetail"
                  :title="
                    capabilities.nativeDetail
                      ? '在原站侧栏打开详情'
                      : '旧版页面不支持原站详情侧栏'
                  "
                  :aria-label="`打开洞号 ${post.pid}`"
                  @click="emit('command', { type: 'open-hot', pid: post.pid })"
                >
                  <span class="pte-hot-rank" :class="{ 'pte-hot-top': index < 3 }">
                    {{ index + 1 }}
                  </span>
                  <span class="pte-hot-body">
                    <span class="pte-hot-id">#{{ post.pid }}</span>
                    <span v-if="index < 3 && post.content" class="pte-hot-content">
                      {{ post.content }}
                    </span>
                  </span>
                </button>
              </li>
            </ol>
            <p v-else class="pte-empty">今日暂无帖子。</p>
          </template>
        </section>
      </template>

      <template v-else-if="activeTab === 'favorites'">
        <section class="pte-section">
          <h2>收藏夹</h2>
          <label class="pte-field">
            <span>新建收藏夹</span>
            <input
              v-model="folderName"
              placeholder="收藏夹名称"
              @keyup.enter="createFolder"
            />
          </label>
          <button class="pte-button secondary" type="button" @click="createFolder">
            创建
          </button>
          <div class="pte-list">
            <div
              v-for="folder in state.data.folders"
              :key="folder.id"
              class="pte-list-item"
              :class="{ active: folder.id === state.activeFolderId }"
            >
              <div class="pte-list-item-header">
                <button
                  class="pte-folder-button"
                  type="button"
                  @click="
                    emit('command', {
                      type: 'set-active-folder',
                      folderId: folder.id,
                    })
                  "
                >
                  {{ folder.name }}（{{ folder.posts.length }}）
                </button>
                <button
                  v-if="folder.id !== DEFAULT_FOLDER_ID"
                  class="pte-button danger"
                  type="button"
                  @click="
                    emit('command', {
                      type: 'delete-folder',
                      folderId: folder.id,
                    })
                  "
                >
                  删除
                </button>
              </div>
            </div>
          </div>
          <p class="pte-help">
            帖子行下方操作栏的收藏夹选择器默认使用此处选中的收藏夹。
          </p>
        </section>

        <section class="pte-section">
          <h2>{{ activeFolder?.name }}</h2>
          <div v-if="activeFolder?.posts.length" class="pte-list">
            <article
              v-for="post in [...activeFolder.posts].reverse()"
              :key="post.id"
              class="pte-list-item"
            >
              <div class="pte-list-item-header">
                <strong>#{{ post.id }}</strong>
                <button
                  class="pte-button secondary"
                  type="button"
                  @click="emit('command', { type: 'locate', postId: post.id })"
                >
                  页内定位
                </button>
              </div>
              <p class="pte-help">{{ post.publishedAt }}</p>
              <details>
                <summary>查看收藏快照</summary>
                <p class="pte-favorite-content">{{ post.content }}</p>
                <details v-if="post.replies.length">
                  <summary>{{ post.replies.length }} 条回复快照</summary>
                  <p
                    v-for="(reply, index) in post.replies"
                    :key="index"
                    class="pte-favorite-content"
                  >
                    {{ reply }}
                  </p>
                </details>
              </details>
              <div class="pte-field-row">
                <select
                  aria-label="移动收藏"
                  :value="activeFolder.id"
                  @change="
                    emit('command', {
                      type: 'move-favorite',
                      fromFolderId: activeFolder.id,
                      toFolderId: selectValue($event),
                      postId: post.id,
                    })
                  "
                >
                  <option
                    v-for="folder in state.data.folders"
                    :key="folder.id"
                    :value="folder.id"
                  >
                    移动到：{{ folder.name }}
                  </option>
                </select>
                <button
                  class="pte-button danger"
                  type="button"
                  @click="
                    emit('command', {
                      type: 'remove-favorite',
                      folderId: activeFolder.id,
                      postId: post.id,
                    })
                  "
                >
                  取消收藏
                </button>
              </div>
            </article>
          </div>
          <p v-else class="pte-empty">此收藏夹还没有帖子。</p>
          <p class="pte-help">
            收藏保存本地快照；无法定位的帖子可能尚未加载或已从树洞删除。
          </p>
        </section>
      </template>

      <template v-else-if="activeTab === 'manage'">
        <section class="pte-section">
          <h2>不感兴趣</h2>
          <p class="pte-help">隐藏的帖子保存在本机，可随时恢复。</p>
          <div v-if="hiddenPostIds.length" class="pte-list">
            <div
              v-for="postId in hiddenPostIds"
              :key="postId"
              class="pte-list-item pte-list-item-header"
            >
              <strong>#{{ postId }}</strong>
              <button
                class="pte-button secondary"
                type="button"
                @click="emit('command', { type: 'restore-hidden', postId })"
              >
                恢复
              </button>
            </div>
          </div>
          <p v-else class="pte-empty">没有隐藏的帖子。</p>
        </section>
      </template>

      <template v-else>
        <section class="pte-section">
          <h2>页面主题</h2>
          <label class="pte-field">
            <span>主题模式</span>
            <select
              v-model="themeMode"
              :disabled="!capabilities.nativeTheme"
              @change="applyTheme"
            >
              <option value="system">跟随系统</option>
              <option value="light">浅色模式</option>
              <option value="dark">深色模式</option>
            </select>
          </label>
          <p v-if="capabilities.nativeTheme" class="pte-help">
            与原站主题设置双向同步，页面沿用原站配色。
          </p>
          <p v-else class="pte-help">
            旧版页面不支持原站主题同步；评论位置和紧凑模式仍可使用。
          </p>
          <label class="pte-field">
            <span>评论位置</span>
            <select v-model="commentPosition" @change="applyTheme">
              <option value="native">原版（主帖右侧）</option>
              <option value="below">主帖下方</option>
            </select>
          </label>
          <p class="pte-help">下方模式最多保留两条摘要，有更多回复时可查看全部。</p>
          <label class="pte-check">
            <input
              v-model="compact"
              type="checkbox"
              role="switch"
              @change="applyTheme"
            />
            <span>紧凑模式</span>
          </label>
          <p class="pte-help">紧凑模式会缩小帖子间距、卡片内边距和回复区间隔。</p>
        </section>
      </template>
    </div>
  </aside>
</template>
