# Daywheel Phase 01 技术实现规划

> 对应设计基准：[DESIGN.md](../../DESIGN/DESIGN.md) · [TIMEWHEEL-DESIGN.md](../../DESIGN/TIMEWHEEL-DESIGN.md) · [TODO-DESIGN.md](../../DESIGN/TODO-DESIGN.md) · [BODY-JOURNAL-DESIGN.md](../../DESIGN/BODY-JOURNAL-DESIGN.md) · [GLOSSARY.md](../../GLOSSARY.md) · [ADR 0001–0005](../adr/0001-user-primary-timezone.md)

本文档定义 **Phase 01（核心 Web 端首个可用版本）** 的工程目录结构、SQLite 数据模型、核心业务规则、REST/WebSocket 接口清单以及分步实施计划，同时为 Phase 02（日历模块）和 Phase 03（Windows Tauri 客户端）预留清晰边界。

---

## 1. 技术选型与架构边界

| 层次 | 选型 | 说明 |
| --- | --- | --- |
| 后端框架 | Python 3.12+ / FastAPI / Pydantic v2 | 原生 OpenAPI 文档，满足开放接口文档要求 |
| 数据库与迁移 | SQLite（WAL 模式）+ SQLAlchemy 2.0 + Alembic | 个人自托管单库，写操作使用 `BEGIN IMMEDIATE` 避免并发重叠 |
| 身份与安全 | `argon2-cffi` / `pyotp` / SHA-256 哈希会话与 PAT | 遵循 [ADR-0003](../adr/0003-authentication.md) |
| 实时同步 | FastAPI WebSocket + 内存连接注册表 | 单实例个人服务直接按 `user_id` 广播轻量失效事件 |
| 提醒调度 | 服务端后台协程（每分钟周期检查）+ `pywebpush` | 统一按主时区计算，遵循 [ADR-0001](../adr/0001-user-primary-timezone.md) |
| 前端框架 | React 18/19 + TypeScript + Vite + Tailwind CSS | 同时适配桌面与手机浏览器 |
| 前端状态与请求 | TanStack Query（服务端状态）+ 轻量 Context/Zustand（UI 状态） | 服务器确认后才视为保存成功，失败提示「未保存」 |
| 核心可视化 | 原生 SVG 24 小时圆盘 + 共享 `HeatmapGrid` 组件 | 时间轮与身体日志复用同一底层热力图组件 |
| 字体与视觉 | 自托管 Ubuntu Mono（woff2）+ PingFang SC / Noto Sans SC 回退 | 背景 `#F7F7F4`，正文 `#292929`，细边框、低饱和度莫兰迪色系 |
| 部署 | Docker Compose（FastAPI 后端 + Nginx 静态与反代） | 公网 HTTPS 由反代或宿主机网关终止，SQLite 数据卷持久化 |

---

## 2. 仓库目录结构

