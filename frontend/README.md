# Daywheel M1 前端

React 19、TypeScript、Vite 6、Tailwind CSS 3、TanStack Query 与 React Router。

## 启动

使用 pnpm 10.33.2，执行 pnpm install，然后 pnpm dev。后端需另行运行于 http://127.0.0.1:8000。开发服务器代理 /api，已预留 WebSocket 代理。生产静态部署需将 /api 反向代理给后端，并为浏览器路由配置 index.html 回退。

后端会话 Cookie 的 Secure 配置应与访问协议一致。公网使用 HTTPS；本地 HTTP 联调按 backend/app/config.py 的现有配置设置开发环境，不在前端读取或保存 Cookie。

## 检查

- pnpm typecheck
- pnpm test
- pnpm build

界面布局回归测试使用 Playwright，在 1440px 桌面和 390px 手机视口中模拟慢请求，检查日期切换、日历滚动、打卡、保存反馈、按钮宽度及通知浮层。测试自动启动 Vite，接口与 WebSocket 均使用模拟数据，无需运行后端或登录真实账号。

```powershell
pnpm exec playwright install chromium
pnpm test:layout
```

也可使用已经安装的 Chrome，省去下载测试浏览器：

```powershell
$env:PLAYWRIGHT_CHANNEL = 'chrome'
pnpm test:layout
```

pnpm test 使用模拟 fetch 核查 16 个真实端点的方法、路径、请求字段、Cookie 配置、204 响应，以及 TOTP challenge、锁定、422 和断网错误；它不代替后端联调或浏览器测试。

本次环境默认 pnpm offline=true 且全局工具目录不可写，安装实际使用 pnpm install --offline=false --store-dir .pnpm-store。安装与类型检查、契约检查通过。pnpm build 在 Vite 加载配置时因 Node 创建 esbuild 子进程出现 spawn EPERM，未完成生产打包或浏览器视觉验收。

## M1 范围

首次初始化后回到登录，初始化提交设备 IANA 时区。登录支持记住设备与独立 TOTP challenge。设置包含服务器持久化主题、主时区、密码、TOTP、设备会话和 PAT。所有写入等待服务器确认，失败显示未保存；主题即时预览在失败时恢复。PAT 明文仅存于弹窗组件状态，关闭清除，不进入 Query 缓存。

时间轮、待办、身体日志分别为 M2/M3、M4、M5 的明确占位。WebSocket 仅代理预留，不在 M1 虚构后端尚未实现的同步协议。设备时区差异提示允许切换主时区或本次暂不切换，窗口重新获得焦点时重查设备时区。

## 字体

使用仓库约定的中文与等宽字体回退栈，未依赖字体 CDN。public/fonts/README.md 说明可选自托管字体接入。

## P3-M2 桌面入口

`pnpm dev --host 127.0.0.1 --port 5174` 后访问 `/desktop.html`。桌面入口使用独立布局，与 Web 共用 `src/theme.css` 的主题配色和圆角，并同步账号的明暗主题设置；默认适配 340×540，时间轮、待办、日志通过顶部标签切换。服务器地址留空时使用同源 `/api/v1`；填写地址时，普通浏览器受该服务器的 Cookie / 同源策略约束。实际 Windows 客户端通过 Tauri 代理登录会话，不需要放宽后端 CORS。

```powershell
pnpm build:desktop
pnpm test:desktop
```

`build:desktop` 输出至 `../desktop/dist/desktop.html`，资源使用相对路径。`pnpm test` 同时执行桌面传输、离线队列与视图规则的 Node 测试；Playwright 桌面测试模拟接口、WebSocket 与原生事件，无需真实服务器。

`createDesktopBridge` 在检测到 Tauri 2 `__TAURI_INTERNALS__` 时调用原生命令，浏览器和 Node 中使用 fetch、内存事件及可注入的 `requestHandler`。`api_request` 的参数为 `{ request: { path, method, headers, body } }`，其中 `path` 不含 `/api/v1`，`body` 为 JSON 字符串。原生响应为 `{ status, headers?, body? }`，网络故障应拒绝 Promise 或返回 `status: 0`。其余命令及 `daywheel://` 事件的契约定义在 `src/desktop/desktopBridge.ts`。原生窗口、Cookie 加密和系统通知属于后续 Tauri 外壳里程碑；浏览器回退保存窗口偏好并模拟事件。

服务器快照与离线意图按服务器地址及用户 ID 分开持久化。退出登录保留该账号的待同步数据，重新登录同一服务器及账号后继续重放。只有七类意图可以入队；历史编辑、新增待办和提醒延后需要联网。断网前已发送的在线写入若未收到确认，会提示连接中断，不自动重试，以免日志重复累加。队列重放使用 `intent_id` 幂等键，按批次最多 500 条上传；服务端确认的成功、调整、跳过及冲突均从队列移除，连接失败保留原队列。

本地圆盘、待办与日志均由最后一次服务器快照叠加队列计算。恢复连接或点击「立即同步」后重放，再拉取服务器数据；调整时显示规划中约定的完整提示。长按活动 450ms 或 Shift+Enter 进入补录，可拖动圆盘或输入截至时刻，再确认保存。

`src/desktop/offlineIntentSync.ts` 的 `createOfflineIntentSync` 按服务器与账号管理完整同步流程，包括持久队列、预览、500 条分批重放、确认后刷新、并发追加以及身份失效。订阅会启动同步，最后一个订阅取消后，旧请求不能继续写缓存或发送后续请求；再次订阅会读取持久状态并开始新的代次。在线写入确认后，早于该写入的刷新结果会失效，并等待新的权威快照。

`useDesktopData` 只负责 React 订阅、联网状态和时钟传递，日程通知、定时器及手动刷新均使用同一个同步入口。测试复用现有 HTTP transport adapter 和内存 storage adapter，直接通过同步 module 的 interface 验证行为，无需替换 React hooks；实际 React 接线由桌面 Playwright 测试覆盖。


悬浮窗内的 Web 跳转在本地开发时会使用当前前端端口。例如客户端加载自 `localhost:5173/desktop.html`、API 地址为 `http://127.0.0.1:8000` 时，日志链接打开 `http://127.0.0.1:5173/journal`，无需更改 API 地址或重新登录。正式部署仍填写同时提供 Web 页面和 `/api/v1` 的站点地址。按钮、页签和状态确认共用 Web 动效，时间轮记录及修改会平滑更新填充。
