# Daywheel

Daywheel 是个人自托管的时间记录与日常管理工具。Phase 01–03 提供适配桌面和手机浏览器的完整 Web 界面，以及基于 Tauri 2 + WebView2 的 Windows 透明桌面客户端。服务器 SQLite 保存权威数据，桌面端缓存快照与待同步操作。

## 已交付功能（Phase 01–03）

- **时间轮**：24 小时双层圆盘（内圈实际记录、外圈计划日程）、快捷记录、补录、边界编辑、分类管理、月度与年度统计、计划与实际对比。
- **日历**：周（默认）/ 日 / 月视图、点击与拖选创建、拖拽改期、本地重复日程与作用域编辑/删除、日程提醒与「稍后提醒」、Google Calendar OAuth 单向 `syncToken` 增量同步。
- **待办**：新增、完成、恢复、搜索与删除撤销。
- **身体日志**：按日打卡、次数记录、项目管理与统计。
- **设置**：外观、主时区、提醒、Google Calendar 连接管理、设备会话、密码、TOTP 两步验证与个人访问令牌。
- **数据交换**：JSON 全量导出、CSV 分模块导出、ICS 日历导出、冲突预览与确认导入。
- **平台能力**：开放 API、WebSocket 多设备实时同步、Web Push 通知、Docker Compose 部署。
- **Windows 桌面端**：透明窗口、展示 / 操作模式、点击穿透、悬停淡出、按住 `Alt` 临时操作、`Ctrl+Shift+D` 全局模式切换、系统托盘、置顶与开机自启动、DPAPI 加密会话存储、离线意图队列与服务器重放、Windows 原生通知。

Web 端需要联网使用，保存结果以服务器确认为准。桌面端支持部分离线操作，恢复连接后按服务器结果校正。JSON / CSV / ICS 是数据交换功能，应用内不提供自动备份系统。

## 本地开发

需要 Python 3.12+、uv、Node.js 22 和 pnpm 10.33.2。两个终端分别启动后端与前端。以下使用 PowerShell。

```powershell
cd backend
uv sync --frozen
$env:DAYWHEEL_COOKIE_SECURE = 'false'
uv run uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

后端启动时自动运行 Alembic 迁移。默认数据库为 `backend/daywheel.db`。首次进入页面可创建唯一账号，也可同时配置 `DAYWHEEL_ADMIN_USERNAME`、`DAYWHEEL_ADMIN_PASSWORD` 与 `DAYWHEEL_PRIMARY_TIMEZONE` 后启动。已有账号不会被环境变量覆盖。后端进程不会自动读取 `.env`，本地开发需自行设置环境变量。

```powershell
cd frontend
corepack enable
pnpm install --frozen-lockfile
pnpm dev
```

浏览器打开 Vite 输出的地址，通常是 `http://localhost:5173`。Vite 将 `/api` 与 WebSocket 转发到 `127.0.0.1:8000`。本地 OpenAPI 文档为 `http://127.0.0.1:8000/docs`；设置页的同源 `/docs` 链接用于 Docker / 反代部署。

## Windows 桌面客户端

需要 Windows、WebView2 Runtime、Node.js 22、pnpm 10.33.2 和 Rust 工具链。默认 MSVC 工具链需 Visual Studio C++ Build Tools 与 Windows SDK；也可使用 `stable-x86_64-pc-windows-gnu` + MinGW-w64。

在仓库根目录启动 PowerShell，先构建桌面前端，再运行 Rust 测试与构建：

```powershell
cd frontend
pnpm install --frozen-lockfile
pnpm build:desktop
cd ../desktop/src-tauri
cargo test
cargo build
```

GNU 工具链对应使用 `cargo +stable-x86_64-pc-windows-gnu test` / `build`，并将 MinGW-w64 的 `bin` 加入 `PATH`。首次登录需填写已部署的服务器地址；未初始化的服务器先在 Web 端创建账号。开发运行、配置目录、窗口操作及离线同步说明见 [桌面客户端指南](desktop/README.md)。

## 测试

```powershell
cd backend
uv run pytest -v
```

```powershell
cd frontend
pnpm typecheck
pnpm test
pnpm build
```

前端契约测试涵盖鉴权、时间轮、待办、身体日志、实时同步及数据导入导出。构建与浏览器端到端联调需要另行执行。

## Docker Compose 部署

在仓库根目录执行，需要 Docker Engine / Desktop 与 Compose v2：

```powershell
Copy-Item .env.example .env
# 编辑 .env 后启动
docker compose up -d --build
docker compose logs -f
```

访问 `http://localhost:8080`，端口可用 `DAYWHEEL_PORT` 调整。Nginx 提供静态页面，将 `/api/`、WebSocket 和 OpenAPI 文档转发至后端。后端仅在 Compose 网络开放，不映射宿主端口。

SQLite 文件固定为 `/data/daywheel.db`，保存在 `daywheel_data` 命名卷。普通 `docker compose down` 保留数据；`docker compose down -v` 会删除数据卷。请自行妥善保存卷与导出文件，数据库含个人数据和 TOTP 密钥。

`.env.example` 列出环境变量。默认本地 HTTP 使用 `DAYWHEEL_COOKIE_SECURE=false`；公网部署应通过宿主或上游网关终止 HTTPS，并设置为 `true`。Web Push 需配置匹配的 VAPID 密钥及有效联系地址，浏览器订阅需要安全上下文。请勿提交 `.env` 或真实私钥。

保持后端单进程、单实例运行，预览令牌和实时连接保存在进程内。容器启动会自动迁移数据库并按可选环境变量初始化账号。

更新代码后重新执行 `docker compose up -d --build`。可通过 `http://localhost:8080/api/v1/health` 检查后端健康状态，接口文档见 `http://localhost:8080/docs`。

## 文档索引

- [开放 API 与 curl 示例](docs/api.md)
- [产品设计](DESIGN/DESIGN.md)
- [Phase 01 技术规划与里程碑](docs/plans/phase-01-technical-plan.md)
- [Phase 02 技术规划与里程碑](docs/plans/phase-02-technical-plan.md)
- [Phase 03 技术规划与里程碑](docs/plans/phase-03-technical-plan.md)
- [架构决策](docs/adr/)
- [术语表](GLOSSARY.md)
- [后端开发说明](backend/README.md)
- [前端开发说明](frontend/README.md)
- [Windows 桌面客户端指南](desktop/README.md)