```text
Daywheel/
├── DESIGN/                         # 既有产品设计文档与原型图
├── docs/
│   ├── adr/                        # 既有架构决策记录
│   └── plans/
│       └── phase-01-technical-plan.md
├── backend/
│   ├── pyproject.toml
│   ├── alembic.ini
│   ├── alembic/
│   │   └── versions/
│   ├── app/
│   │   ├── main.py                 # FastAPI 应用入口、生命周期、路由挂载
│   │   ├── config.py               # 环境变量配置（DB 路径、初始账号、VAPID 密钥等）
│   │   ├── db/
│   │   │   ├── session.py          # SQLite 连接配置（WAL/FK/busy_timeout）与事务封装
│   │   │   └── base.py             # SQLAlchemy DeclarativeBase
│   │   ├── models/                 # 按模块拆分 ORM 模型
│   │   │   ├── auth.py             # User, Session, PersonalAccessToken
│   │   │   ├── settings.py         # UserSettings, PushSubscription, ReminderDispatchLog
│   │   │   ├── timewheel.py        # ActivityCategory, ActivityType, ActivityRecord
│   │   │   ├── todo.py             # TodoItem
│   │   │   └── journal.py          # JournalItem, JournalEntry
│   │   ├── schemas/                # Pydantic 请求/响应模型
│   │   ├── services/               # 核心领域服务（所有写规则集中于此）
│   │   │   ├── auth_service.py
│   │   │   ├── timewheel_service.py
│   │   │   ├── timewheel_stats.py
│   │   │   ├── todo_service.py
│   │   │   ├── journal_service.py
│   │   │   ├── journal_stats.py
│   │   │   ├── import_export_service.py
│   │   │   └── reminder_service.py
│   │   ├── api/
│   │   │   ├── deps.py             # Cookie 会话鉴权、PAT 鉴权与权限范围检查
│   │   │   └── v1/
│   │   │       ├── router.py
│   │   │       ├── auth.py
│   │   │       ├── settings.py
│   │   │       ├── timewheel.py
│   │   │       ├── todos.py
│   │   │       ├── journal.py
│   │   │       └── data.py
│   │   ├── ws/
│   │   │   └── manager.py          # WebSocket 连接管理与事件广播
│   │   └── scheduler/
│   │       └── runner.py           # 后台提醒调度循环
│   └── tests/                      # pytest 单元测试与 API 集成测试
├── frontend/
│   ├── package.json
│   ├── vite.config.ts
│   ├── public/
│   │   ├── sw.js                   # Service Worker（Web Push 接收与点击跳转）
│   │   └── fonts/                  # 自托管 Ubuntu Mono / Noto Sans SC woff2
│   └── src/
│       ├── main.tsx
│       ├── App.tsx
│       ├── api/                    # HTTP 客户端、类型定义、WebSocket 客户端
│       ├── lib/                    # 日期/时区工具（周一为一周起点）、颜色与格式化
│       ├── components/
│       │   ├── layout/             # 桌面侧栏/顶栏 + 手机底部导航壳层
│       │   ├── shared/
│       │   │   ├── HeatmapGrid.tsx # 时间轮与身体日志共享年度热力图
│       │   │   ├── TimeWheelSvg.tsx# 24 小时 SVG 圆盘（为 Phase 02 外圈预留插槽）
│       │   │   ├── Toast.tsx       # 轻提示与 8 秒待办撤销提示条
│       │   │   └── Modal.tsx
│       └── features/
│           ├── auth/               # 初始化、登录、TOTP 验证
│           ├── timewheel/          # 日界面、拖拽边界/补录、记录编辑弹窗、月历与统计
│           ├── todo/               # 待办列、搜索/新增、行内编辑、8 秒撤销栈
│           ├── journal/            # 周历打卡、页内项目管理、月度/年度多选对比统计
│           └── settings/           # 分类与活动管理、提醒/时区/外观、设备会话、PAT、导入导出
├── docker/
│   ├── backend.Dockerfile
│   ├── frontend.Dockerfile
│   └── nginx.conf
└── docker-compose.yml
```

> **Phase 02 / 03 预留说明**：
> - `TimeWheelSvg` 通过可选的 `plannedSegments` props 预留外圈渲染能力，Phase 01 仅渲染内圈实际记录。
> - 业务表均保留 `user_id`、`version`（及所需软删除字段），供 Phase 03 Windows 客户端增量同步与离线意图重放（[ADR-0005](../adr/0005-offline-intent-replay.md)）直接对接。

---

## 3. SQLite Schema 设计

### 3.1 通用约定

- **SQLite 运行时配置**：每次建连执行 `PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL;`。
- **主键**：使用 UUIDv7 字符串（`TEXT`，36 字符），便于 JSON 全量导出/导入空实例时完整保留原始 ID。
- **时间存储**：
  - 精确时间点字段（`*_at`）统一存 **UTC Unix 秒整数（`INTEGER`）**，底层精确到秒，避免字符串比较歧义，API 层统一序列化为 ISO-8601 UTC 字符串（如 `2026-11-28T06:00:00Z`）。
  - 纯本地日期字段（如 `journal_entries.entry_date`）存 **`TEXT` (`YYYY-MM-DD`)**，不随设备时区漂移。
- **并发与事务**：所有涉及重叠检查、接续合并、同名校验的写操作，在 SQLite `BEGIN IMMEDIATE` 事务中串行化执行。

### 3.2 账号、会话、令牌与设置

