# Daywheel Phase 03 技术实现规划

> 对应设计基准：[DESIGN.md](../../DESIGN/DESIGN.md) · [TIMEWHEEL-DESIGN.md](../../DESIGN/TIMEWHEEL-DESIGN.md) · [TODO-DESIGN.md](../../DESIGN/TODO-DESIGN.md) · [BODY-JOURNAL-DESIGN.md](../../DESIGN/BODY-JOURNAL-DESIGN.md) · [CALENDAR-DESIGN.md](../../DESIGN/CALENDAR-DESIGN.md) · [Windows 半透明桌面窗口效果示意.jpg](../../DESIGN/Windows%20半透明桌面窗口效果示意.jpg) · [ADR 0001–0005](../adr/0005-offline-intent-replay.md) · [Phase 01 技术规划](phase-01-technical-plan.md) · [Phase 02 技术规划](phase-02-technical-plan.md)

本文档定义 **Phase 03（Windows 透明桌面客户端 · Tauri 2 + WebView2）** 的整体架构、安全会话代理、离线意图重放协议（Alembic 迁移 `0003`）、桌面端窗口模式状态机、系统托盘与原生通知设计，以及分步实施里程碑（`P3-M1` 至 `P3-M5`）。

---

## 1. 架构边界与关键技术决策

| 层次 | 选型 / 决策 | 说明 |
| --- | --- | --- |
| 桌面外壳 | `desktop/src-tauri`（Tauri 2 + WebView2） | 原生无边框透明窗口、置顶、系统托盘、全局快捷键、开机自启动与 Windows 原生通知 |
| 前端复用 | `frontend/desktop.html` + `frontend/src/desktop/` → `desktop/dist/` | 复用 React 19、TypeScript、`TimeWheelSvg`、API 类型与业务逻辑；与 Web SPA 独立构建互不干扰 |
| 身份验证与网络桥接 | Rust HTTP / WebSocket Server Bridge + DPAPI 加密会话持久化 | 遵守 [ADR-0003](../adr/0003-authentication.md)：Windows 客户端沿用 Web 登录会话 Cookie，不开放宽松 CORS，也不削弱 Web Cookie `HttpOnly` 属性；由 Rust `reqwest` 与 `tokio-tungstenite` 持有并持久化加密 Cookie |
| 离线策略 | 意图队列持久化 + `POST /api/v1/sync/replay` 服务端按序重放 | 遵守 [ADR-0005](../adr/0005-offline-intent-replay.md)：离线仅允许单击活动、长按补录、「未记录」、待办勾选与日志 `+1` / 清空；编辑、删除与空缺新增需联网 |
| 展示与操作模式 | `display`（点击穿透 + 悬停淡出 + `Alt` 临时操作） / `interactive`（自由拖动与点击） | Windows Win32 `GetCursorPos` + `GetAsyncKeyState(VK_MENU)` 轮询驱动，托盘菜单与全局快捷键均可切换 |
| 实时同步与提醒 | Rust 持久 WebSocket 客户端 + Windows Toast 通知 | 复用 `/api/v1/ws` 心跳与重连机制；收到 `sync.changed` 通知前端刷新，收到 `notification.reminder` 弹出桌面轻提示并触发 Windows 原生通知 |

---

## 2. SQLite Schema 扩展（Alembic `0003`）

迁移文件 `backend/alembic/versions/0003_phase03_offline_intents.py`（`revision = "0003"`, `down_revision = "0002"`）新增 `offline_intent_logs` 表，用于服务端重放幂等去重与审计：

```sql
CREATE TABLE offline_intent_logs (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    intent_id    TEXT NOT NULL,
    intent_type  TEXT NOT NULL CHECK (intent_type IN (
        'timewheel.quick',
        'timewheel.backfill',
        'timewheel.mark_unrecorded',
        'todo.complete',
        'todo.uncomplete',
        'journal.increment',
        'journal.clear'
    )),
    triggered_at INTEGER NOT NULL,
    status       TEXT NOT NULL CHECK (status IN ('applied', 'adjusted', 'skipped', 'conflict')),
    adjusted     INTEGER NOT NULL DEFAULT 0 CHECK (adjusted IN (0, 1)),
    result_json  TEXT NOT NULL,
    processed_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX uq_offline_intent_user_intent
    ON offline_intent_logs(user_id, intent_id);

CREATE INDEX idx_offline_intent_user_processed
    ON offline_intent_logs(user_id, processed_at);
```

