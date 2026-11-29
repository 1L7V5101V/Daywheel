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
