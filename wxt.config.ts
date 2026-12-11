import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-vue'],
  manifest: {
    name: 'PKU Treehole Evolved',
    description: '增强北大树洞的历史日期定位、内容筛选、收藏和阅读体验',
    permissions: ['storage'],
    host_permissions: ['https://treehole.pku.edu.cn/*'],
  },
});
