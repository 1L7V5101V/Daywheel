# Daywheel Phase 02 技术实现规划

> 对应设计基准：[DESIGN.md](../../DESIGN/DESIGN.md) · [CALENDAR-DESIGN.md](../../DESIGN/CALENDAR-DESIGN.md) · [TIMEWHEEL-DESIGN.md](../../DESIGN/TIMEWHEEL-DESIGN.md) · [GLOSSARY.md](../../GLOSSARY.md) · [ADR 0001–0005](../adr/0001-user-primary-timezone.md) · [Phase 01 技术规划](phase-01-technical-plan.md)

本文档定义 **Phase 02（日历模块 · Calendar Module）** 的架构决策、SQLite Schema（Alembic 迁移 `0002`）、核心业务规则、REST / WebSocket API 契约以及分步里程碑（`P2-M1` 至 `P2-M5`）。

---

## 1. 架构边界与关键技术决策

| 层次 | 选型 / 决策 | 说明 |
| --- | --- | --- |
| 数据独立性 | `CalendarEvent` 与 `ActivityRecord`、`TodoItem` 零外键关联 | 遵循总体设计：日程是计划时间线，时间经过或未执行均不自动成为实际记录；计划与实际对比（`P2-M3`）通过时间区间动态计算 |
| Schema 策略 | 单次 Alembic 迁移 `0002_phase02_calendar.py` | 一次性落地全部 5 张 Phase 02 表结构（`calendars`、`calendar_events`、`calendar_reminders`、`google_accounts`、`google_sync_states`），后续里程碑免改表结构 |
| 重复日程模型 | Master-Exception 模型 + 服务端按区间展开 | 主记录存重复规则与起始信息；「仅此次」修改或取消生成指向 `recurring_master_id` 的例外行；「此次及以后」拆分为旧系列截断 + 新系列主记录 |
| Web 日历视图（`P2-M2`） | 原生 React + TypeScript + CSS 周/日/月视图 | 保持 Morandi 极简视觉、React 19 兼容、全天日程跨时区不变性、拖拽重复日程先弹范围选择再保存/回滚的交互控制与 Node 契约可测性 |
| 圆盘外圈（`P2-M3`） | 复用 `TimeWheelSvg` 预留 `plannedSegments` 体系 | 全天日程占据日程外圈完整圆环，重叠日程与多全天日程自动分配子轨道 |
| 日程提醒（`P2-M4`） | 复用后台 60s 调度协程 + WebSocket + Web Push | 新增独立 `calendar_reminders` 实例表，支持「稍后提醒」（Snooze）与 Google 日程改期重排 |
| Google 同步（`P2-M5`） | OAuth 2.0 + Calendar API v3 单向 `syncToken` 增量同步 | 首期为 Google Calendar → Daywheel 单向同步，本地仅读展示，遵循设备时区同步起点及断开保留规则 |

---

## 2. SQLite Schema 设计（Alembic `0002`）

迁移文件 `backend/alembic/versions/0002_phase02_calendar.py`（`revision = "0002"`, `down_revision = "0001"`）在升级时建立以下 5 张表，并为所有已存在用户自动补齐默认本地日历源（`个人日程`，颜色 `#A3B8D1`）。

### 2.1 日历源（`calendars`）

```sql
CREATE TABLE calendars (
    id                 TEXT PRIMARY KEY,
    user_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source_type        TEXT NOT NULL CHECK (source_type IN ('local', 'google')),
    name               TEXT NOT NULL,
    color              TEXT NOT NULL,
    is_primary_local   INTEGER NOT NULL DEFAULT 0 CHECK (is_primary_local IN (0, 1)),
    is_selected        INTEGER NOT NULL DEFAULT 1 CHECK (is_selected IN (0, 1)),
    read_only          INTEGER NOT NULL DEFAULT 0 CHECK (read_only IN (0, 1)),
    external_id        TEXT,
    external_summary   TEXT,
    is_google_primary  INTEGER NOT NULL DEFAULT 0 CHECK (is_google_primary IN (0, 1)),
    created_at         INTEGER NOT NULL,
    updated_at         INTEGER NOT NULL,
    version            INTEGER NOT NULL DEFAULT 1,
    CHECK ((source_type = 'local' AND external_id IS NULL AND read_only = 0)
        OR (source_type = 'google' AND external_id IS NOT NULL))
);

CREATE UNIQUE INDEX uq_calendars_user_primary_local
    ON calendars(user_id)
    WHERE is_primary_local = 1;

CREATE UNIQUE INDEX uq_calendars_user_google_ext
    ON calendars(user_id, external_id)
    WHERE source_type = 'google';

CREATE INDEX idx_calendars_user
    ON calendars(user_id, source_type, is_selected);
```

