# MovieSMX 双端功能同步备忘

仅用于开发阶段：一端（PC / 安卓融合端）做了新功能或重要修复，在这里补一条，另一端排期时照着对齐。

- PC 仓库：`E:\Projects\smx-hall`（GitHub `sunmanxu/MovieSMX`）
- 安卓仓库：`E:\Projects\smx-hall-unified`（GitHub `sunmanxu/MovieSMX-Android`，分支 `feat/unified-layout`）
- 本文在两边仓库 `docs/FEATURE-PARITY.md` 各放一份，改完请复制到另一仓库一起提交。

## 状态说明

| 标记 | 含义 |
| --- | --- |
| ✅ 已双端 | PC 和安卓都已实现/已对齐 |
| 📱 仅安卓 | 安卓已做，PC 待对齐或不适用 |
| 💻 仅 PC | PC 已做，安卓待对齐或不适用 |
| 🚧 待同步 | 已确认要在另一端补，尚未开始 |

## 功能对照清单

| 日期 | 功能 / 改动 | 端 | 状态 | 实现做法 / 涉及位置 | 坑与注意点 |
| --- | --- | --- | --- | --- | --- |
| 2026-12-22 | 卡片长按/右键豆瓣标记（想看 / 在看 / 看过） | 安卓 + PC | ✅ 已双端 | 安卓：`DoubanMarkMenu.tsx` Provider + 480ms 长按弹窗；`src/native/douban.ts` 提供 `doubanCardStatus` / `doubanCardMark`；`ShellPlugin.java` + `DoubanLoginActivity.java` 负责 WebView 登录与 Cookie 刷新。PC：详情/卡片右键菜单（提交 717d8b5）。 | 1) 豆瓣网页写回必须带页面 JS 生成的真实 `ck`，随机/伪造 `ck` 会 403。2) 安卓 CapacitorHttp 全局装了 CookieHandler，会用 WebView CookieStore 盖掉手动 `Cookie` 头，必须把设置的 Cookie 同步进 WebView（`ShellPlugin.doubanSyncCookie`）。3) 豆瓣接口对「电影」不支持「在看」，只有剧集/综艺能标；电影点「在看」会返回 `{"r":false}`。4) `m.douban.com` rexxar interest 接口可能返回 `need_permission`，网页版 `/j/subject/{id}/interest` 兜底。 |
| 2026-12-22 | 豆瓣页右上角移除「重新登录」按钮 | 安卓 | ✅ 已双端（策略不同） | 安卓移除 `Douban.tsx` 顶部按钮并恢复计数显示；PC 端按原需求保留「重新登录」入口。 | 以后不要在安卓页头再加回；登录失效统一走菜单/空状态里的「去登录」。 |
| 2026-12-22 | 应用内更新器并发与公告渲染修复 | 安卓 | 📱 仅安卓 | `UpdateService.java`：单任务 seq 令牌、取消/暂停同步、过期 worker 静默、超时 6s、续传、残留 APK 校验、HTTP 416 重试；`appUpdate.ts`：6 条国内镜像 + transition 串行锁；`UpdateDialog.tsx` / `UpdateBar.tsx` busy 锁；公告支持 Markdown（`Notes` + `.upd-notes`）。 | 多点「更新」会创建多个下载任务，必须用单任务锁/seq 丢弃旧回调；安卓端国内直连 GitHub 常失败，要保留多镜像回退。PC 端可核对是否需要同款锁与镜像策略。 |
| 2026-12-22 | 首页「近期新片」6 张榜单卡迷你海报显示年份 | 安卓 | 📱 仅安卓 | `HomeShowcase.tsx` 迷你海报片名后接年份；片名与年份不要出现空行。 | 之前因 `min-height` 产生空行，已去掉；窄卡片注意换行。PC 端可核对是否已有同样展示。 |
| 2026-12-22 | 首页隐藏已看过卡片 / 继续观看优化 | PC | 💻 仅 PC | PC 提交 717d8b5。 | 安卓端待评估是否跟随；涉及首页推荐过滤和继续观看卡片布局。 |
| 2026-12-22 | 播放页手势：全屏/窗口长按加速 + 左侧亮度/右侧音量拖动提示胶囊 | PC | 💻 仅 PC | `Player.tsx`：用 `createPortal` 把 `.hold-rate-pill` 挂进 `.art-video-player` 根节点；`app.css` 改为底部居中（`bottom:96px`、`z-index:70`）。手势：`pointerdown` 后 350ms 未移动进入长按加速，左右移动调倍速；350ms 前纵向位移 ≥8px 且大于横向位移时，按按下位置在画面左/右半边调亮度/音量（`span=clamp(stageH*0.45,260,520)`）。亮度优先走 `window.api.display.brightness()/setBrightness()`，不支持时用 `video.style.filter=brightness(pct/100)` 兜底并写 `smx.brightness`；新增 `scripts/smx-brightness.cs`、`scripts/build-brightness.cjs`，打包 `resources/brightness/smx-brightness.exe`（DDC/CI 优先，WMI 兜底）。 | 1) 全屏是对 `.art-video-player` 调 `requestFullscreen`，提示胶囊必须在全屏元素子树内，否则全屏后看不到。2) `pointermove` 必须用 `pressed` 状态门控，否则启动或鼠标经过时因 `startX/startY=0` 误调亮度/音量。3) 手势松手要吞掉后续 click，防止触发 Artplayer 暂停。4) 初版曾因 `GetMonitorCapabilities` 返回 false 误判不支持（已在下条修复）；安卓端待对齐手势与提示 UI。 |
| 2026-12-22 | 播放页亮度手势兼容不报 MC_CAPS 的显示器（DDC/CI 检测修复） | PC | 💻 仅 PC | `scripts/smx-brightness.cs`：启动先 `SetProcessDPIAware()`；去掉 `GetMonitorCapabilities/MC_CAPS_BRIGHTNESS` 门槛，直接 `GetMonitorBrightness/SetMonitorBrightness`，失败时用 `GetVCPFeatureAndVCPFeatureReply/SetVCPFeature(0x10)` 兜底。 | 很多显示器（如 Sculptor 3840×2400）`GetMonitorCapabilities` 返回 false，但直接读写 VCP 0x10 正常；不声明 DPI 感知时 `EnumDisplayMonitors` 会看到虚拟化分辨率和错误的显示器列表。家用机已实测拖动可改硬件亮度，视频滤镜只在完全不支持 DDC/WMI 时启用。 |
| 2026-12-22 | 播放页左侧拆成显示器亮度 / 画面亮度分区，拖动显示浅框 | PC | 💻 仅 PC | `Player.tsx`：左半屏 0–25% 调显示器亮度、25–50% 调画面亮度、右半屏调音量；两套亮度独立保存（画面亮度写 `smx.brightness.video` 并作用 `video.style.filter`，硬件亮度走 IPC 读回/设置）；拖动时把 `.zone-hint` portal 进 `.art-video-player`，只显示对应分区浅框，文字只保留在底部胶囊里，松手一起消失；画面/硬件亮度都可调到 0%。 | 1) 画面亮度滤镜必须始终生效，不能再取决于是否支持硬件亮度，否则有 DDC 时无法单独调画面；2) 本机不支持硬件调光时，最左的显示器亮度分区自动回退成画面亮度；3) 0% 画面亮度是纯黑，但控制条/提示仍可见；4) 分区框和胶囊都必须挂在 `.art-video-player` 子树，全屏时才看得到。安卓端待对齐。 |
| 2026-12-22 | 选集抽屉显示每集标题，右上角切换列表 / 宫格视图 | PC | 💻 仅 PC | `Player.tsx`：选集抽屉头部改为 `.drawer-head`，右上角新增 `.ep-view-btn`（`list`/`grid` 图标）切换排列并持久化 `smx.epView`；新增 `episode-list` 列表视图与 `splitEpisodeTitle()`，把「第1集 初见 / 01 初见 / 第1集：初见」拆成集数+标题，现有宫格保持不变；`cms.ts` 的 `cleanEpisodeName` 截断上限从 26 放宽到 80，避免长集标题在解析阶段被砍掉。 | 1) 列表视图右击勾选下载、当前集高亮、下载勾选框位置都要保留；2) 宫格只显示 `e.name`，完整集名放 `title` 提示；3) 短集名如「第1集」「正片」不硬拆标题；4) 列表标题允许换行，宫格仍单行省略。安卓端待对齐。 |
| 2026-12-22 | 拖动进度条时固定位置显示画面预览小窗 | PC | 💻 仅 PC | `PlayerBar.tsx`：新增 `SeekPreview`，拖动进度条时用同一直链另起一个静音 `<video>`（HLS 走第二个 hls.js 实例，带 Referer），按拖动时间 seek 取帧；小窗固定在进度条上方居中，右下角显示时间点，松手收起；`Player.tsx` 把 `mount(url)` 的直链与 referer 以 `stream` 状态传给 `PlayerBar`。 | 1) 预览 `video` 只在第一次拖动时创建，隐藏时保留实例，避免每次拖动重新拉清单；2) 不画 canvas，避免跨域污染；3) 片源取不到帧时显示占位提示并保留时间；4) 原进度条悬停气泡保留，拖动显示预览时隐藏气泡避免重叠；5) 小窗必须在 `.player-bar` 内，全屏才可见。安卓端待对齐。 |
| 2026-12-22 | 进度条画面预览改为鼠标悬停触发，拖动时只看主画面 | PC | 💻 仅 PC | `PlayerBar.tsx`：`previewActive` 改为 `!dragging && hintT !== null`；悬停进度条显示固定预览小窗（含时间点），按住拖动时隐藏预览且不显示原时间气泡；鼠标移出或松手收起；无预览直链时才回退旧的悬停时间气泡。 | 1) 悬停预览仍复用同一个隐藏 `SeekPreview` 实例，首次悬停才创建；2) 拖动时主画面已经跟着 seek，小窗会和主画面重复，必须隐藏；3) 松手后 `hintT` 置空，避免指针还停在条上时预览残留。安卓端待对齐。 |