```sql
CREATE TABLE users (
    id                  TEXT PRIMARY KEY,
    username            TEXT NOT NULL UNIQUE,
    password_hash       TEXT NOT NULL,            -- Argon2id
    totp_secret         TEXT,                     -- 可选，加密/受保护存储的 Base32 Secret
    totp_enabled        INTEGER NOT NULL DEFAULT 0,
    failed_login_count  INTEGER NOT NULL DEFAULT 0,
    locked_until        INTEGER,                  -- 连续失败后的锁定截止 UTC 秒
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL
);

CREATE TABLE user_settings (
    user_id                        TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    primary_timezone               TEXT NOT NULL DEFAULT 'UTC', -- IANA 时区，见 ADR-0001
    first_record_start_at          INTEGER,                     -- 首次记录起点，删除记录不回退
    theme                          TEXT NOT NULL DEFAULT 'system'
                                   CHECK (theme IN ('light', 'dark', 'system')),
    timewheel_reminder_enabled     INTEGER NOT NULL DEFAULT 0,
    timewheel_reminder_interval_min INTEGER NOT NULL DEFAULT 120
                                   CHECK (timewheel_reminder_interval_min > 0),
    dnd_enabled                    INTEGER NOT NULL DEFAULT 0,
    dnd_start_hhmm                 TEXT NOT NULL DEFAULT '23:00',
    dnd_end_hhmm                   TEXT NOT NULL DEFAULT '07:00',
    journal_reminder_enabled       INTEGER NOT NULL DEFAULT 0,
    journal_reminder_time_hhmm     TEXT NOT NULL DEFAULT '22:00',
    updated_at                     INTEGER NOT NULL,
    version                        INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE sessions (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash    TEXT NOT NULL UNIQUE,           -- SHA-256(session_token)
    device_name   TEXT NOT NULL DEFAULT '',
    user_agent    TEXT NOT NULL DEFAULT '',
    ip_address    TEXT NOT NULL DEFAULT '',
    remember_me   INTEGER NOT NULL DEFAULT 0,
    expires_at    INTEGER NOT NULL,
    last_seen_at  INTEGER NOT NULL,
    created_at    INTEGER NOT NULL,
    revoked_at    INTEGER
);
CREATE INDEX idx_sessions_user ON sessions(user_id, revoked_at, expires_at);

CREATE TABLE personal_access_tokens (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name          TEXT NOT NULL,
    token_prefix  TEXT NOT NULL,                  -- 如 dw_pat_ab12，便于界面识别
    token_hash    TEXT NOT NULL UNIQUE,           -- SHA-256(raw_token)
    scope         TEXT NOT NULL CHECK (scope IN ('read', 'write')),
    expires_at    INTEGER,                        -- NULL 表示永不过期
    last_used_at  INTEGER,
    revoked_at    INTEGER,
    created_at    INTEGER NOT NULL
);
CREATE INDEX idx_pat_user ON personal_access_tokens(user_id, revoked_at);

CREATE TABLE push_subscriptions (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint    TEXT NOT NULL UNIQUE,
    p256dh      TEXT NOT NULL,
    auth        TEXT NOT NULL,
    user_agent  TEXT NOT NULL DEFAULT '',
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
);
CREATE INDEX idx_push_user ON push_subscriptions(user_id);

CREATE TABLE reminder_dispatch_logs (
    id               TEXT PRIMARY KEY,
    user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reminder_type    TEXT NOT NULL CHECK (reminder_type IN ('timewheel_inactivity', 'journal_daily')),
    dedupe_key       TEXT NOT NULL,               -- 时间轮：last_record_end_at；日志：YYYY-MM-DD
    dispatched_at    INTEGER NOT NULL,
    UNIQUE(user_id, reminder_type, dedupe_key)
);
```

### 3.3 时间轮模块（Time Wheel）

```sql
CREATE TABLE activity_categories (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    color       TEXT NOT NULL,                    -- 十六进制莫兰迪色值，如 #9CB7A0
    sort_order  INTEGER NOT NULL DEFAULT 0,
    archived_at INTEGER,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    version     INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_categories_user ON activity_categories(user_id, archived_at, sort_order);

CREATE TABLE activity_types (
    id                     TEXT PRIMARY KEY,
    user_id                TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category_id            TEXT NOT NULL REFERENCES activity_categories(id),
    name                   TEXT NOT NULL,
    category_sort_order    INTEGER NOT NULL DEFAULT 0, -- 分类内部顺序
    display_order          INTEGER NOT NULL DEFAULT 0, -- 主界面快捷按钮顺序（独立保存）
    archived_at            INTEGER,
    archived_with_category INTEGER NOT NULL DEFAULT 0, -- 1 表示随大类一起归档，用于精确恢复
    created_at             INTEGER NOT NULL,
    updated_at             INTEGER NOT NULL,
    version                INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_types_user_display ON activity_types(user_id, archived_at, display_order);
CREATE INDEX idx_types_category ON activity_types(category_id, category_sort_order);

CREATE TABLE activity_records (
    id               TEXT PRIMARY KEY,
    user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    activity_type_id TEXT REFERENCES activity_types(id),
    is_unrecorded    INTEGER NOT NULL DEFAULT 0 CHECK (is_unrecorded IN (0, 1)),
    start_at         INTEGER NOT NULL,
    end_at           INTEGER NOT NULL,
    note             TEXT NOT NULL DEFAULT '',
    is_placeholder   INTEGER NOT NULL DEFAULT 0 CHECK (is_placeholder IN (0, 1)),
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL,
    deleted_at       INTEGER,                     -- 软删除，支持多端增量同步
    version          INTEGER NOT NULL DEFAULT 1,
    CHECK (end_at > start_at),
    CHECK ((is_unrecorded = 1 AND activity_type_id IS NULL)
        OR (is_unrecorded = 0 AND activity_type_id IS NOT NULL))
);
CREATE INDEX idx_records_active_range
    ON activity_records(user_id, start_at, end_at)
    WHERE deleted_at IS NULL;
CREATE INDEX idx_records_active_end
    ON activity_records(user_id, end_at DESC)
    WHERE deleted_at IS NULL;
```