### 2.2 日程（`calendar_events`）

```sql
CREATE TABLE calendar_events (
    id                       TEXT PRIMARY KEY,
    user_id                  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    calendar_id              TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
    title                    TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
    description              TEXT NOT NULL DEFAULT '',
    location                 TEXT NOT NULL DEFAULT '',
    color                    TEXT,
    is_all_day               INTEGER NOT NULL DEFAULT 0 CHECK (is_all_day IN (0, 1)),
    start_at                 INTEGER,
    end_at                   INTEGER,
    event_timezone           TEXT NOT NULL DEFAULT 'UTC',
    start_date               TEXT,
    end_date                 TEXT,
    recurrence_freq          TEXT CHECK (recurrence_freq IN ('daily', 'weekly', 'monthly', 'yearly')),
    recurrence_interval      INTEGER CHECK (recurrence_interval IS NULL OR recurrence_interval >= 1),
    recurrence_end_type      TEXT CHECK (recurrence_end_type IN ('never', 'until', 'count')),
    recurrence_until_date    TEXT,
    recurrence_count         INTEGER CHECK (recurrence_count IS NULL OR recurrence_count >= 1),
    recurring_master_id      TEXT REFERENCES calendar_events(id) ON DELETE CASCADE,
    original_occurrence_date TEXT,
    is_cancelled_exception   INTEGER NOT NULL DEFAULT 0 CHECK (is_cancelled_exception IN (0, 1)),
    reminders_json           TEXT NOT NULL DEFAULT '[]',
    external_event_id        TEXT,
    external_etag            TEXT,
    external_updated_at      INTEGER,
    external_html_link       TEXT,
    display_from_at          INTEGER,
    display_from_date        TEXT,
    created_at               INTEGER NOT NULL,
    updated_at               INTEGER NOT NULL,
    deleted_at               INTEGER,
    version                  INTEGER NOT NULL DEFAULT 1,
    CHECK ((is_all_day = 0 AND start_at IS NOT NULL AND end_at IS NOT NULL AND end_at > start_at
            AND start_date IS NULL AND end_date IS NULL)
        OR (is_all_day = 1 AND start_date IS NOT NULL AND end_date IS NOT NULL AND end_date >= start_date
            AND start_at IS NULL AND end_at IS NULL)),
    CHECK ((recurrence_freq IS NULL AND recurrence_interval IS NULL AND recurrence_end_type IS NULL
            AND recurrence_until_date IS NULL AND recurrence_count IS NULL)
        OR (recurrence_freq IS NOT NULL AND recurrence_interval IS NOT NULL AND recurrence_end_type IS NOT NULL
            AND ((recurrence_end_type = 'never' AND recurrence_until_date IS NULL AND recurrence_count IS NULL)
              OR (recurrence_end_type = 'until' AND recurrence_until_date IS NOT NULL AND recurrence_count IS NULL)
              OR (recurrence_end_type = 'count' AND recurrence_count IS NOT NULL AND recurrence_until_date IS NULL)))),
    CHECK ((recurring_master_id IS NULL AND original_occurrence_date IS NULL AND is_cancelled_exception = 0)
        OR (recurring_master_id IS NOT NULL AND original_occurrence_date IS NOT NULL AND recurrence_freq IS NULL))
);

CREATE INDEX idx_calendar_events_user_timed
    ON calendar_events(user_id, start_at, end_at)
    WHERE deleted_at IS NULL AND is_all_day = 0;

CREATE INDEX idx_calendar_events_user_allday
    ON calendar_events(user_id, start_date, end_date)
    WHERE deleted_at IS NULL AND is_all_day = 1;

CREATE INDEX idx_calendar_events_master
    ON calendar_events(recurring_master_id, original_occurrence_date)
    WHERE deleted_at IS NULL;

CREATE UNIQUE INDEX uq_calendar_events_master_occ
    ON calendar_events(recurring_master_id, original_occurrence_date)
    WHERE deleted_at IS NULL AND recurring_master_id IS NOT NULL;

CREATE UNIQUE INDEX uq_calendar_events_external
    ON calendar_events(calendar_id, external_event_id)
    WHERE deleted_at IS NULL AND external_event_id IS NOT NULL;
```

### 2.3 日程提醒（`calendar_reminders`）

