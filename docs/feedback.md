# Game Feedback

Record confirmed Engine, SDK, template, build, asset, runtime, or browser issues
encountered while developing this game. This file and the root `README.md` are
shipped unchanged in the Web ZIP. Keep credentials and private URLs out of it.

### 2026-12-02 — Sandbox rejected spawned `pnpm` / devkit processes

- Scope: build / runtime
- Reproduction: `pnpm test` / `forgeax dev start` launched through the agent shell
  without a clean environment returned `os error 2` on `spawn pnpm`.
- Expected: the project CLI runs from the project directory.
- Actual: injected shell environment broke the devkit's child-process resolution.
- Evidence: early stage-1 build logs; resolved by invoking the CLI with a clean
  environment (`env -i HOME=… PATH=…`) and using the project-local SDK install.
- Status: workaround

### 2026-12-02 — `pnpm-workspace-state-stale`

- Scope: build
- Reproduction: repeated `forgeax project check` after template asset edits.
- Expected: workspace state is derived from the manifest.
- Actual: pnpm reported a stale workspace state.
- Evidence: `pnpm-workspace.yaml` now declares `packages: ['.']` explicitly.
- Status: fixed

### 2026-12-02 — Engine realm plugins need a self-contained scene root

- Scope: Engine / asset
- Reproduction: `undrawn/engine` spawned visual entities without `ChildOf` to an
  owned root; the template `gameScene` is not mounted because `forge.json#roots`
  only assembles the two UNDRAWN packs.
- Expected: procedural voxels and residents appear in the 3D preview.
- Actual: blank 3D field with no runtime error.
- Evidence: all visual entities are now `ChildOf(sceneRoot)` in
  `assets/undrawn/engine.pack.ts`; validated by CDP screenshots.
- Status: fixed

### 2026-12-02 — Official `project play` / `dev verify` blocked in this sandbox

- Scope: browser / runtime
- Reproduction: `forgeax dev start` / `forgeax project play` from the agent shell.
- Expected: an owner-browser runtime for acceptance.
- Actual: browser automation is blocked by the environment; no owner browser starts.
- Evidence: 2026-12-03 re-run — `pnpm exec forgeax project play scripts/playthrough.mjs --require-ui --json`
  returned `play-not-ready` / `session-failed` / `browser.newPage: Target crashed`;
  `pnpm exec forgeax dev verify --json` returned `live-discovery-invalid` / `spawn EPERM`.
  2026-12-03 B4 re-run (after the R00 opening-menu step was added to `playthrough.mjs`):
  `project play ... --timeout-ms 120000` still returned `play-not-ready` /
  `session-failed` / `browser.newPage: Target crashed` (0 steps), and `dev verify`
  still returned `live-discovery-invalid` / `spawn EPERM` — the B4 menu does not
  change the sandbox blocker.
  `AGENTS.md` requires a blocked check to be reported as **unverified**, never as a pass.
  Acceptance was performed instead with an externally started Chrome over CDP plus a
  static preview of `dist/` (supplementary regression only). See README "开发命令".
- Status: blocked

### 2026-12-03 — `game-3d` template README and scripts described another game

- Scope: template
- Reproduction: `project package --format web-zip` attaches the root README and
  this file unchanged; the shipped README documented WASD / Rapier / vase editing.
- Expected: package documentation matches UNDRAWN's three-view puzzle.
- Actual: 305 lines of third-person reference text, plus 6 unused template probes.
- Evidence: README rewritten with the Template Disposition table; template probes
  removed; `template.json` identity changed to `@local/undrawn`.
- Status: fixed

### 2026-12-03 — Solved plate clipped its own navigation line

- Scope: runtime / browser
- Reproduction: clear a level at 800x500, then inspect `#clear-card`.
- Expected: par badge, score and "下一关" all visible.
- Actual: fixed-height `overflow:hidden` card had `scrollHeight=112` vs
  `clientHeight=71`; the foot was cut off at `432 > 402`.
- Evidence: `fitClearCard()` now measures the real card and picks a tier; CDP
  geometry assertions in `scripts/cdp-smoke.mjs`.
