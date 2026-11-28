# Daywheel M1 后端

Python 3.12+，依赖由 uv.lock 锁定。在 backend 目录运行：

```powershell
uv sync
uv run alembic upgrade head
uv run uvicorn app.main:app --host 127.0.0.1 --port 8000
uv run pytest -v
```

接口文档为 /docs，健康检查为 /api/v1/health。正式接口统一前缀 /api/v1；/auth/* 同时提供短路径别名。
应用启动会执行 Alembic 升级，再按环境变量初始化首个账号。已有账号时不会覆盖密码或重复播种。

| 环境变量 | 默认值 | 用途 |
| --- | --- | --- |
| DAYWHEEL_DB_PATH | daywheel.db | SQLite 文件路径 |
| DAYWHEEL_COOKIE_SECURE | true | 本地 HTTP 开发时设置 false |
| DAYWHEEL_ADMIN_USERNAME | 未设置 | 启动初始化用户名 |
| DAYWHEEL_ADMIN_PASSWORD | 未设置 | 启动初始化密码，需与用户名一起提供 |
| DAYWHEEL_PRIMARY_TIMEZONE | UTC | 启动初始化的 IANA 主时区 |
| DAYWHEEL_FAILED_LOGIN_THRESHOLD | 5 | 连续失败锁定阈值 |
| DAYWHEEL_LOCKOUT_DURATION_SECONDS | 900 | 临时锁定秒数 |

初始化请求包含 username、password 和可选 primary_timezone；密码至少 8 字符。
环境变量由进程读取，未自动加载 .env 文件。
所有时间点以 UTC 秒整数存储，响应使用以 Z 结尾的 ISO-8601 字符串。PAT expires_at 需为带时区、精确到秒的未来时间。
会话默认服务端有效期 24 小时；remember_me=true 时为 90 天，并设置持久 Cookie。
浏览器管理接口拒绝 Authorization 令牌，即使请求同时带有效 Cookie。设置接口支持会话和 PAT，read 只允许安全只读方法。
TOTP challenge 在进程内仅存哈希，5 分钟过期、成功后删除；服务重启后需重新进行密码验证。部署使用单进程实例。
TOTP secret 保存在私有 SQLite 文件中，数据库与备份应仅对服务账号开放；不可将数据库目录作为静态文件公开。

## 预置数据的规格冲突

TIMEWHEEL-DESIGN.md 的 6 个大类逐项合计为 18 个小类，技术规划与任务写为 19 个。
当前严格按设计文档中的名称、归属和色值初始化 18 项，尚待确认第 19 项的名称及归属。
身体日志初始化文档列出的 8 个名称；文档未指定逐项图标和颜色，因此采用对应 Emoji 和现有莫兰迪色板。

## 测试

测试在独立临时 SQLite 文件上运行真实 Alembic 迁移，结束后删除文件。
Windows 受限环境使用 .test-data/ 下的独立目录，避免系统临时目录权限问题。
若 uv 默认缓存目录不可写，可设置 UV_CACHE_DIR 到 backend/.uv-cache。
