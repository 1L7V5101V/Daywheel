# Windows 桌面客户端

Daywheel 桌面端使用 Tauri 2 + WebView2，提供透明的时间轮、待办与身体日志面板，连接现有 Daywheel 服务器。首次使用需联网登录；未初始化的服务器先在 Web 端创建账号。

## 架构

- `frontend/src/desktop/` 实现桌面入口、组件、传输适配、快照缓存与离线意图队列。`pnpm build:desktop` 从 `frontend/desktop.html` 构建到 `desktop/dist/desktop.html` 及其静态资源。
- `desktop/src-tauri/` 提供原生窗口、托盘、快捷键、自启动、通知，以及 Rust HTTP / WebSocket 代理。原生运行时由 Rust 持有会话 Cookie，前端通过 IPC 调用代理；WebView 无需读取会话令牌或放宽服务器 CORS。
- `desktop.html` 也可通过 Vite 在浏览器预览，此时使用浏览器 Cookie 与网络请求。点击穿透、DPAPI、托盘、全局快捷键和系统通知需在 Windows 原生客户端验证。

## 环境与开发

需要 Windows、WebView2 Runtime、Node.js 22、pnpm 10.33.2 和 Rust。默认 `stable-x86_64-pc-windows-msvc` 工具链需安装 Visual Studio C++ Build Tools 与 Windows SDK。GNU 方案需 `stable-x86_64-pc-windows-gnu` 工具链和 MinGW-w64，且编译器的 `bin` 在 `PATH` 中。

以下命令从仓库根目录执行，使用 PowerShell。启动后端的方法见 [主 README](../README.md)。开发前端：

```powershell
cd frontend
corepack enable
pnpm install --frozen-lockfile
pnpm dev --host 127.0.0.1 --port 5173 --strictPort
```

浏览器预览为 `http://localhost:5173/desktop.html`。原生开发另开终端，安装一次 Tauri 2 CLI 后启动：

```powershell
cargo install tauri-cli --version '^2' --locked
cd desktop/src-tauri
cargo tauri dev
```

`tauri.conf.json` 的 `devUrl` 指向该 Vite 地址，需保持前端开发服务器运行。GNU 开发可使用 `cargo tauri dev --target x86_64-pc-windows-gnu`。客户端登录框填写后端或已部署站点的完整基础地址，例如 `http://127.0.0.1:8000`。

## 测试与构建

先生成桌面静态资源，再运行原生构建。以下默认使用 MSVC 工具链：

```powershell
cd frontend
pnpm typecheck
pnpm test
pnpm build:desktop
cd ../desktop/src-tauri
cargo fmt --check
cargo test
cargo build
```

若 Rust 默认工具链不是 MSVC，可显式执行 `cargo +stable-x86_64-pc-windows-msvc test` / `build`。GNU 测试与构建在 `desktop/src-tauri` 下执行：

```powershell
rustup toolchain install stable-x86_64-pc-windows-gnu
# 按本机安装位置设置；这里使用 Scoop 的 MinGW-w64。
$env:PATH = "D:\Scoop\apps\mingw\current\bin;" + $env:PATH
cargo +stable-x86_64-pc-windows-gnu test
cargo +stable-x86_64-pc-windows-gnu build
```

`cargo build` 生成开发二进制，不生成安装包；MSVC 环境可另用 `cargo tauri build` 生成配置中的 NSIS / MSI 安装包。浏览器回归在 `frontend` 下运行 `pnpm exec playwright install chromium`，再执行 `pnpm test:desktop`。原生窗口行为仍需在 Windows 桌面验收。

## 配置与会话

配置保存于 Tauri 的 `app_config_dir()`，应用标识为 `com.daywheel.desktop`，Windows 通常对应 `%APPDATA%\com.daywheel.desktop\`。

| 文件 | 内容 |
| --- | --- |
| `desktop_config.json` | 服务器地址、窗口模式、透明度、置顶、自启动、快捷键与窗口位置 / 大小 |
| `session.bin` | 服务器地址与 `daywheel_session` Cookie 值组成的会话，使用 Windows DPAPI 加密保存 |

DPAPI 将会话绑定到当前 Windows 用户；加密失败时不会回退为明文文件。切换服务器、退出登录或会话失效会清除对应会话。透明度可在 0.35–1.0 之间调整；初始窗口为 340×540，恢复位置时会检查显示器工作区，保留可触达的顶部拖动区与设置入口。

快照和待同步操作保存在 WebView 本地存储，按服务器地址与用户 ID 隔离；它们不属于 `session.bin` 的 DPAPI 加密内容。

`src-tauri/src/session.rs` 的 `WindowsSession` module 统一管理凭据代次、会话失效、连接状态和持久化次序。HTTP Cookie 更新、HTTP / WebSocket 认证失败、退出登录与切换服务器均通过这个 interface 执行。实时消息也通过当前会话检查，失效连接的消息不能继续投递。

保存新 Cookie 失败时保留原来的有效会话；清会话或切换服务器时，先使内存凭据失效，即使删除文件失败也会触发重连及相应通知。新服务器地址只有在会话文件清理及配置保存都成功后才生效。DPAPI storage adapter 与 Tauri event adapter 负责实际读写和通知，测试使用内存及失败 adapter 验证整段转换，并保留真实 DPAPI 往返验证。

## 窗口操作与提醒

- **操作模式 `interactive`**：响应点击、滚动与输入，可拖动顶部日期移动窗口，通过右上角 `...` 打开设置。
- **展示模式 `display`**：点击穿透到下方窗口，锁定拖动；鼠标进入窗口时淡出，移开后恢复。按住 `Alt` 临时恢复交互并取消淡出，松开后恢复展示模式。
- **`Ctrl+Shift+D`**：全局切换两种模式。注册失败会显示错误，仍可通过托盘切换。
- **托盘**：左键显示并恢复窗口；右键菜单可切换模式、置顶、显示 / 隐藏窗口、打开 Web 端、设置开机自启动或退出。自启动与置顶也可在桌面设置中调整。
- **提醒**：Rust WebSocket 收到服务器提醒后发送 Windows 原生通知，同时在面板内显示提醒条。原生通知受 Windows 通知设置影响。

## 离线与恢复连接

离线时可进行快捷时间记录、补录、标记未记录、完成 / 恢复待办、日志加一 / 清空。界面使用已缓存快照叠加本机预览，并显示待同步数量。新增待办、编辑历史区间等操作需要联网。

每条意图持久保存 `intent_id`、递增的 `client_seq`、触发时间、类型、正文及可选预览区间。恢复网络、实时连接恢复、手动同步或在线定时检查会触发重放。客户端按发生时间与序号排序，每批最多 500 条，调用 [`POST /api/v1/sync/replay`](../docs/api.md#离线意图重放)，再读取服务器权威快照。

网络失败会保留队列，使用原 ID 重试以避免重复执行。服务器返回的 `applied`、`adjusted`、`skipped`、`conflict` 都是终结结果，客户端移除对应意图；服务器校正时间或冲突时显示同步提示。未返回处理结果的操作继续保留。即使后续刷新失败，已确认的出队结果仍然有效。

重放和刷新期间新加入的操作会在本次同步结束前继续处理；如果服务器未处理任何已发送操作，本次同步停止以免无限重试。卸载面板、切换服务器或账号会使旧同步失效，旧响应不会继续发下一批、删除原队列或覆盖快照。

完整设计与里程碑见 [Phase 03 技术规划](../docs/plans/phase-03-technical-plan.md)。