- Status: fixed

### 2026-12-04 — Phone-width 3D strip cropped the level

- Scope: runtime / engine camera
- Reproduction: open L03 at 480x820, where the rail leaves a 223px strip of a
  480px canvas.
- Expected: the whole level fits the strip the player can actually see.
- Actual: the authored camera distance was tuned where the rail covers about a
  third of the canvas, so the same distance cropped the left and right corners
  (12.95 units away where ~44 were needed).
- Evidence: `fitDistance()` in `assets/undrawn/engine.pack.ts` scales the
  authored distance by the visible strip's half-angle; the `aspect` camera
  message gained an optional `visible` share (protocol v4 stays compatible);
  CDP assertion "the camera frames the level inside the visible strip".
- Status: fixed

### 2026-12-04 — Rule card clipped at phone width

- Scope: runtime / browser
- Reproduction: L03 at 480x820, where the rail leaves 84px for the plate.
- Expected: formula, legend and goal all readable.
- Actual: fixed height thresholds picked `mini`, whose content needs 111px on a
  rail that narrow, so the formula's first line and the goal were both clipped.
- Evidence: `updateRuleDensity()` now measures each tier instead of comparing
  against constants; CDP assertion "the rule card is never clipped at phone
  width".
- Status: fixed

### 2026-12-04 — Phone toast was squeezed into three lines

- Scope: runtime / CSS
- Reproduction: switch level at 480x820.
- Expected: the toast stays on one line.
- Actual: the narrow override sat BEFORE the base `.toast` rule, so on equal
  specificity the base 40% cap won (89px) and "第 03 关 · 未绘之物" wrapped into
  three centred lines.
- Evidence: the override moved into the later narrow block, next to the other
  rules that must win over the base sheet; CDP assertion "the phone toast stays
  on one line".
- Status: fixed

### 2026-12-04 — `max-content` columns pushed the drawings past the rail

- Scope: runtime / layout
- Reproduction: L01 at 1024x768 with the raised 42px cell cap.
- Expected: the three sheets never overflow the rail.
- Actual: the nowrap axis caption widened the panel past its own pixel grid, so
  `#views` reported `scrollWidth - clientWidth = 9` and the rightmost caption
  was hard-clipped.
- Evidence: `--panel-w` caps each panel head at its grid width, and
  `renderViews()` keeps a measured two-pass safety net; `overflowX` is now 0 at
  every probed viewport.
- Status: fixed

### 2026-12-04 — A narrow panel ellipsized the axis away

- Scope: runtime / layout
- Reproduction: L01 at 1024x768, where the side view is a single 1x1 cell.
- Expected: the axis stays readable.
- Actual: the caption was one nowrap string, so the ellipsis reduced
  "S(z,y) · 浅紫" to "S(…".
- Evidence: the caption is split into axis and colour name, and `data-tight` is
  measured per panel width so the axis survives; CDP assertion "a narrow panel
  keeps its axis and drops only the colour name".
- Status: fixed

### 2026-12-05 — 造化插件预览宿主识别不到 ForgeAX 0.5.0 的引擎入口

- Scope: build / tooling
- Reproduction: 造化插件（Game Builder）`preview_start`；构建步骤本身返回
  `ok: true`，`dist/` 产物完整。
- Expected: 预览宿主直接托管 `dist/`。
- Actual: `preview_start_build_failed` —「The Tian Gong Engine output HTML does
  not contain a recognized engine module.」宿主只认两种入口：单个
  `/assets/index-<hash>.js` 引擎模块，或带平台初始化标记的托管引导脚本；
  ForgeAX 0.5.0 产出的是 `/assets/engine-<hash>.js` 加一个 rolldown runtime
  chunk，而平台初始化是独立的非 Pack 运行时入口
  （`assets/runtime/zaohua-platform-init.js`）。
- Evidence: 宿主 `locateEngineModule()` 的匹配规则与 `dist/index.html` 的
  module 脚本列表；同一份构建上 `project play` 与 `dev verify` 均通过，
  `forgeax dev start` 可正常托管。没有手改 `dist/` 绕过。
