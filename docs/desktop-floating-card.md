# 桌面悬浮卡片

日期：2026-12-05。

拖动顶部日期栏或卡片四周留白可移动卡片。在当前显示器工作区的任一边缘 24px 内出现流体预览，松手后吸附。贴边后移出鼠标 200ms 自动隐藏，原位置保留 10px 透明热区；移入热区可恢复。拖拽、键盘焦点在卡片内时暂停自动隐藏。

浮空松手时用指针速度预测 120ms 后的位置；预测点距边缘小于 42px 时吸附。刚从边缘拉离后 260ms 内不会立刻吸回同一边，避免临界点抖动。

贴边后可点击日期栏右侧的收起按钮，或向外拖动超过 40px。卡片会收成胶囊，左右边缘为 38×50px，上下边缘为 46×38px，向屏幕边沿内嵌 5px。胶囊可沿边滑动，向屏幕内侧拉动时先拉出液桥，达到 36px 时断开并回弹为 68×36px 的浮空胶囊。浮空松手后展开卡片，吸附到另一侧时保持胶囊形态。点击或通过 Enter/Space 激活胶囊时，毛玻璃面板沿同一位置展开，内容随后显现。

## 状态与事件

| 当前状态 | 事件及条件 | 下一状态 |
| --- | --- | --- |
| `FLOATING` | 拖动后最近距离 `<24px` | `MAGNETIC_PREVIEW` |
| `MAGNETIC_PREVIEW` | 离开预览范围 | `FLOATING` |
| `MAGNETIC_PREVIEW` | 松手 | 以拖动前的卡片或胶囊形态吸附 |
| `DOCKED_EXPANDED` | 无拖拽、无焦点、移出 200ms | `DOCKED_AUTO_HIDDEN` |
| `DOCKED_AUTO_HIDDEN` | 进入热区或聚焦热区 | `DOCKED_EXPANDED` |
| `DOCKED_EXPANDED` | 点击收起或向外拖动 `>40px` | `DOCKED_COLLAPSED` |
| `DOCKED_EXPANDED` | 向内拖动 `>36px` | 按新坐标进入自由悬浮或磁吸预览 |
| `DOCKED_COLLAPSED` | 点击或键盘激活 | `DOCKED_EXPANDED` |
| `DOCKED_COLLAPSED` | 向内拖动 `≥36px` | 以胶囊形态离开边缘，松手后展开或重新吸附 |

`BEGIN/MOVE/END/CANCEL` 由同一控制器接收。只接受当前主指针；使用 pointer capture 接收卡片外的拖拽，失焦、取消和丢失 capture 都会退出拖拽。取消恢复手势前的状态和位置。窗口 resize 会终止拖拽并按工作区夹紧坐标；恢复较大窗口时恢复原展开尺寸。四边等距时优先保持当前边，避免角落抖动。阈值均为 CSS 逻辑像素。

## 文件职责

- `frontend/src/desktop/floatingCardModel.ts`：纯 FSM、边缘距离、吸附和折叠几何。展开位置独立保存，隐藏和缩小不会覆盖它。
- `frontend/src/desktop/FloatingDesktopCard.tsx`：指针捕获、隐藏定时器、焦点保护、共用插值坐标和原生 IPC。原生区域更新串行合并，避免慢调用回放过时动画帧。
- `frontend/src/desktop/liquidDockRenderer.ts`：WebGL 2D SDF 圆角矩形与屏幕边界的平滑并集，独立渲染卡片底色遮罩。
- `frontend/src/desktop/floating-card.css`：清晰内容层、把手、透明热区、调试条及减少动态效果适配。
- `desktop/src-tauri/src/card_surface.rs`：虚拟桌面工作区、DPI 换算、原生鼠标穿透与展开位置持久化。

液化背景通过 WebGL 2D SDF 和二次多项式平滑最小值（smin）融合卡片与屏幕边界。24px 是预览和融合半径，36px 是向内拉离阈值；贴边拉动时先产生阻尼伸展，未拉断便松手会弹回边缘。松开或吸附后用半隐式欧拉弹簧收敛，按 120Hz 子步进保持稳定。胶囊轮廓和液桥使用主题前景色，展开时交接到以主题背景色为底的毛玻璃。React 内容在 WebGL 画布的同级 DOM 层，始终清晰。吸附、隐藏、折叠和中途反向操作共用同一矩形。默认动效可见，系统要求减少动态效果时直接完成空间变换。

