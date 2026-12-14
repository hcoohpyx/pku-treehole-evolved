<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, toRaw } from 'vue';
import launcherIcon from '../../assets/launcher.png?inline';
import { DEFAULT_SETTINGS } from '../../src/core/defaults';
import type { FeatureSettings, Settings, UserData } from '../../src/core/model';
import {
  getSettings,
  getUserData,
  normalizeSettings,
  saveSettings,
} from '../../src/core/storage';

const settings = reactive<Settings>(structuredClone(DEFAULT_SETTINGS));
const data = ref<UserData | null>(null);
const loaded = ref(false);
const saving = ref(false);
const saved = ref(false);
const saveError = ref('');
let savedTimer: number | undefined;

const features: Array<{
  key: keyof FeatureSettings;
  name: string;
  description: string;
}> = [
  {
    key: 'search',
    name: '筛选与屏蔽',
    description: '屏蔽词、日期和字数',
  },
  {
    key: 'favorites',
    name: '自定义收藏夹',
    description: '本地保存帖子及回复快照',
  },
  {
    key: 'hidden',
    name: '不感兴趣',
    description: '隐藏帖子并支持从侧边栏恢复',
  },
  {
    key: 'copy',
    name: '一键复制',
    description: '复制主帖、编号及单条回复',
  },
  {
    key: 'appearance',
    name: '外观与紧凑模式',
    description: '原站主题、评论位置和紧凑布局',
  },
];

const favoriteCount = computed(
  () =>
    data.value?.folders.reduce((total, folder) => total + folder.posts.length, 0) ?? 0,
);

onMounted(async () => {
  Object.assign(settings, await getSettings());
  data.value = await getUserData();
  loaded.value = true;
});

onBeforeUnmount(() => window.clearTimeout(savedTimer));

async function persist(): Promise<void> {
  if (!loaded.value) return;
  saving.value = true;
  saved.value = false;
  saveError.value = '';
  window.clearTimeout(savedTimer);
  try {
    const snapshot = structuredClone(toRaw(settings));
    await saveSettings(normalizeSettings(snapshot));
    saved.value = true;
    savedTimer = window.setTimeout(() => {
      saved.value = false;
    }, 1500);
  } catch {
    saveError.value = '设置保存失败，请重试。';
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <main class="popup">
    <header class="popup-header">
      <div class="popup-brand">
        <img class="popup-mark" :src="launcherIcon" alt="" width="44" height="44" />
        <div>
          <p class="eyebrow">PKU · LOCAL EXTENSION</p>
          <h1>Treehole Evolved</h1>
        </div>
      </div>
      <p class="popup-intro">按需读取树洞内容，设置与收藏仅保存在当前浏览器。</p>
    </header>

    <section>
      <h2>功能开关</h2>
      <label v-for="feature in features" :key="feature.key" class="feature">
        <span>
          <strong>{{ feature.name }}</strong>
          <small>{{ feature.description }}</small>
        </span>
        <input
          v-model="settings.features[feature.key]"
          type="checkbox"
          role="switch"
          @change="persist"
        />
      </label>
      <p class="hint">禁用功能不会删除已有收藏或隐藏记录。</p>
    </section>

    <section>
      <h2>默认外观</h2>
      <label class="field">
        <span>主题（与原站同步）</span>
        <select v-model="settings.theme.mode" @change="persist">
          <option value="system">跟随系统</option>
          <option value="light">浅色模式</option>
          <option value="dark">深色模式</option>
        </select>
      </label>
      <label class="field">
        <span>评论位置</span>
        <select v-model="settings.theme.commentPosition" @change="persist">
          <option value="native">原版（主帖右侧）</option>
          <option value="below">主帖下方</option>
        </select>
      </label>
      <label class="compact">
        <input
          v-model="settings.theme.compact"
          type="checkbox"
          role="switch"
          @change="persist"
        />
        启用紧凑模式
      </label>
    </section>

    <section class="summary">
      <h2>本地数据</h2>
      <p>收藏 {{ favoriteCount }} 条 · 收藏夹 {{ data?.folders.length ?? 0 }} 个</p>
      <p>隐藏 {{ data?.hiddenPostIds.length ?? 0 }} 条</p>
      <p class="hint">清除扩展数据会删除这些记录，也不会自动同步到其他设备。</p>
    </section>

    <footer aria-live="polite">
      <span v-if="saving">正在保存…</span>
      <span v-else-if="saveError" role="alert">{{ saveError }}</span>
      <span v-else-if="saved">设置已保存</span>
      <span v-else>在树洞页面点击「树洞增强」管理详细功能</span>
    </footer>
  </main>
</template>
