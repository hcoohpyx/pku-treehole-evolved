import { installNativeHistoryBridge } from '../src/adapter/native-history-main';

export default defineContentScript({
  matches: [
    'https://treehole.pku.edu.cn/ch/web/*',
    'https://treehole.pku.edu.cn/web/*',
  ],
  world: 'MAIN',
  runAt: 'document_start',
  allFrames: false,
  noScriptStartedPostMessage: true,
  main() {
    installNativeHistoryBridge();
  },
});