---

## 3. 离线意图重放协议（`POST /api/v1/sync/replay`）

### 3.1 鉴权与广播
- 端点：`POST /api/v1/sync/replay`
- 权限：支持 `data_identity`（浏览器/桌面会话 Cookie，或 `write` 作用域 PAT）。
- 事务：单次请求在单个 `BEGIN IMMEDIATE` 事务中顺序执行全部意图；单条业务冲突不会回滚已重放的其他合法意图，每条结果写入 `offline_intent_logs` 以保证重试幂等。
- 实时广播：事务提交后，根据本次实际产生写入的 `affected_modules`（`timewheel`、`todo`、`journal` 去重列表），通过 `ws_manager.broadcast_from_thread` 逐模块广播 `{"type": "sync.changed", "module": <module>, "reason": "offline.replayed", "timestamp": <utc_iso>}`。

### 3.2 请求与响应格式
```json
{
  "intents": [
    {
      "intent_id": "uuid-or-client-id",
      "client_seq": 1,
      "intent_type": "timewheel.quick",
      "triggered_at": "2026-11-30T06:00:00Z",
      "payload": { "activity_type_id": "type-id" },
      "preview": { "start_at": "2026-11-30T05:30:00Z", "end_at": "2026-11-30T06:00:00Z" }
    }
  ]
}
```

响应体：
```json
{
  "synced_count": 3,
  "adjusted_count": 1,
  "affected_modules": ["timewheel", "todo"],
  "results": [
    {
      "intent_id": "uuid-1",
      "intent_type": "timewheel.quick",
      "status": "adjusted",
      "adjusted": true,
      "code": null,
      "message": "部分时间已按其他设备的记录调整",
      "record": { "...": "..." },
      "records": null,
      "todo": null,
      "journal_entry": null
    }
  ]
}
```

- `synced_count`：本批次请求中状态为 `applied` 或 `adjusted` 的条目数（含幂等重放命中已成功/已调整记录，或按需统计全部被服务端确认处理完毕的条目，使客户端提示「离线期间的 N 条操作已同步」）。具体计数口径：批次内非重复失败（即 `applied` + `adjusted` + `skipped`）计入已同步处理，若存在任一条 `adjusted=true`（含 `adjusted` / `skipped` / `conflict` 与本地预览不一致），`adjusted_count` 累加并触发偏差提示。

### 3.3 重放排序、幂等与历史时刻规则
1. **排序**：按 `(triggered_at ASC, client_seq ASC, intent_id ASC)` 排序后依次重放。
2. **幂等**：若 `(user_id, intent_id)` 已存在于 `offline_intent_logs`，直接反序列化 `result_json` 返回（标记 `duplicate_replay` 内部语义但不重复写入数据库，保护 `journal.increment` 不重复 `+1`）。
3. **时钟校验**：设 `server_now` 为当前服务端 UTC 秒。允许客户端时间领先不超过 60 秒（`triggered_at <= server_now + 60`），此时将有效重放时刻钳位至 `t = min(triggered_at, server_now)`；若 `triggered_at > server_now + 60`，该条记为 `status = "conflict"`, `adjusted = true`, `code = "FUTURE_TIMESTAMP"` 并跳过写入。
4. **`timewheel.quick`**（`payload.activity_type_id`）：
   - 校验活动小类存在；若不存在则记为 `conflict` (`adjusted = true`)。
   - 若用户尚无 `first_record_start_at`：将 `first_record_start_at` 设为 `t`，创建 60 秒占位记录 `[t, t + 60]`（`is_placeholder = 1`）。若客户端 `preview` 的区间与此不同，标 `adjusted = true`。
   - 否则计算截至时刻 `t` 的前序锚点：
     `anchor = max(first_record_start_at, max((r.end_at for r in active_records if r.start_at < t), default=first_record_start_at))`
     - 若存在活跃占位记录且 `t < placeholder.end_at`，或 `anchor >= t`（已被其他设备在更晚或覆盖区间写入记录）：无法生成有效正区间，记为 `status = "adjusted"`, `adjusted = true`, `code = "TIMEWHEEL_OCCUPIED"`。
     - 否则在历史时刻 `t` 调用时间轮写入规则插入 `[anchor, t]`（自动继承并合并相邻同类且消除占位标记）。若传入了 `preview.start_at` 或 `preview.end_at`，只要 `(anchor, t)` 与预览起止时刻任一不一致，即标记 `status = "adjusted"`, `adjusted = true`。