```sql
CREATE TABLE calendar_reminders (
    id                  TEXT PRIMARY KEY,
    user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    event_id            TEXT NOT NULL REFERENCES calendar_events(id) ON DELETE CASCADE,
    occurrence_date     TEXT NOT NULL,
    occurrence_start_at INTEGER NOT NULL,
    occurrence_end_at   INTEGER NOT NULL,
    trigger_at          INTEGER NOT NULL,
    snoozed_from_id     TEXT REFERENCES calendar_reminders(id) ON DELETE SET NULL,
    status              TEXT NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'sent', 'snoozed', 'skipped', 'cancelled')),
    sent_at             INTEGER,
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL
);

CREATE INDEX idx_calendar_reminders_due
    ON calendar_reminders(status, trigger_at);

CREATE INDEX idx_calendar_reminders_event
    ON calendar_reminders(event_id, occurrence_date);
```

### 2.4 Google 账号与同步状态（`google_accounts`, `google_sync_states`）

```sql
CREATE TABLE google_accounts (
    id               TEXT PRIMARY KEY,
    user_id          TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    account_email    TEXT NOT NULL,
    access_token     TEXT NOT NULL,
    refresh_token    TEXT NOT NULL DEFAULT '',
    token_expires_at INTEGER,
    connected_at     INTEGER NOT NULL,
    disconnected_at  INTEGER,
    sync_timezone    TEXT NOT NULL,
    sync_start_at    INTEGER,
    sync_start_date  TEXT,
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL
);

CREATE TABLE google_sync_states (
    calendar_id     TEXT PRIMARY KEY REFERENCES calendars(id) ON DELETE CASCADE,
    user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sync_token      TEXT,
    sync_timezone   TEXT NOT NULL,
    sync_start_at   INTEGER,
    sync_start_date TEXT,
    sync_status     TEXT NOT NULL DEFAULT 'idle' CHECK (sync_status IN ('idle', 'syncing', 'error')),
    last_synced_at  INTEGER,
    last_success_at INTEGER,
    last_error      TEXT,
    updated_at      INTEGER NOT NULL
);

CREATE INDEX idx_google_sync_user
    ON google_sync_states(user_id);
```

---

## 3. 核心业务规则

### 3.1 日期与时区规则
- **全天日程（All-day Event）**：以纯本地日期 `start_date` / `end_date`（含闭区间 `YYYY-MM-DD`）存储，切换设备时区后仍固定归属在原定日期；单日全天日程 `start_date == end_date`。
- **带具体时间日程（Timed Event）**：以 UTC Unix 秒 `start_at` / `end_at` 存储，前端及按设备时区查询时换算为设备当前时区显示，实际起止时刻不变。
- **创建时区锚定**：带具体时间的重复日程在创建时保存 `event_timezone`（IANA 时区）。所有后续场次均在该时区的墙钟时间上计算并处理夏令时跳变，再转换为 UTC 与设备当前时区展示。

### 3.2 本地重复日程展开规则
- **频率与间隔**：支持 `daily`、`weekly`、`monthly`、`yearly`，间隔 `recurrence_interval >= 1`。
- **缺日跳过（不计入次数）**：
  - `monthly`：以锚点日期的日（day-of-month）为准，若某月没有该日（如 1 月 31 日在 2 月或小月），跳过该月且**不消耗** `recurrence_count`。
  - `yearly`：以锚点日期的月日为准，非闰年跳过 2 月 29 日且**不消耗** `recurrence_count`。
- **结束条件**：
  - `never`：无限延续。
  - `until`：包含到 `recurrence_until_date` 为止（在 `event_timezone` 或全天原定日期下比较 `occurrence_date <= recurrence_until_date`）。
  - `count`：最多生成 `recurrence_count` 个**原始排程场次**；被「仅此次」取消的场次仍计入原定次数（例：共 10 场，取消第 3 场后仍在原定第 10 场结束，实际举行 9 场）。

### 3.3 重复日程作用域编辑与删除
对重复系列执行编辑或删除时必须显式提供 `scope`（`single` | `this_and_following`）和 `occurrence_date`（缺失返回 `400 RECURRENCE_SCOPE_REQUIRED`）。
1. **编辑 `single`（仅此次）**：
   - 仅修改选中场次；在 `calendar_events` 创建或更新 `recurring_master_id = master.id, original_occurrence_date = occurrence_date, is_cancelled_exception = 0` 的例外记录。
   - 若请求目标本身已是单独修改过的例外记录，选择 `single` 直接更新该例外记录。
