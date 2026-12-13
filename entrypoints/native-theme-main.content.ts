import { installNativeThemeBridge } from '../src/adapter/native-theme-main';

export default defineContentScript({
  matches: ['https://treehole.pku.edu.cn/ch/web/*'],
  world: 'MAIN',
  runAt: 'document_start',
  allFrames: false,
  noScriptStartedPostMessage: true,
  main() {
    installNativeThemeBridge();
  },
});