### 3.4 待办模块（Todo List）

```sql
CREATE TABLE todo_items (
    id               TEXT PRIMARY KEY,
    user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title            TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
    normalized_title TEXT NOT NULL,               -- 服务端维护：lower(trim(title))
    created_at       INTEGER NOT NULL,
    completed_at     INTEGER,
    incomplete_since INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL,
    deleted_at       INTEGER,
    version          INTEGER NOT NULL DEFAULT 1
);

-- 数据库层兜底：同一用户下未完成且未删除的待办不可同名
CREATE UNIQUE INDEX uq_todo_active_incomplete_title
    ON todo_items(user_id, normalized_title)
    WHERE completed_at IS NULL AND deleted_at IS NULL;

CREATE INDEX idx_todo_incomplete_order
    ON todo_items(user_id, incomplete_since DESC)
    WHERE completed_at IS NULL AND deleted_at IS NULL;

CREATE INDEX idx_todo_completed_order
    ON todo_items(user_id, completed_at DESC)
    WHERE completed_at IS NOT NULL AND deleted_at IS NULL;
```

### 3.5 身体日志模块（Body Journal）

```sql
CREATE TABLE journal_items (
    id              TEXT PRIMARY KEY,
    user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name            TEXT NOT NULL,
    normalized_name TEXT NOT NULL,                -- lower(trim(name))
    icon            TEXT NOT NULL,                -- Emoji
    color           TEXT NOT NULL,                -- 莫兰迪色值
    display_order   INTEGER NOT NULL DEFAULT 0,
    archived_at     INTEGER,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    version         INTEGER NOT NULL DEFAULT 1
);

CREATE UNIQUE INDEX uq_journal_active_name
    ON journal_items(user_id, normalized_name)
    WHERE archived_at IS NULL;

CREATE INDEX idx_journal_items_order
    ON journal_items(user_id, archived_at, display_order);

CREATE TABLE journal_entries (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_id     TEXT NOT NULL REFERENCES journal_items(id),
    entry_date  TEXT NOT NULL,                    -- YYYY-MM-DD（纯本地日期）
    count       INTEGER NOT NULL CHECK (count BETWEEN 1 AND 99),
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    version     INTEGER NOT NULL DEFAULT 1,
    UNIQUE(user_id, item_id, entry_date)
);
CREATE INDEX idx_journal_entries_date
    ON journal_entries(user_id, entry_date);
CREATE INDEX idx_journal_entries_item_date
    ON journal_entries(user_id, item_id, entry_date);
```

---

## 4. 核心业务规则与边界实现要点

### 4.1 首次初始化与默认数据
- 首次创建唯一账号时，在同一事务内初始化：
  - `user_settings`（默认主时区由前端/环境变量传入，缺省 `UTC`）。
  - 时间轮默认 6 个大类与 18 个小类（严格按照 `TIMEWHEEL-DESIGN.md` 中的莫兰迪配色与名称）。
  - 身体日志默认 8 个预置日志项（咖啡因 100 毫克、饮水 500 毫升、饮酒 1 杯、腹痛、牛奶、带手机上床、睡前阅读、晚间进食）。

### 4.2 时间轮写入与合并引擎（遵循 ADR-0002）
所有写入均在 `BEGIN IMMEDIATE` 事务内执行：
1. **首次记录起点与 1 分钟占位**：
   - `first_record_start_at IS NULL` 时，单击具体活动 → 设 `first_record_start_at = now`，写入 `[now, now + 60]`，`is_placeholder = 1`。
   - 存在未过期的占位记录（`now < placeholder.end_at`）时，单击/长按任意活动或「未记录」均返回 `409 Conflict`（错误码 `PLACEHOLDER_ACTIVE`，附带 `available_at`），不写入数据。
   - 展示与统计时，对占位记录按 `effective_end = min(record.end_at, now)` 截断。
2. **快捷记录（Quick Record）**：
   - 起点 `start_at = max(latest_record.end_at, first_record_start_at)`，终点 `end_at = now`。
   - 若 `latest_record` 与本次同 `activity_type_id` 且 `latest_record.end_at == start_at`，直接扩展 `latest_record.end_at = now`（保留原 `start_at`），并清除 `is_placeholder = 0`。