- Status: fixed（2026-12-06 升级到造化插件 1.1.156 后 `preview_start` 成功，
  宿主 5 项必需检查全部 passed；1.1.155 与 ForgeAX 0.5.0 的入口约定不匹配）

### 2026-12-06 — 浏览器宿主不传 `canvasPixelRatio`，Retina 屏上 3D 只有半分辨率

- Scope: engine / runtime（devkit 生成的浏览器宿主）
- Reproduction: 在 2× 屏的 Chromium 里打开 `dist/`（造化预览宿主同样如此），
  量取 `<canvas id="app">`：CSS 尺寸 697×572，`devicePixelRatio = 2`，而
  `canvas.width/height` 也是 697×572。
- Expected: 画布后备缓冲按设备像素比分配（1394×1144），3D 边缘清晰。
- Actual: 桌面宿主按「1 物理像素 / CSS 像素」渲染，画面被浏览器放大 2×，
  体素边缘与网格线明显发虚；DOM 文字不受影响。`@forgeax/engine-app` 的
  `CreateAppOptions.canvasPixelRatio` 存在，但 devkit 生成的浏览器宿主从不
  传它（只有微信宿主用 `display.pixelRatio`），`forgeax project build` 也没有
  对应选项；宿主每帧的 `canvasAspectPlugin` 会用宿主自己的比例重设缓冲，
  所以游戏侧调用导出的 `syncCanvasDrawingBuffer(canvas, undefined, dpr)`
  也会被下一帧覆盖。`maxCanvasPixelRatio` 只在 `measureCanvasDrawingBuffer`
  里作为上限使用，宿主同样没有接线。
- Evidence: `engine-app/src/browser.ts` 的 `createApp` 选项与
  `canvasAspectPlugin(() => { syncCanvasDrawingBuffer(canvas, undefined,
  opts?.canvasPixelRatio); return canvas; })`；`canvas-sizing.ts` 的
  `drawingBufferPixelRatio()`（桌面分支返回 1）；`engine-devkit/dist/index.mjs`
  中 `pixelRatio` 只出现在微信宿主；页面内实测的画布属性。
- Status: blocked（需要引擎侧给宿主一个 `canvasPixelRatio` 开关或项目级配置；
  游戏侧无可用配置项，未改 `dist/`，未绕过宿主）
- Workaround（项目侧，2026-12-06 已上线）：宿主用 `canvas.clientWidth` 分配后备
  缓冲，而 `clientWidth` 不受 transform 影响，所以 `ui-controller.ts` 的
  `alignCanvas()` 把画布 CSS 尺寸设为「窗口 × min(devicePixelRatio, 2)」，再用
  `#app-shell > canvas { transform-origin: 0 0; transform: translate(-shift)
  scale(1/scale) }` 缩回窗口。2× 屏上缓冲实测 1840×1380（窗口 920×690），渲染
  矩形仍为 920×690，位移不变；DPR 变化由 `matchMedia('(resolution: Ndppx)')`
  监听，画布被宿主替换由 `#app-shell` 的 MutationObserver 兜住，teardown 清理
  内联尺寸与变量。1× 屏上 scale = 1，行为与之前完全一致。引擎侧修复后应删掉
  这段 workaround。

### 2026-12-06 — 画布后备缓冲变化后引擎不重算采样密度，天空停在低分辨率变体

- Scope: engine / runtime（`@forgeax/engine-app` 的 aspect 消息时序）
- Reproduction: 2× 屏上打开游戏。宿主先按「1 物理像素 / CSS 像素」分配画布
  （缓冲 920×690），UI 发出第一条 camera aspect 消息；随后项目侧的
  `alignCanvas()`（见上一条的 workaround）把 CSS 尺寸放大，宿主才把缓冲重分配
  到 1840×1380。
- Expected: 缓冲从 920 变成 1840 之后，引擎应当重新评估「当前采样密度是否
  够」，并把结果通知给依赖它的内容（这里是天空贴图的 soft 变体）。
