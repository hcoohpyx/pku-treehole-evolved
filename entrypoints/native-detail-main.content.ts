import { installNativeDetailBridge } from '../src/adapter/native-detail-main';

// The .content suffix makes WXT register this in the manifest (not an unlisted JS file).
export default defineContentScript({
  matches: ['https://treehole.pku.edu.cn/ch/web/*'],
  world: 'MAIN',
  runAt: 'document_start',
  allFrames: false,
  noScriptStartedPostMessage: true,
  main() {
    installNativeDetailBridge();
  },
});