2. **编辑 `this_and_following`（此次及以后）**：
   - 若选中场次为系列首场（`occurrence_date == master_start_date`）：直接原地更新主记录；对未来已有 `single` 修改与取消例外，若仍落在新规则排程日内则保留，否则分别独立为单次日程或移除取消标记。
   - 若选中场次为后续场次（第 `k` 场，`k >= 2`）：
     1. 截断旧主记录，使其仅保留 `< occurrence_date` 的场次（若旧系列为 `count`，旧主记录调整为 `until = prev_valid_date` 或 `count = k - 1`；若为 `never`/`until`，旧主记录 `until = occurrence_date - 1 天`）。
     2. 创建新主记录从选中场次的新起止时间/日期与新规则起算；若旧系列为 `count` 且本次未显式修改结束条件，新主记录默认采用剩余次数 `old_count - k + 1`（包含当前场次）。
     3. 处理 `original_occurrence_date >= occurrence_date` 的原有例外：
        - 非取消例外（之前「仅此次」改期的场次）：若新规则仍包含其 `original_occurrence_date`，将其 `recurring_master_id` 改挂至新主记录；若新规则不再包含该原定日期（如周一改周二），将其解除关联转为独立普通日程（`recurring_master_id = NULL, original_occurrence_date = NULL`），保留其自定义安排。
        - 取消例外（之前「仅此次」取消的场次）：取消只对应原定场次；若新规则仍包含该原定日期则改挂至新主记录，否则软删除（如例会由周一改周二后，原取消的周一不再跳过周二）。
3. **删除 `single`（仅此次）**：
   - 写入或更新 `is_cancelled_exception = 1` 的取消例外记录；不减少主记录 `recurrence_count`。
4. **删除 `this_and_following`（此次及以后）**：
   - 若选中首场，软删除主记录及全部未删除例外；否则截断旧主记录至选中场次之前，并软删除 `original_occurrence_date >= occurrence_date` 的全部例外。

### 3.4 日程提醒与「稍后提醒」（`P2-M4`）
- **默认提醒**：创建日程时若未传 `reminders` 字段，带具体时间日程默认 `[{"minutes_before": 30}]`，全天日程默认 `[{"days_before": 1, "time_hhmm": "18:00", "timezone": event_timezone}]`。显式传 `[]` 表示关闭提醒。
- **全天提醒绝对时刻**：基于创建/设置提醒时的时区计算（如香港全天日程前一天 `18:00 HKT` = `10:00 UTC`），跨时区后各端仍在同一 UTC 时刻提醒。
- **稍后提醒（Snooze）**：`POST /api/v1/calendar/reminders/{id}/snooze` 创建延后提醒实例。到点触发时：
  - 若 `now >= occurrence_end_at`（日程已结束），将状态置为 `skipped`，不发送通知；
  - 若 `occurrence_start_at <= now < occurrence_end_at`（正在进行），发送提醒并在正文附带「已开始 N 分钟」。

### 3.5 Google Calendar 单向同步（`P2-M5`）
- **同步权限**：仅支持 Google Calendar → Daywheel 单向同步；`calendars.read_only = 1` 的 Google 日程在本地创建/编辑/删除接口均返回 `403 CALENDAR_READ_ONLY`。
- **日历源与首次勾选**：首次连接仅自动勾选 Google 主日历，其余有权查看的日历以 `is_selected = 0` 列出供用户在设置页勾选。
- **同步起点（按操作时设备时区）**：首次连接、重连或勾选日历时，记录操作时的设备时区与当天 00:00 边界（`sync_start_at` / `sync_start_date`）。跨午夜日程只要结束时间覆盖边界（`end_at > sync_start_at` 或 `end_date >= sync_start_date`）即同步入库，并设置 `display_from_at = sync_start_at`（全天为 `display_from_date = sync_start_date`）使日历与圆盘仅从操作当天起显示，详情中仍保留完整起止时间。
- **断开 / 取消勾选**：操作时刻 `cutoff_at` 之前已开始（含已结束和正在进行，全天日程以当天 `00:00` 起视为已开始）的导入日程完整保留；尚未开始的导入日程软删除移除，并取消关联待发提醒。
- **同日重连与增量同步**：使用 `syncToken` 增量拉取（`410 Gone` 时回退全量重建）；同日重连若外部事件对应断开保留记录，原地更新标题/时间/备注并重算提醒，保持列表不重复；确认已在 Google 删除则移除同步范围内显示。
- **同步失败兜底**：暂态失败时保留上次成功日程与已排程提醒，在 `google_sync_states` 记录 `sync_status = 'error'`、保留 `last_success_at` 与错误信息供设置页展示。