- Actual: 引擎只在收到 aspect 消息时评估一次（`buffer.width < expected * 0.75`
  → soft），之后没有任何新消息，引擎就停在第一次的判定上：天空一直是
  soft 变体，839 颗星里只保留 77 颗亮星，并且所有一纹素特征被丢弃。
  表现是「深色背景上完全没有星星」，而画面其余部分已经是 2× 清晰度。
- Evidence: 页面内实测 iframe `innerWidth = 920`、`devicePixelRatio = 2`、
  `canvas.width = 1840`；天空诊断（临时横带/方块）量出星数约 77–84 而非 839；
  修复后同一位置星点全部出现。
- Status: blocked（引擎侧应当在缓冲尺寸变化时重新评估，而不是只在 aspect 消息
  到达时评估一次）
- Workaround（项目侧，2026-12-06 已上线）：`ui-controller.ts` 新增
  `watchBuffer()`，用 MutationObserver 监听画布 `width`/`height` 属性变化并重新
  发送 aspect 消息，teardown 里 `disconnect()`。引擎侧修复后应删掉这段。

### 2026-12-06 — 标准材质的中等反照率在当前曝光下被压到近象牙色

- Scope: engine / render（`Materials.standard` + 色调映射）
- Reproduction: 在 01 关给「改写后可达性预览」的路线脚印用
  `Materials.standard`（baseColor 由居民色加深到约 0.45、alpha 0.9、
  emissive 0.25），贴在象牙色方块顶面上。
- Expected: 脚印明显比方块暗，能看出「这是居民会踩的位置」。
- Actual: 屏幕上量到脚印 `rgb(195,183,159)`、方块顶面 `rgb(226,227,226)`，
  对比约 1.5:1；而把 baseColor 降到 0.25 以下（同样材质、同样光照）才接近
  2:1。同一场景里居民棋子（baseColor 约 0.6 的标准材质）实测
  `rgb(220,212,193)`，与脚印几乎同值——说明日光（intensity 1.45）加色调映射
  把 0.45–0.6 这一段反照率全部压到了 0.85 附近，中间调基本没有层次。
- Evidence: 截图取色（`/tmp/png-sample.mjs` 逐像素读 PNG），同一构图下三种
  baseColor 的实测值；改成 `Materials.unlit` 后 authored 0.29 实测
  `rgb(172,159,133)`，与方块约 2:1，脚印可读。
- Status: open（如果这是有意的曝光曲线，建议在文档里给出「标准材质在中高
  反照率区间会被压缩」的说明，或者暴露一个曝光参数；否则贴花类标记只能用
  unlit）
- Workaround（项目侧）：路线脚印改用 `Materials.unlit` + 透明混合，authored
  颜色取居民色加深到约 0.25–0.3。

### 2026-12-06 — 另一个 WebGPU 画面在渲染时 `project play` 随机步失败

- Scope: engine / devkit（`project play` 的帧循环看门狗）
- Reproduction: 内置浏览器里开着一个 2× 仿真的游戏预览标签（WebGPU 持续渲染），
  同时跑 `forgeax project play scripts/playthrough.mjs --require-ui`。
- Expected: 验收稳定通过。
- Actual: 连续两次在**不同**的步（`r10-hover-incremental`、`r14-miniature-stage`）
  失败，错误都是 `app-system-update-failed`：
  `expected: world.update(world), renderer.draw(world), and frame-loop callbacks
  complete w…`（读投影 `undrawn.session` 不可用）。把预览标签停在主菜单
  （不再渲染 3D）后重跑，同一份代码 25 步全部通过，console 0 / page 0。
- Evidence: `.forgeax/diag/artifacts/play/scripts/playthrough/15-failure.png`、
  `19-failure.png`；通过的那次 `artifacts/play/scripts/playthrough/play.json`
  （`passed: true`、`layout: []`）。
- Status: open（看门狗在机器被第二个 GPU 画面抢占时误报，或者帧预算过紧；失败
  步随机说明不是某一步的逻辑问题）
- Workaround（项目侧）：跑验收前先把其它游戏预览标签停在主菜单。

### 2026-12-06 — 浅色小曲面上的 clearcoat 会把整块颜色洗白，居民与平台只差 1.14:1