3. **补录（Backfill）**：
   - 起点同快捷记录；校验 `start_at < end_at <= now`；支持具体小类或「未记录」；与紧邻前一条同类记录首尾相接时自动合并。
4. **单击「未记录」批量填补**：
   - 扫描 `[first_record_start_at, now]` 内所有未覆盖空缺区间，逐段写入 `is_unrecorded = 1`（若与紧邻已有的 `is_unrecorded = 1` 首尾相接则合并）；若无空缺则返回空变更列表。
5. **空缺新增（界面 / Open API / 导入共用）**：
   - 校验 `start_at < end_at <= now`，小类存在（或 `is_unrecorded = 1`），且与现有有效记录无任何重叠（`NOT EXISTS (start_at < new_end AND end_at > new_start)`）。
   - 若 `first_record_start_at IS NULL` 或 `start_at < first_record_start_at`，自动前移 `first_record_start_at = start_at`。
   - 若与前一条和/或后一条同类记录首尾相接，自动合并为单条记录（保留较早的 `start_at`、较晚的 `end_at`；若前后均同类，合并后软删除后一条并拼接非空备注或保留原备注）。
6. **边界拖拽与挤掉删除**：
   - `adjust-boundary` 原子接口接收 `left_record_id`（可选）、`right_record_id`（可选）、`new_boundary_at`、`confirm_delete_record_id`（可选）。
   - 校验不越过相邻记录另一侧边界、不晚于 `now`；若某一侧记录时长归零且未传 `confirm_delete_record_id`，返回 `409`（`SQUEEZE_DELETE_CONFIRM_REQUIRED`）；传入确认后，在同一事务内软删除被挤掉记录并更新另一侧边界。
7. **分类归档与恢复**：
   - 归档大类：将该大类及旗下 `archived_at IS NULL` 的小类置为 `archived_at = now`，并将这些小类的 `archived_with_category = 1`；原本已单独归档的小类保持 `archived_with_category = 0`。
   - 恢复大类：恢复大类，仅恢复 `archived_with_category = 1` 的小类并清零该标记。
   - 单独恢复小类：若所属大类已归档，一并恢复该大类，不连带恢复其他小类。

### 4.3 待办规则与边界
- 同名规范化：`normalized_title = title.strip().lower()`。
- 标记完成幂等：若已处于完成态，直接返回当前条目，不改动 `completed_at` 与 `version`。
- 取消完成 / 改名 / 撤销删除：均校验 `uq_todo_active_incomplete_title`；冲突返回 `409`（`TODO_DUPLICATE_TITLE`）；目标已删除返回 `410`（`TODO_DELETED`）。
- 删除与 8 秒撤销：前端维护独立的 8 秒倒计时栈（始终展示最近一条可撤销提示）；服务端 `POST /todos/{id}/restore` 恢复 `deleted_at = NULL` 并保留原 `completed_at` 和 `incomplete_since`。

### 4.4 身体日志规则与边界
- 未来日期拦截（ADR-0001）：服务端根据 `user_settings.primary_timezone` 计算“今天”的 `YYYY-MM-DD`，拒绝任何 `entry_date > server_today` 的 `+1` 或清空写入（`400 FUTURE_DATE_NOT_ALLOWED`）。
- 原子 `+1`：使用 SQLite `INSERT ... ON CONFLICT(user_id, item_id, entry_date) DO UPDATE SET count = MIN(count + 1, 99), updated_at = excluded.updated_at, version = version + 1`。
- 清空：`DELETE FROM journal_entries WHERE user_id = ? AND item_id = ? AND entry_date = ?`，幂等返回 `{ count: 0 }`。
- 归档与删除：有历史 `journal_entries` 的日志项仅允许归档；无任何历史记录时允许物理删除。

### 4.5 JSON / CSV 导入导出（遵循 ADR-0004）
- **JSON 全量导出**：包含 `format_version: 1`、`exported_at`、`settings`、`activity_categories`、`activity_types`、`activity_records`（不含已软删除）、`todo_items`（不含已软删除）、`journal_items`、`journal_entries`。**不导出** `users.password_hash`、`totp_secret`、`sessions`、`personal_access_tokens`。
- **空实例导入 vs 已有数据导入**：
  - 若目标账号当前无任何业务数据（空实例），完整还原原始 ID、归档状态、排序与设置。
  - 若已有数据，走两步流程：`preview` 校验整份文件返回 `{ importable_count, conflict_count, conflicts[], preview_token }`（缓存于临时表/内存，TTL 15 分钟），`confirm` 在单事务内仅写入无冲突行。
- **冲突判定**：实际记录与库内或文件内其他行重叠；日志记录 `(item, entry_date)` 已存在；未完成待办与已有未完成待办同名。