---

## 4. REST & WebSocket API 契约

统一前缀 `/api/v1/calendar`，全部端点支持浏览器 Cookie 与 PAT（`read` 仅 GET，`write` 支持读写），所有写操作提交后广播 `{"type": "sync.changed", "module": "calendar", "reason": ..., "timestamp": ...}`。

### 4.1 `P2-M1` 落地接口（日历源与本地日程）

| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/calendar/calendars` | Read | 列出用户所有日历源（本地主日历 + 已接入 Google 日历） |
| `PATCH` | `/calendar/calendars/{id}` | Write | 修改本地名称/颜色或切换 `is_selected` 显隐 |
| `GET` | `/calendar/events` | Read | 按 `from`、`to`（UTC ISO-8601）、`tz`（IANA 时区）查询展开后的日程实例；支持 `calendar_id`、`include_unselected` |
| `GET` | `/calendar/events/{id}` | Read | 获取单条日程（或主记录）完整详情 |
| `POST` | `/calendar/events` | Write | 创建本地日程（拒绝只读日历 `403`） |
| `PATCH` | `/calendar/events/{id}` | Write | 编辑本地日程（重复日程需传 `scope` 与 `occurrence_date`） |
| `DELETE` | `/calendar/events/{id}` | Write | 删除本地日程（支持查询参数 `scope` 与 `occurrence_date`） |

### 4.2 `P2-M3`–`P2-M5` 后续接口

| 里程碑 | 方法 | 路径 | 说明 |
| --- | --- | --- | --- |
| `P2-M3` | `GET` | `/calendar/comparison` | 指定日期/范围的计划日程 vs 实际活动分布与对比统计 |
| `P2-M4` | `POST` | `/calendar/reminders/{id}/snooze` | 延后指定日程提醒（`minutes` 或 `snooze_until`） |
| `P2-M5` | `GET` | `/calendar/google/status` | 查询 Google 连接状态、同步日历列表、最近成功时间与失败状态 |
| `P2-M5` | `POST` | `/calendar/google/auth-url` | 生成 Google OAuth 授权跳转 URL |
| `P2-M5` | `GET` | `/calendar/google/callback` | 处理 OAuth 回调、拉取日历列表、默认选中主日历并首次同步 |
| `P2-M5` | `POST` | `/calendar/google/sync` | 手动触发增量同步 |
| `P2-M5` | `POST` | `/calendar/google/disconnect` | 断开 Google 账号（保留已开始日程，移除未开始日程与待发提醒） |
| `P2-M5` | `GET` | `/data/export/ics` | 导出日程为标准 `.ics` 日历文件 |

---

## 5. 分步实施里程碑（Phase 02）

- **P2-M1 · 数据模型、迁移 `0002`、本地重复引擎与基础接口 / 前端壳层**
  - 完成 5 张表 Alembic `0002` 迁移与 ORM 模型、默认本地日历播种、重复日程展开与作用域拆分引擎、`/api/v1/calendar/*` REST + OpenAPI + WebSocket `calendar` 广播、前端 `calendarApi` 与 `/calendar` 导航壳层及契约测试。
- **P2-M2 · Web 日历完整视图与交互（周 / 日 / 月）**
  - 周视图（默认，周一至周日，00:00–24:00 + 顶部全天区 + 红线当前时间）、日视图、月视图（点击日期空白处切至对应周视图）、点击/拖选空白格新建、拖拽调整普通/重复日程并接入范围确认弹窗。
- **P2-M3 · 时间轮外圈渲染、即将开始卡片与计划/实际对比**
  - 扩展 `TimeWheelSvg` 渲染日程外圈（普通时段分段、全天整环、重叠自动分层子轨道、悬停与点击编辑/只读详情、点击外圈空白创建日程），主界面「即将开始 / 今日日程」卡片与计划对比视图。
- **P2-M4 · 日程提醒调度、稍后提醒（Snooze）与多渠道送达**
  - 维护 `calendar_reminders` 实例表与 60s 后台调度集成、站内通知与 Web Push 稍后提醒、进行中提醒附带已开始时长、已结束跳过策略。
- **P2-M5 · Google Calendar OAuth 单向同步、设置管理与 ICS 导出**
  - 完成 Google OAuth、`syncToken` 增量同步、同步起点与断开保留逻辑、设置页 Google 日历管理面板、`.ics` 导出及开放 API 文档更新。
