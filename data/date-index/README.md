# 日期 → 洞号边界历史索引

本目录是 PKU Treehole Evolved 的独立数据构建产物，不属于扩展生产代码，
不修改现有 UI、筛选逻辑与入口。所有条目都来自对原站
`GET /chapi/api/v3/hole/list?page=1&limit=10&pid=<洞号>` 的真实只读响应，
没有模拟或插值生成的数据（插值只用于选择下一个探测洞号）。

## 文件

| 文件                           | 作用                                                        |
| ------------------------------ | ----------------------------------------------------------- |
| `manifest.json`                | 覆盖范围、请求统计、语义说明、文件清单                      |
| `YYYY.json`                    | 正式索引，按年份分片，只含 `exact` / `approximate` 条目     |
| `samples.json`                 | 跨次运行复用的洞号样本缓存（可见样本 + 带观察时间的空结果） |
| `checkpoints/build-state.json` | 构建检查点：全部条目（含 `error`）、计数器、进度            |
| `errors.jsonl`                 | 逐条错误记录（追加写），仅在出现错误时存在                  |

## 索引语义

- 日期 `D` 的边界是 **D 次日北京时间 00:00**（`Asia/Shanghai`），字段 `boundary.timestamp` 为秒级 Unix 时间。
- `before`：边界**前**最后一个已验证可见帖子的 `{ pid, timestamp }`。它不是“当天最后一帖”。
- `after`：边界**后**第一个已验证可见帖子的 `{ pid, timestamp }`。
- `status`：
  - `exact`：`before` / `after` 锚点及两者之间的所有洞号都已成功探测，中间洞号均确认不可见。
  - `approximate`：锚点真实，但 `unresolved` 区间内的洞号未全部验证，**不能当作精确边界**。
  - `error`：探测失败，不写入正式分片，只留在检查点与 `errors.jsonl`。
- `dayHasVisiblePosts`：仅 `exact` 条目给出当天是否有可见帖子；无帖日期该值为 `false` 且不编造洞号；
  `approximate` 为 `null`（未知）。
- 空响应（`list=[]`）只证明该洞号当时不可见，不携带时间戳，不能据此移动时间边界。
- 洞号不保证连续，存在删除、不可见与缺号；`before.pid` 与 `after.pid` 之间允许有间隔。
- 索引反映 `verifiedAt` 时的可见数据。帖子之后被删除或恢复，需要局部复核修复，不承诺永久不变。

## 续建

构建按日期**倒序**进行，已完成日期自动跳过；样本缓存跨次运行复用。
中断（浏览器断开、限流、进程退出）后重新执行即可从检查点继续：

```js
const core = await import('.../scripts/date-index/core.mjs');
const browserMod = await import('.../scripts/date-index/browser.mjs');
const runner = await import('.../scripts/date-index/runner.mjs');

// tab 必须是当前 Turn 重新认领的树洞标签页（认领不能跨 Turn 复用）
const probe = browserMod.createBrowserProbe({ tab, gapMs: 550 });
const state = runner.loadRunState({ from: '2020-01-01', to: '2026-12-10' });
await runner.runBuild({
  probe,
  state,
  from: '<本批起始日期>',
  to: '<本批结束日期>',
  maxDates: 20,
  maxProbesPerDate: 60,
  persistEvery: 1,
});
```

- 请求严格串行，相邻请求间隔 ≥ 550ms，不并发、不绕过限流。
- 遇到限流或登录失效会停止并保存进度，不会无限重试。
- 跨次运行时 `samples.json` 中的空结果按 7 天 TTL 清理，避免把过期不可见状态当成永久事实。
- 正式分片只含 `exact` / `approximate`；失败日期需要重新构建时，从检查点 `entries` 中删除该日期后再跑。

### 执行模式与实测成本（2026-12-11）

- `probe.resolveDate` 会把**同一份** `core.mjs` 算法源码注入页面，一次页面往返完成一个日期的搜索；
  请求总数与本地逐轮执行一致，但避开了浏览器命令信道单次往返高达数十秒的延迟。
- 收敛策略：割线估算 + 连续两轮缺口缩减不足一半即回退二分中点。
  修复前个别日期 60 次探测仍无法闭合，修复后同一日期 18 次即精确闭合。
- `probeWindow = 1`（默认）：每日实测 12–42 次探测，近期稳定区间约 12–21 次。
- 近期每日耗时约 13–33 秒（含 550ms 请求间隔与往返），批次实测 2026-11-06 至 2026-11-17
  共 12 天、197 次请求、306 秒。
- 全部 2020-01-01 至 2026-12-10 共 2536 天，按实测成本需要分批长时间构建，
  单次会话无法完成；已完成的日期与检查点会全部保留。

## 校验

```js
const verify = await import('.../scripts/date-index/verify.mjs');
verify.verifyShards(); // 离线：边界时间、前后顺序、状态一致性
await verify.recheckEntries(entries, probe); // 在线：直接重查锚点洞号，比对时间戳
verify.writeManifest(undefined, { from, to, coverage, counters });
```

## 扩展读取方式（尚未接入生产）

扩展侧按年份懒加载分片，读取目标日期条目后只需少量在线校验：

1. 取 `entry.after.pid` 作为该日期起点的定位洞号（`entry.before` 属于前一天）。
2. 用 `fetchHistoryPage({ probeOnly: true, pid })` 复核 `after` 锚点仍可见且时间戳一致；
   不一致时以 `approximate` 处理并局部重测，不要盲目信任旧索引。
3. 日期起点 = `after.pid`，下一天起点 = 次日条目的 `after.pid`，两者之间即为当天范围；
   范围内缺号由现有的 `PidHistorySession` 逐号确认，不假设连续。
4. `approximate` 条目只能用作探测起点提示，不能替代边界确认。