### 4.6 提醒调度（遵循 ADR-0001）
- 后台协程每 60 秒轮询一次（单用户数据量极小，毫秒级完成）：
  - **时间记录提醒**：取最新有效 `activity_records.end_at`（含显式「未记录」）；若 `now - last_end_at >= interval_min * 60`，按 `primary_timezone` 判断当前是否处于免打扰时段；不在免打扰且 `reminder_dispatch_logs` 未记录该 `last_end_at` 时，发送 Web Push + WebSocket 站内通知并写入去重日志。
  - **每日日志提醒**：按 `primary_timezone` 获取当前 `YYYY-MM-DD` 与 `HH:MM`；当到达或超过设定时间（同日内）且当日尚无任意 `journal_entries`、且当日未发过提醒时，发送通知并记录去重日志。

---

## 5. REST & WebSocket API 清单

统一前缀：`/api/v1`。认证方式支持二选一：
- **浏览器会话**：`HttpOnly; Secure; SameSite=Lax` Cookie（完整权限）。
- **个人访问令牌（PAT）**：`Authorization: Bearer dw_pat_...`（仅限开放数据接口；`read` 仅允许 `GET`，`write` 允许读写；不可操作登录会话与 PAT 管理本身）。

### 5.1 认证、会话与令牌

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/auth/status` | 返回是否已完成初始化、当前登录用户信息 |
| `POST` | `/auth/setup` | 首次部署创建唯一账号（已有用户后返回 `403`） |
| `POST` | `/auth/login` | 用户名+密码登录（支持 `remember_me`）；开启 TOTP 时返回 `totp_required` |
| `POST` | `/auth/login/totp` | 提交 6 位 TOTP 验证码完成登录 |
| `POST` | `/auth/logout` | 注销当前会话 |
| `POST` | `/auth/password` | 修改密码（校验旧密码） |
| `POST` | `/auth/totp/setup` | 生成 TOTP Secret 与 otpauth URI |
| `POST` | `/auth/totp/enable` | 验证验证码并启用 TOTP |
| `POST` | `/auth/totp/disable` | 验证密码/验证码并关闭 TOTP |
| `GET` | `/auth/sessions` | 列出当前账号所有已登录设备会话 |
| `DELETE` | `/auth/sessions/{id}` | 注销指定设备会话 |
| `GET` | `/tokens` | 列出所有 PAT（不含明文） |
| `POST` | `/tokens` | 创建 PAT（仅此响应返回一次明文 `token`） |
| `DELETE` | `/tokens/{id}` | 吊销 PAT |

### 5.2 用户设置与推送

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/settings` | 获取主时区、首次记录起点、外观、提醒配置 |
| `PATCH` | `/settings` | 更新主时区、外观或提醒配置 |
| `GET` | `/push/vapid-public-key` | 获取服务端 VAPID 公钥 |
| `POST` | `/push/subscriptions` | 注册/更新浏览器 Web Push 订阅 |
| `DELETE` | `/push/subscriptions` | 取消指定 `endpoint` 的订阅 |

### 5.3 时间轮（Time Wheel）