| 2026-12-23 | 漫威 / DC 入口改纯 Logo 按钮 + 宇宙泳道编年史视图 | PC | 💻 仅 PC | `Categories.tsx`：漫威 / DC 改用 `.chip-ip` 58×36 纯 Logo 按钮（方案 G，`assets/marvel-logo.svg`、`dc-logo.svg`，选中态红 / 蓝金发光，tooltip「漫威宇宙 / DC宇宙」）；新增 `pages/IpChronicle.tsx`：按宇宙泳道展示，电影与剧集混排（剧集紫边+「剧集」角标）；`IpCategory.tsx`：默认「编年史」，右上角保留「编年史 / 海报墙」切换，编年史支持宇宙筛选、全部/仅电影/仅剧集、上映时间（现实）/ 漫威剧情时间线 / 按系列排序并持久化；`ipdb.ts` 新增 `IpUniverse`、`ipUniverseOf`、规则年份与 2025–2026 新片（复联5 2026、蜘蛛侠崭新的一天 2026、夜魔侠重生 2025、钢铁之心 2025），`ipfeed.ts` 读取旧缓存时重打标签并合并新字段；`build/ipcache.json` 重建（漫威 96 / DC 65）。 | 1) 「漫威剧情时间线」只对 MCU 主宇宙生效，DC 下拉不显示该项，其他宇宙回退按现实年份；2) 旧本地 `ip-cache.json` 没有 `year/universe`，必须在 `ipfeed.load/normalizeStore` 里用 `ipTagOf` 重打标签，否则旧缓存看不到新泳道；3) 采集站偶发把 `vod_year` 返回成数字，`refreshItem` 统一转字符串，否则 `Poster → metaKey` 调 `.trim()` 直接白屏；4) 编年史工具栏两行高度由 `--ip-sticky-h` ResizeObserver 测量，同步调 `.frost-band` 高度；5) 编年史按 `owner|系列|类型|序号|年份` 去重，保留有封面的条目。安卓端待对齐。 |
| 2026-12-22 | 播放设置集中面板 + 画面缩放/裁剪 + 硬解/软解 | PC | 💻 仅 PC | `PlayerBar.tsx`：新增 `.pb-settings` 齿轮按钮和 `.ps-panel`，统一收拢播放速度、画面缩放（默认/16:9/4:3/填充/原始/裁剪）、解码方式（硬解/软解）、4K 超分与 AI 当前帧超分；`Player.tsx` / `Local.tsx`：按 `settings.videoZoom` 统一计算 video 矩形并写入 `--mx-video-*` 变量，`app.css` 用 `.mx-geom .art-video` 覆盖 Artplayer 内联尺寸，保留弹幕下移带；`shared/types.ts` / `store.ts` / `service.ts` 新增 `videoZoom`、`decodeMode`；`main/index.ts` 在 ready 前读取 settings.json，软解时追加 `disable-accelerated-video-decode/encode`。 | 1) 解码开关必须在 Chromium 初始化前决定，且不能调用完整 service，只能直接读 raw settings.json；2) 画面缩放必须用 CSS `!important` 顶住 Artplayer 自己写的 width/height/margin，否则 resize 会被改回去；3) 原始尺寸按 videoWidth/videoHeight 居中，裁剪用 `object-fit: cover`，16:9/4:3 强制目标比例框并居中；4) 缩放几何需与 `danmakuShift` 的 `band` 叠加，`--mx-video-top` 从 band 起算；5) 软解切换后提示「重启软件生效」，重启验证 renderer 命令行已带 `--disable-accelerated-video-decode`。安卓端待对齐。 |