- Scope: engine / render（`Materials.standard` 的 clearcoat + 同一套曝光）
- Reproduction: 03 关（三位居民站在象牙色平台上），2× 屏截图取色：居民棋子
  `rgb(219,211,191)`（A）、`rgb(213,213,220)`（C），象牙平台顶面
  `rgb(227,227,227)`；A/C 与平台的对比度分别只有 1.14:1 / 1.12:1。
- Expected: 居民是玩家要在场景里「找出来」的东西，应当明显比平台深，并且
  A/B/C 三色一眼可分。
- Actual: 棋子只能靠轮廓辨认，三位居民之间只差一层很淡的色相。原因是上一条
  曝光压缩的延伸：baseColor 约 0.6 的标准材质已被压到 0.85 附近，再叠一层
  `clearcoat: 0.55`，在棋子这种小曲面上高光铺满整个可见面，颜色被洗成近白。
- Evidence: 截图取色（同一条目里的 `/tmp/png-sample.mjs`）；把 baseColor 降到
  0.26 附近并去掉 clearcoat 后，同一构图实测 A `rgb(176,159,120)`（2.00:1）、
  B `rgb(124,177,178)`（1.84:1）、C `rgb(158,156,173)`（2.07:1）。
- Status: open（与上一条同源：如果曝光曲线是有意的，建议文档里写明
  「浅色 + clearcoat 的小物件会被洗白」；否则小物件应避免 clearcoat）
- Workaround（项目侧）：`residentMaterial()` 去掉 clearcoat，改为在 HSL 里
  加饱和度（×2）并把明度乘 0.30。注意不能用「逐通道对比度拉伸」：关卡色都是
  通道值全部高于 0.5 的浅粉彩，逐通道拉伸会直接钳到灰，C（浅紫）实测会变成
  `rgb(165,165,177)`，色相丢失。

### 2026-12-06 — 相机取景只上报「可见宽度」，手机竖屏的可见高度被漏掉

- Scope: engine / camera（宿主 → 引擎的 aspect 消息）
- Reproduction: 390×844 竖屏，编辑区（图纸 + dock）盖住画布下方约 79%，3D
  只剩顶部 181px 的条带。相机按整张画布取景，关卡中心落在条带底边附近，
  近半关卡被编辑区挡住。
- Expected: 相机能把关卡放进「实际可见的那块画布」。
- Actual: 宿主只上报 `aspect` 与 `visible`（可见宽度占比），没有可见高度；
  引擎的 `fitDistance()` 因此只能做横向拟合，竖向仍按整张画布算。
- Status: open（建议 aspect 消息带可选的 `visibleY`，或引擎提供
  `camera.setVisibleRect(...)`）
- Workaround（项目侧）：协议升到 v9，aspect 消息新增可选 `visibleY`；引擎把它
  乘进 `fitDistance()` 的竖向 tan。**注意配套的两件事**：① 条带高度变化时
  必须同时重算画布位移（`alignCanvas()`）并重发 aspect，只调 `sendAspect()`
  时相机距离已对、画布中心仍是旧条带的，画面照旧被裁；② 竖向拟合的余量
  必须放在分子（`drop * FIT_MARGIN / tanStripY`），放分母会让近角落在条带
  **外** 12%，手机上最下面那块方块会被切掉。

### 2026-12-08 — `project package --format single-html` 要求宿主只有一个模块入口，SDK + 内置运行时做不到

- Scope: build / package（`forgeax project package --format single-html`）
- Reproduction: `forgeax project build`（成功，101 个产物 / 18 MB）之后执行
  `forgeax project package --format single-html --output artifacts/release/undrawn.html --json`。
- Expected: 产出可离线分发的单文件 HTML。
- Actual: `single-html-entry-ambiguous`，`detail: {"external":3,"inline":0}`——
  `dist/index.html` 里有三个 `<script type="module">`（rolldown runtime + 两个 engine
  chunk），打包器要求恰好一个模块入口。
- Status: open（建议：宿主在 SDK + bundled-runtime 模式下把入口收敛成一个模块，或让打包器
  支持多入口内联；5.6 MB 的 wasm 能否内联也需要一并说明）