| 方法 | 路径 | 开放接口 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/timewheel/categories` | Read | 获取大类及下属小类（可选 `include_archived=true`） |
| `POST` | `/timewheel/categories` | Write | 新建大类 |
| `PATCH` | `/timewheel/categories/{id}` | Write | 修改大类名称、颜色、排序 |
| `POST` | `/timewheel/categories/{id}/archive` | Write | 归档大类（连带标记未归档小类） |
| `POST` | `/timewheel/categories/{id}/restore` | Write | 恢复大类（仅恢复随其归档的小类） |
| `POST` | `/timewheel/types` | Write | 在未归档大类下新建小类 |
| `PATCH` | `/timewheel/types/{id}` | Write | 修改小类名称、所属大类、分类内排序 |
| `POST` | `/timewheel/types/{id}/archive` | Write | 单独归档小类 |
| `POST` | `/timewheel/types/{id}/restore` | Write | 单独恢复小类（必要时连带恢复大类） |
| `PUT` | `/timewheel/types/display-order` | Write | 批量更新主界面快捷按钮 `display_order` |
| `GET` | `/timewheel/records` | Read | 按时间范围 `[from, to]` 查询有效实际记录（支持返回服务端 `now`） |
| `POST` | `/timewheel/records` | Write | 在空缺内新增实际记录（ADR-0002，自动合并相邻同类 & 前移起点） |
| `POST` | `/timewheel/records/quick` | Write | 单击活动按钮快捷记录（含首次 1 分钟占位逻辑） |
| `POST` | `/timewheel/records/backfill` | Write | 长按活动按钮或「未记录」补录至指定 `end_at` |
| `POST` | `/timewheel/records/mark-unrecorded` | Write | 单击「未记录」批量填补截至当前的全部空缺 |
| `PATCH` | `/timewheel/records/{id}` | Write | 弹窗编辑记录的活动/「未记录」、起止时间与备注 |
| `POST` | `/timewheel/records/adjust-boundary` | Write | 圆盘拖拽共有/单侧边界，支持完全挤掉时的删除确认 |
| `DELETE` | `/timewheel/records/{id}` | Write | 删除实际记录（软删除） |
| `GET` | `/timewheel/stats/month` | Read | 月历每日圆环分段数据 + 本月大类统计（含灰色「未记录」），参数 `month=YYYY-MM&tz=...` |
| `GET` | `/timewheel/stats/heatmap` | Read | 热力图数据 + 累计时长/日均时长/记录天数，参数 `from&to&tz&category_id|type_id` |

### 5.4 待办（Todo List）

| 方法 | 路径 | 开放接口 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/todos` | Read | 获取未完成全量 + 已完成分页（`completed_limit=50&completed_offset=0`，支持 `q` 搜索未完成） |
| `POST` | `/todos` | Write | 新增待办（校验同名未完成） |
| `PATCH` | `/todos/{id}` | Write | 修改标题（校验同名未完成） |
| `POST` | `/todos/{id}/complete` | Write | 标记完成（幂等） |
| `POST` | `/todos/{id}/uncomplete` | Write | 取消完成（更新 `incomplete_since`，校验同名未完成） |
| `DELETE` | `/todos/{id}` | Write | 软删除待办 |
| `POST` | `/todos/{id}/restore` | Write | 撤销删除（恢复原完成状态与排序，校验同名未完成） |

### 5.5 身体日志（Body Journal）

| 方法 | 路径 | 开放接口 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/journal/items` | Read | 获取日志项列表（可选 `include_archived=true`） |
| `POST` | `/journal/items` | Write | 新增日志项（校验未归档同名） |
| `PATCH` | `/journal/items/{id}` | Write | 修改名称、Emoji、颜色 |
| `PUT` | `/journal/items/display-order` | Write | 批量更新拖拽排序 |
| `POST` | `/journal/items/{id}/archive` | Write | 归档日志项 |
| `POST` | `/journal/items/{id}/restore` | Write | 恢复归档日志项（校验同名） |
| `DELETE` | `/journal/items/{id}` | Write | 物理删除无历史记录的日志项（有记录则返回 `409`） |
| `GET` | `/journal/entries` | Read | 按日期范围 `[from_date, to_date]` 查询日志记录及周历有记录日期标记 |
| `POST` | `/journal/entries/increment` | Write | 原子 `+1`（`item_id`, `entry_date`，上限 99，禁止未来日期） |
| `DELETE` | `/journal/entries` | Write | 幂等清空指定 `(item_id, entry_date)` 计数 |
| `GET` | `/journal/stats` | Read | 月度日历 + 年度热力图 + 累计天数/占比/最长连续/共同发生天数（支持多选 `item_ids`） |

### 5.6 数据导入导出

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/data/export/json` | 导出可往返全量 JSON（可选 `from` / `to` 局部导出） |
| `GET` | `/data/export/csv` | 按模块导出 CSV（`module=timewheel|todo|journal`，可选日期范围） |
| `POST` | `/data/import/preview` | 上传 JSON 或 CSV，校验并返回可导入/冲突统计与明细及 `preview_token` |
| `POST` | `/data/import/confirm` | 传入 `preview_token`，单事务导入全部无冲突行 |

### 5.7 WebSocket 实时同步协议

- **端点**：`GET /api/v1/ws`（校验浏览器会话 Cookie）。
- **心跳**：客户端每 30 秒发 `{ "type": "ping" }`，服务端回 `{ "type": "pong" }`。
- **服务端推送事件**：
  ```json
  {
    "type": "sync.changed",
    "module": "timewheel | todo | journal | settings",
    "reason": "record.quick | todo.completed | journal.incremented | ...",
    "timestamp": "2026-11-28T06:00:00Z"
  }
  ```
  ```json
  {
    "type": "notification.reminder",
    "reminder_type": "timewheel_inactivity | journal_daily",
    "title": "时间记录提醒",
    "body": "已经连续 2 小时未记录活动了",
    "target_path": "/timewheel",
    "timestamp": "2026-11-28T06:00:00Z"
  }
  ```
- **断线重连**：前端采用指数退避重连，重连成功后自动使当前活跃视图的 TanStack Query 缓存失效并重新拉取。

---

## 6. 分步实施计划（Milestones）