| 2026-12-23 | 漫威 / DC 片单补齐 + 别名匹配修复 | PC | 💻 仅 PC | `ipdb.ts`：补齐 2025–2026 新片/剧集（神奇4侠初露锋芒、雷霆特攻队、蜘蛛侠崭新之日、女巫阿加莎、回声、假如三季、漫威丧尸、你的好邻居蜘蛛侠、奇迹人、幻视任务、X战警97、暗影蜘蛛侠、惩罚者最后一击、钢铁之心修正为剧集，以及女超人/泥面人/绿灯军团/和平使者 S2/生物突击队/V字仇杀队等）；修正“剧情片”被误判为剧集、剥离片名尾部年份、按类型+年份分桶；`build-ipcache.ts` 用规则年份做 canonical key 去重并优先选年份匹配的片源；`ipfeed.ts` 启动时无条件把随包片池并入本地缓存并按新规则重打标签，认不出的旧脏条目直接丢弃。重建 `build/ipcache.json`：漫威 109（电影 77 / 剧集 32）、DC 60（电影 37 / 剧集 23）。 | 1) 采集站同名不同片靠年份过滤；2) 关键词必须覆盖采集站别名（神奇4侠、雷霆特攻队、崭新之日、女巫阿加莎、超胆侠、绿灯军团）；3) 旧缓存重打标签后认不出的直接丢弃，避免「假如爱有天意」「钢铁之心(电影版)」这类脏条目残留；4) 剧集类型判断不能只用“剧”单字，否则剧情片/喜剧片会被误判。安卓端待对齐。 |
| 2026-12-23 | 电影 / 剧集 / 综艺 / 动漫 / 纪录片分类筛选 | PC | 💻 仅 PC | `Categories.tsx`：工具栏新增「筛选」按钮 + 浮窗（年份 / 地区 / 类型，单选可组合，带已选角标和清空）；`shared/catfilter.ts` 统一选项与匹配规则；`types.ts` / `cms.ts` 新增 `Vod.classes`（vod_class）；`service.ts` 的 `categoryFeed(bucket, page, filter?)` 走 `categoryFilteredFeed`：按筛选收窄站点分类、服务端 year/area 辅助、最多拉 2–3 页聚候选池再本地过滤分页，结果缓存 10 分钟，换一批继续用 feedSeed 洗牌；筛选生效时隐藏分类 Hero、不写普通分类缓存，空结果给重置引导，切换分类自动清空筛选。 | 1) 采集站对 `year`/`area` 参数支持不一致（ffzy/lzi/dytt 部分有效，guangsu/ry 等忽略），必须本地过滤兜底；2) 地区按 `vod_area` 第一个署名地区归一（合拍片如「中国大陆 / 中国香港」归中国大陆）；3) 类型优先用 `vod_class`，旧缓存/缺字段用 `typeName` 兜底；4) 纪录片源多数只标「纪录片」，类型选项按实测常见标签收敛；5) `categoryFeed` 的 IPC/preload 签名增加可选 `filter`，不改旧调用。安卓端待对齐。 |