- Workaround（项目侧）：发行走 `web-zip`。已实测：6.9 MB / 86 文件 / 附 sha256 与源码
  commit，`base: "./"`；解压到临时目录后从子路径用普通静态服务器托管即可运行，实测
  「开始新游戏 → 点亮 F(1,0) → 改写世界」通关第 01 关（最优解 · 1 次改写）。

### 2026-12-10 — 后台 WebKit 重载时 WebContent 在销毁 WebGPU Worker 上下文时崩溃

- Scope: browser / runtime（Playwright WebKit 26.6，macOS，ForgeAX 0.5.0）。
- Reproduction: 通过本地 HTTP 打开 `project build` 的浏览器产物，等待首帧后重载页面。
- Expected: 浏览器销毁上一页的渲染 Worker，并正常启动下一页。
- Actual: Playwright 报 `Page crashed`。两份系统崩溃报告均为 `EXC_BAD_ACCESS`，
  栈经过 `WebCore::GPUDevice::contextDestroyed()` 和 `WorkerOrWorkletGlobalScope` 析构，
  顶帧是 `WebCore::InspectorInstrumentation::instrumentingAgents()`。
- Status: open。独立 UI 验证可以覆盖存档行为，完整游戏在 WebKit 下的重载仍待验证。

### 2026-12-11 — 后台 WebKit 经本地预览加载渲染 Worker 失败

- Scope: `forgeax project preview`（ForgeAX 0.5.0，macOS，Playwright WebKit）。
- Reproduction: 构建后运行 `pnpm exec forgeax project preview --port 4173 --json`，
  用后台 WebKit 打开 `http://localhost:4173/?play=1`。
- Expected: 载入第 01 关，渲染图纸和 3D 世界。
- Actual: WebKit 控制台报 `Worker load was blocked by Cross-Origin-Embedder-Policy`，
  页面显示 `plugin-startup-failed` / `render-worker-failed`。检查预览的 HTML 和
  脚本响应，均携带 `Cross-Origin-Embedder-Policy: require-corp`。
- Status: open。同一构建由本地静态服务器在 `127.0.0.1` 提供，保留 COOP 和
  COEP 响应头，可以加载并进入每日题。尚未确定差异来自预览响应还是主机地址。

### 2026-12-16 — Capturing a focused button changes the next keyboard target

- Scope: headless `project play`, `play.screenshot`.
- Reproduction: focus the tools opener, press ArrowDown then End, assert the reset
  button has focus, capture a screenshot and press Escape.
- Observed: a focusout fires on reset during capture. Escape targets BODY instead
  of the button. Replacing only capture with a 320 ms wait preserves focus.
- Workaround: verify the uninterrupted keyboard sequence first, reopen for
  the screenshot. Keyboard regression tests need a focus-preserving capture.

### 2026-12-20 — 页面离开与后台暂停的边界

- ForgeAX 0.5.0 在浏览器的 `pagehide` 上销毁场景。用 WebKit 发送带 `persisted: true` 的页面离开事件，也会走到此路径，并复现 12 月 10 日记录的 `GPUDevice::contextDestroyed()` 崩溃。
- 后台暂停使用 `visibilitychange`。R34 只模拟文档可见性，真正的刷新续局由独立步骤验证。

### 2026-12-23 — 构建产物带有构建机的绝对目录

- ForgeAX 0.5.0 在两个不同的项目目录下运行 `pnpm exec forgeax project build --base /undrawn/ --json`。两份构建的游戏源码、依赖锁文件和配置一致，各含 103 项资源。引擎脚本中的 `project.root` 与解压后的材质包 `sourceClosure` 含有各自的绝对路径。这也会影响依赖摘要、引用这些文件的脚本名和入口页。
- 公开试玩只部署 GitHub 托管环境从源码生成的产物。逐文件校验使用该次构建的 `forgeax-dist.json`，另行核对部署提交与线上运行结果。不要直接发布含个人目录的本机构建。
- 建议浏览器构建使用项目相对路径，并将本机调试路径保留在非分发的诊断信息中。