每个里程碑均可独立开发、测试与验收，推荐按序推进：

### M1 · 工程脚手架、数据库迁移与身份认证
- 初始化 `backend/`（FastAPI + SQLAlchemy + Alembic + pytest）与 `frontend/`（React + TS + Vite + Tailwind + 自托管字体与莫兰迪 Design Tokens）。
- 落地全部 Phase 01 SQLite 表结构与初始 Alembic 迁移脚本。
- 实现首次账号初始化、登录/注销、连续失败锁定、可选 TOTP、设备会话管理、PAT 创建与吊销。
- **验收**：pytest 覆盖登录/锁定/TOTP/PAT 权限隔离；前端完成初始化、登录与主壳层导航（桌面侧栏 + 手机底栏）。

### M2 · 时间轮核心后端引擎与日界面（24h 圆盘）
- 实现大类/小类 CRUD、精确归档/恢复、主界面按钮 `display_order` 独立排序。
- 实现全部实际记录写规则：首次占位、快捷记录、长按补录、单击「未记录」、空缺新增、编辑弹窗、共有边界拖拽与挤掉确认删除。
- 前端实现 `TimeWheelSvg` 24 小时原生 SVG 圆盘（00:00 起点、实时红虚线指针、悬停提示、点击扇形/空缺、边界拖拽预览与松手保存）与两列快捷按钮（单击/长按补录/拖拽排序手势互斥）。
- **验收**：时间轮核心规则单元测试覆盖率 ≥ 90%（重点覆盖跨午夜、占位期、自动合并、挤掉确认、并发防重叠）；桌面与手机浏览器可完整记录与编辑。

### M3 · 时间轮历史与统计（月界面 + 共享热力图）
- 后端实现按设备时区切分的月历缩略图数据、本月大类统计（含「未记录」）及热力图汇总（含严格的日均统计天数分母逻辑）。
- 前端实现月历小圆环网格、大类时长条形统计，以及抽象的共享 `HeatmapGrid` 组件（支持全年/月/自定义范围与大类/小类单选筛选、点击下钻日界面）。
- **验收**：跨时区、跨午夜、整天未记录等边界场景的统计数值与 `TIMEWHEEL-DESIGN.md` 示例完全一致。

### M4 · 待办模块（Todo List）
- 实现待办完整 CRUD、同名归一化与数据库唯一索引兜底、幂等完成、软删除与 8 秒撤销恢复、已完成分页。
- 前端实现单列待办、顶部搜索/新增合一栏（`＋`/`×` 状态切换与 `Enter` 快捷新增）、长按/右键菜单、行内编辑、8 秒独立倒计时撤销栈。
- **验收**：搜索结果中操作、同名冲突拦截、多端已删除 `410` 提示、8 秒连续删除撤销栈均通过测试。

### M5 · 身体日志模块（Body Journal）
- 实现日志项页内管理/拖拽排序/归档、原子 `+1`（上限 99）、幂等清空、按主时区拦截未来日期、以及单选/多选对比统计接口。
- 前端实现周历条（周一为起点 + 日期小圆点）、卡片 `+1` / 右侧圆圈清空、月度日历（单选自适应色阶 / 多选并排彩色圆点）与复用 `HeatmapGrid` 的多条对齐年度热力图及共同发生天数汇总。
- **验收**：单次习惯（`maxCount <= 1`）两色退化、高频多档色阶、多选上限与日期下钻均符合 `BODY-JOURNAL-DESIGN.md`。

### M6 · 实时同步、提醒调度与设置页收口
- 接入 WebSocket 广播与前端断线重连自动刷新，实现多设备打开页面时的即时联动。
- 实现后台提醒调度器（主时区时间记录提醒 + 免打扰顺延 + 每日日志智能跳过提醒）、Service Worker 与 Web Push 订阅管理。
- 完成设置页：活动/分类管理、主时区不一致检测与切换提示、外观（浅色/深色/跟随系统）、设备会话与 PAT 管理。
- **验收**：双浏览器窗口实时同步无刷新更新；主时区提醒与免打扰顺延通过时间 Mock 单元测试验证。

### M7 · 数据导入导出、开放 API 文档与容器化部署
- 实现 JSON 全量可往返导出、CSV 分模块导出，以及两步式预览确认导入（含空实例完整还原与冲突明细展示）。
- 整理开放 API 使用说明（依托 FastAPI `/docs` OpenAPI + PAT 鉴权示例）。
- 完善 `docker-compose.yml`、Dockerfile 与 Nginx 配置，完成桌面端与手机浏览器端到端验收。
- **验收**：JSON 导出 → 导入空实例后全量数据一致；Docker Compose 一键启动并通过端到端冒烟测试。