## 待开发候选池（两端通用，未开始）

- 片头片尾自动跳过（按剧集记忆秒数，跨集复用）
- 播放失败自动换线路/换源并续播进度
- 下载增强：仅 Wi‑Fi、队列暂停/继续、通知栏进度、看完自动清缓存
- 本地/NAS 视频刮削：文件名识别剧名季集，拉海报简介并归并为剧集
- 字幕与解码：外挂字幕、时间偏移/字号、硬解/软解切换
- 搜索多源合并去重，同名同季聚合展示
- Android 分享/外部打开（视频链接、本地文件用 MovieSMX 打开）
- 桌面快捷方式 / 小组件（继续观看、搜索、豆瓣）
- 弹幕过滤：关键词屏蔽、同屏密度、时间段
- 平板键鼠 / 手柄映射

## 新增条目模板

在「功能对照清单」表格追加一行：

```md
| 2026-XX-XX | 一句话功能名 | 安卓 / PC / 双端 | 📱 仅安卓 等 | 关键文件、核心做法 | 踩过的坑、兼容注意、验证要点 |
```

## 同步流程建议

1. 一端做完新功能，先更新本文件（记清做法和坑）。
2. 同一提交里把 `docs/FEATURE-PARITY.md` 复制到另一仓库。
3. 另一端开发前先扫清单：优先处理 📱 仅安卓 / 💻 仅 PC 条目；完成一项把状态改为 ✅ 已双端。
4. 发版前检查清单里是否还有漏同步的 🚧 项。