5. **`timewheel.backfill`**（`payload.end_at`, 可选 `activity_type_id` / `is_unrecorded` / `note`）：
   - 若 `first_record_start_at is None`：记为 `conflict` (`adjusted = true`, `code = "FIRST_RECORD_NOT_STARTED"`)。
   - 校验目标分类/未记录选择及 `target_end = min(payload.end_at, t, server_now)`。
   - 同理计算 `target_end` 前序 `anchor`；若 `anchor >= target_end`，记为 `status = "adjusted"`, `adjusted = true`, `code = "TIMEWHEEL_OCCUPIED"`。
   - 否则插入 `[anchor, target_end]` 并按 `preview` 比对是否发生时间调整。
6. **`timewheel.mark_unrecorded`**（`payload: {}`）：
   - 若 `first_record_start_at is None`：记为 `conflict` (`adjusted = true`)。
   - 在 `[first_record_start_at, t]` 范围内扫描全部未记录空缺并填充显式 `is_unrecorded = 1` 记录（保留历史已存在记录）。
   - 若空缺列表为空或总补齐区间与 `preview` 不一致，记为 `adjusted = true`。
7. **`todo.complete` / `todo.uncomplete`**（`payload.todo_id`）：
   - 复用 `TodoService.complete` / `TodoService.uncomplete`。
   - 若在调用前条目已处于目标状态（被其他设备提前同步），或返回 `404` / `409` / `410`：异常记为 `conflict`/`skipped` 且 `adjusted = true`；状态已被其他设备前置完成/恢复则记为 `adjusted`（`adjusted = true`）或保持幂等返回。
8. **`journal.increment` / `journal.clear`**（`payload.item_id`, `payload.entry_date`）：
   - 复用 `JournalService.increment` / `JournalService.clear`（保留主时区未来日期校验、已归档拦截及上限 99 规则）。
   - 遇到 `400` / `404` / `409` 时记录 `conflict`（`adjusted = true`）并继续重放后续意图。

---

## 4. Windows 桌面前端（`frontend/src/desktop/`）

### 4.1 传输与鉴权适配
- `frontend/src/api/client.ts` 抽象 `ApiTransport`，Web 端默认使用 `fetch('/api/v1' + path, { credentials: 'include' })`；桌面端在启动时注入基于 Tauri `invoke('api_request', ...)` 的传输实现。
- 登录页支持填写/修改 Daywheel 服务器地址（如 `https://daywheel.example.com` 或 `http://127.0.0.1:8000`），沿用用户名/密码、TOTP 两步验证及「记住此设备」流程。

### 4.2 轻量仪表盘视图
- **时间轮卡片**（视觉基准 [Windows 半透明桌面窗口效果示意.jpg](../../DESIGN/Windows%20半透明桌面窗口效果示意.jpg)）：
  - 顶部日期与星期（`MM.DD DDD`）+ 右上角 `...` 设置菜单 + 离线/同步状态角标。
  - 复用 `TimeWheelSvg` 24 小时双层圆盘；无鼠标悬停干扰的轻量悬浮信息与「待记录 Xm」提示。
  - 2 列可滚轮滑动的快捷活动按钮网格，支持单击记录、长按/次级触发补录截至时刻、「未记录」快速填充。
  - **下一项日程提示条**：仅在距离下一项未结束的非全天日程开始不足 30 分钟，或当前正在进行的非全天日程期间显示。
- **待办紧凑清单**：展示全部未完成待办 + 最近完成的最多 3 条（遵循 [TODO-DESIGN.md](../../DESIGN/TODO-DESIGN.md)），点击即时切换完成状态（支持离线入队），支持在线快速新增与「在 Web 端查看全部」。
- **身体日志快捷打卡**：展示当日未归档日志项，点击 `+1`、圆圈内显示当日次数、单击圆圈清空（均支持离线入队），支持「在 Web 端查看统计」。