## Windows 原生宿主

### 毛玻璃面板

面板按胶囊的当前坐标、宽高和圆角起步，展开时圆角先变圆再收敛到 24px。玻璃逐步显现，面板内容经过短暂延迟后淡入，文字和控件始终处在清晰的独立图层。透明度滑块控制玻璃底色的浓度。

Windows 通过 `desktop_backdrop.rs` 在内存中采样卡片背后的桌面。GDI `SRCCOPY` 不包含 layered 窗口，宿主保持 layered，避免将自身文字与控件重复采入背景。面板可见时前端约每 120ms 请求一次采样，四周额外采样 32px，以 CSS 模糊和饱和度滤镜生成毛玻璃。帧以 BMP 字节经 IPC 返回，前端用 Blob URL 展示和释放，内容不保存到磁盘或传输到远端。相同帧通过哈希跳过重复返回。浏览器预览使用 `backdrop-filter` 模糊页面内背景。

原生几何换算使用 WebView 的 `devicePixelRatio`，同时覆盖系统 DPI 与 WebView 缩放；采样位置、鼠标命中、工作区尺寸和保存位置使用同一比例。采样状态可通过调试按钮的提示查看，采样失败不隐藏卡片内容。

透明宿主覆盖所有显示器工作区构成的虚拟桌面边界，不覆盖任务栏；显示器之间的空隙保持透明。背景保持透明，以卡片、热区、调试按钮的命中矩形驱动原生鼠标穿透。16ms 轮询在鼠标进入可操作区域时启用交互，其他位置可操作下方桌面应用；拖拽期间保留指针捕获，因此卡片可跨屏移动。

每秒检查工作区和 DPI 变化。宿主的全工作区尺寸及动画中的临时矩形不会写入原有窗口配置；松手只保存展开卡片的位置。原有展示模式、Alt 临时操作、透明度、置顶和托盘继续由既有桌面逻辑管理。卡片尺寸沿用配置，原生宿主关闭系统边框缩放，以免将宿主窗口误缩为卡片大小。

## 验证命令

在 `frontend` 中运行：

```powershell
node tests/floating-card-model.mjs
pnpm typecheck
pnpm build:desktop
$env:PLAYWRIGHT_CHANNEL='chrome'
pnpm exec playwright test floating-card.spec.mjs desktop-widget.spec.mjs --workers=2
```

在仓库根目录运行：

```powershell
cargo +stable-x86_64-pc-windows-gnu test --manifest-path desktop/src-tauri/Cargo.toml
cargo +stable-x86_64-pc-windows-gnu build --manifest-path desktop/src-tauri/Cargo.toml
cargo fmt --manifest-path desktop/src-tauri/Cargo.toml --check
```

浏览器测试覆盖业务内容之外的磁吸、隐藏、热区恢复、折叠与主动恢复、取消、resize、深色主题和减少动态效果；Windows 鼠标穿透和真实屏幕边缘行为需同时在原生窗口中检查。

## 本次验证记录

- 前端类型检查、桌面构建及现有 `pnpm test` 数据契约回归通过；新增四边 FSM 测试通过。
- 浏览器新增交互测试 2 项通过；原有桌面测试 9 项通过（系统拖窗标记断言更新为 FSM 拖动入口后，对应 TOTP 用例重跑通过）。
- GNU 原生构建、37 项 Rust 测试及格式检查通过。
- 已打开原生窗口检查渲染；Windows 自动化工具持续将卡片位置命中识别为下层 Chrome，未能可靠完成原生拖拽、鼠标穿透与热区恢复验收。上述原生交互仍待手动确认，浏览器结果不替代此项验收。

当前采样背景实现的原生渲染、四边拖动、鼠标穿透与跨 DPI 显示器行为仍需现场验收；前述历史材质验证不代表当前采样实现已通过原生验收。