### 4.3 离线队列与重放提示
- 队列持久化在桌面 `localStorage`（带单调递增 `client_seq` 与唯一 `intent_id`）。
- 离线期间仅允许执行 7 类可重放操作；点击已有记录编辑/删除或空白空缺新增时明确提示「当前离线，编辑或新增历史区间需要联网」。
- 本地时间轮预览层基于最后一次服务器快照叠加离线队列意图动态计算区间，**不污染**服务器权威缓存。
- 联网恢复或手动点击「立即同步」时触发 `POST /api/v1/sync/replay`：
  - 若 `adjusted_count > 0`：提示「`离线期间的 ${synced_count} 条操作已同步，部分时间已按其他设备的记录调整`」；
  - 若 `adjusted_count === 0` 且 `synced_count > 0`：提示「`离线期间的 ${synced_count} 条操作已同步`」；
  - 随后重新拉取时间轮、待办与身体日志权威数据。

---

## 5. Tauri 2 Windows 原生层（`desktop/src-tauri/`）

### 5.1 会话与配置持久化
- 配置目录：`%APPDATA%\Daywheel\`（由 `directories` / Tauri app config dir 管理）。
- `desktop_config.json`：存储 `server_url`、窗口位置尺寸、`opacity`（`0.35`–`1.0`）、`always_on_top`、`mode`（`display` / `interactive`）、`autostart`、`shortcut`（默认 `Ctrl+Shift+D`）。
- `session.bin`：使用 Windows DPAPI（`CryptProtectData` / `CryptUnprotectData`）加密保存 `daywheel_session` Cookie 值，不落明文。

### 5.2 展示模式与操作模式状态机
- **`interactive`（操作模式）**：
  - `set_ignore_cursor_events(false)`；
  - 窗口标题栏/空白拖动区可自由拖动；
  - 按配置透明度正常响应全部点击、滚轮与表单输入。
- **`display`（展示模式）**：
  - 默认 `set_ignore_cursor_events(true)`（鼠标点击穿透至下方桌面/应用窗口），窗口位置锁定。
  - 后台 60ms Win32 轮询检测鼠标坐标与 `Alt`（`VK_MENU`）状态：
    - 鼠标进入窗口物理边界且未按 `Alt` → 触发 `daywheel://hover-fade { faded: true }`，前端将容器淡出（如降至极低透明度）避免遮挡视线；移出边界 → `{ faded: false }`。
    - 按住 `Alt` → 临时切换 `set_ignore_cursor_events(false)` 并广播 `daywheel://temp-interactive { active: true }`，允许用户临时点击按钮或滚轮；松开 `Alt` → 自动恢复点击穿透与展示模式。

### 5.3 托盘、快捷键与原生通知
- **系统托盘**：支持左键单击显示/隐藏窗口；右键菜单提供「操作模式 / 展示模式」、「窗口置顶」、「显示 / 隐藏窗口」、「打开 Web 端」、「开机自启动」、「退出」。
- **全局快捷键**：`Ctrl+Shift+D` 切换展示/操作模式（注册失败时降级记录错误并通知前端，不阻断应用启动）。
- **Windows 原生通知**：Rust WebSocket 收到 `notification.reminder` 时，除推送给前端展示内置提醒条外，同步调用 `tauri-plugin-notification` 发送系统级 Toast 通知。

---

## 6. 分步实施里程碑（Phase 03）

- **P3-M1 · 技术规划与离线意图重放后端**
  - 完成本规划文档、Alembic `0003`、`offline_intent_logs` 模型、`POST /api/v1/sync/replay` 历史时刻重放引擎及完整 pytest 回归测试。
- **P3-M2 · 前端传输适配、离线队列与桌面轻量仪表盘**
  - 完成 `ApiTransport` 抽象、桌面桥接适配层、离线意图队列与本地时间轮预览计算、桌面仪表盘页面与多入口构建（`desktop/dist`），通过契约测试与 Playwright 浏览器验证。
- **P3-M3 · Tauri 2 Windows 原生外壳与安全 HTTP/WS 代理桥**
  - 初始化 `desktop/src-tauri`，完成 DPAPI 会话持久化、`api_request` 代理桥、持久 WebSocket 客户端、Windows 原生通知与 Rust 单元测试。
- **P3-M4 · 桌面展示/操作模式、点击穿透、悬停淡出、托盘与自启动**
  - 完成 Win32 鼠标/Alt 轮询状态机、窗口边界夹紧、系统托盘菜单、全局快捷键、开机自启动及前后端事件联动验收。
- **P3-M5 · 文档更新、Phase 03 全量代码审查与端到端验收**
  - 更新 `README.md`、`docs/api.md`、`desktop/README.md`，通过 Codex 全量代码审查并完成后端、前端、Playwright 与 Rust 全量测试构建。
