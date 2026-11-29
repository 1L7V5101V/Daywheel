# 开放 API

Daywheel 提供时间轮、日历、待办、身体日志、设置及 JSON / CSV / ICS 数据交换接口。接口前缀为 `/api/v1`，调用遵循与页面相同的业务规则。Google Calendar OAuth 授权与同步管理接口仅接受浏览器 Cookie 会话，不接受 PAT。

## 令牌与权限

登录后进入「设置 → API 令牌」，填写名称、权限和可选过期时间。明文令牌仅显示一次，请保存到自己的密钥管理工具。可随时在此吊销令牌。

```sh
export DAYWHEEL_URL='http://localhost:8080'
export DAYWHEEL_TOKEN='dw_pat_替换为自己的令牌'
curl "$DAYWHEEL_URL/api/v1/settings" \
  -H "Authorization: Bearer $DAYWHEEL_TOKEN"
```

- `read` 仅允许 GET / HEAD / OPTIONS，可查询与导出。
- `write` 包含读取权限，另外允许新增、修改、删除和导入。预览虽不写入业务数据，也需要 `write`，因为它是 POST 请求。
- 令牌管理、登录设备、密码与 TOTP 管理接口只接受浏览器 Cookie 会话，不接受 PAT。
- 请通过 HTTPS 传输令牌，不要写入仓库或公开脚本。无效、过期、吊销的令牌返回 401，权限不足返回 403。

## 端点速查

以下路径均在 `/api/v1` 下。ID 用实际查询结果替换。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/settings` | 读取主时区、外观与提醒设置 |
| GET / POST | `/timewheel/categories` | 查询 / 新建分类 |
| POST | `/timewheel/types` | 新建活动 |
| GET / POST | `/timewheel/records` | 查询时间范围 / 在空缺内新增记录 |
| POST | `/timewheel/records/quick` | 快捷记录，正文含 `activity_type_id` |
| PATCH / DELETE | `/timewheel/records/{id}` | 修改 / 删除记录 |
| GET | `/timewheel/stats/month`、`/timewheel/stats/heatmap` | 时间轮统计 |
| GET / POST | `/todos` | 查询 / 新建待办 |
| PATCH / DELETE | `/todos/{id}` | 修改标题 / 删除待办 |
| POST | `/todos/{id}/complete`、`/todos/{id}/uncomplete` | 完成 / 恢复未完成 |
| GET / POST | `/journal/items` | 查询 / 新建日志项 |
| GET / DELETE | `/journal/entries` | 查询范围 / 清空指定项当天记录 |
| POST | `/journal/entries/increment` | 指定项当天次数加一 |
| GET | `/journal/stats` | 身体日志统计 |
| GET / PATCH | `/calendar/calendars`、`/calendar/calendars/{id}` | 查询日历源 / 更新本地属性或显隐 |
| GET / POST | `/calendar/events` | 按范围展开日程 / 新建本地日程 |
| GET / PATCH / DELETE | `/calendar/events/{id}` | 详情 / 编辑 / 删除（重复日程需传 `scope` 与 `occurrence_date`） |
| GET | `/calendar/comparison` | 计划日程与实际活动对比统计 |
| GET | `/calendar/reminders` | 查询日程提醒实例 |
| POST | `/calendar/reminders/{id}/snooze` | 延后指定日程提醒（`minutes` 或 `snooze_until`） |
| GET | `/data/export/json` | JSON 导出，支持 `from` / `to` 日期 |
| GET | `/data/export/csv` | CSV 导出，必须传 `module` |
| GET | `/data/export/ics` | ICS 日历导出（RFC 5545），支持 `from` / `to` 日期 |
| POST | `/data/import/preview` | 校验文件文本并生成预览 |
| POST | `/data/import/confirm` | 以预览令牌确认导入 |

## curl 示例

以下示例使用 POSIX shell。Windows 可在 WSL / Git Bash 执行，或按 PowerShell 的转义规则改写。时间点必须包含时区、精确到秒；响应时间点使用 UTC ISO-8601。日志日期使用 `YYYY-MM-DD`。

查询分类和记录：

```sh
curl "$DAYWHEEL_URL/api/v1/timewheel/categories" -H "Authorization: Bearer $DAYWHEEL_TOKEN"
curl --get "$DAYWHEEL_URL/api/v1/timewheel/records" \
  -H "Authorization: Bearer $DAYWHEEL_TOKEN" \
  --data-urlencode 'from=2026-11-27T00:00:00Z' \
  --data-urlencode 'to=2026-11-28T00:00:00Z'
```

在空缺内新增一条记录，替换活动 ID 与时间。结束时间不得晚于当前时刻，且不能与已有记录重叠：

```sh
curl -X POST "$DAYWHEEL_URL/api/v1/timewheel/records" \
  -H "Authorization: Bearer $DAYWHEEL_TOKEN" -H 'Content-Type: application/json' \
  -d '{"activity_type_id":"替换为活动ID","start_at":"2026-11-27T06:00:00Z","end_at":"2026-11-27T07:00:00Z","note":"阅读"}'
```

新增待办并查询列表，同名未完成待办会冲突：

```sh
curl -X POST "$DAYWHEEL_URL/api/v1/todos" \
  -H "Authorization: Bearer $DAYWHEEL_TOKEN" -H 'Content-Type: application/json' \
  -d '{"title":"整理书桌"}'
curl "$DAYWHEEL_URL/api/v1/todos" -H "Authorization: Bearer $DAYWHEEL_TOKEN"
```

读取日志项后，使用其 ID 记录一次；日期不能晚于主时区的今天：

```sh
curl "$DAYWHEEL_URL/api/v1/journal/items" -H "Authorization: Bearer $DAYWHEEL_TOKEN"
curl -X POST "$DAYWHEEL_URL/api/v1/journal/entries/increment" \
  -H "Authorization: Bearer $DAYWHEEL_TOKEN" -H 'Content-Type: application/json' \
  -d '{"item_id":"替换为日志项ID","entry_date":"2026-11-27"}'
curl --get "$DAYWHEEL_URL/api/v1/journal/entries" \
  -H "Authorization: Bearer $DAYWHEEL_TOKEN" \
  --data-urlencode 'from_date=2026-11-01' --data-urlencode 'to_date=2026-11-28'
```

下载完整 JSON、分模块 CSV 与日历 ICS：

```sh
curl --fail "$DAYWHEEL_URL/api/v1/data/export/json" \
  -H "Authorization: Bearer $DAYWHEEL_TOKEN" -o daywheel-export.json
curl --fail --get "$DAYWHEEL_URL/api/v1/data/export/csv" \
  -H "Authorization: Bearer $DAYWHEEL_TOKEN" \
  --data-urlencode 'module=timewheel' --data-urlencode 'from=2026-11-01' \
  --data-urlencode 'to=2026-11-28' -o daywheel-timewheel.csv
curl --fail --get "$DAYWHEEL_URL/api/v1/data/export/ics" \
  -H "Authorization: Bearer $DAYWHEEL_TOKEN" \
  --data-urlencode 'from=2026-11-01' --data-urlencode 'to=2026-11-30' \
  -o daywheel-calendar.ics
```

查询日程、创建本地日程及对比计划与实际：

```sh
curl --get "$DAYWHEEL_URL/api/v1/calendar/events" \
  -H "Authorization: Bearer $DAYWHEEL_TOKEN" \
  --data-urlencode 'from=2026-11-23T00:00:00Z' \
  --data-urlencode 'to=2026-11-30T00:00:00Z' \
  --data-urlencode 'tz=Asia/Hong_Kong'
curl -X POST "$DAYWHEEL_URL/api/v1/calendar/events" \
  -H "Authorization: Bearer $DAYWHEEL_TOKEN" -H 'Content-Type: application/json' \
  -d '{"title":"实验室组会","is_all_day":false,"start_at":"2026-11-29T06:00:00Z","end_at":"2026-11-29T07:00:00Z","event_timezone":"Asia/Hong_Kong"}'
curl --get "$DAYWHEEL_URL/api/v1/calendar/comparison" \
  -H "Authorization: Bearer $DAYWHEEL_TOKEN" \
  --data-urlencode 'date=2026-11-29' --data-urlencode 'tz=Asia/Hong_Kong'
```

CSV 的 `module` 可选 `timewheel`、`todo`、`journal`。导出日期按主时区计算并包含结束日期；实际记录按区间相交筛选，待办按创建日期筛选，日志按记录日期筛选。留空导出全部。

## 两步导入

预览正文是 JSON，`content` 是文件文本，不是 multipart 文件上传。JSON 请求为 `{"format":"json","content":"文件文本"}`；CSV 还必须包含 `"module":"timewheel"`、`"todo"` 或 `"journal"`。文件内容最多 10 MB。可用 Python 构造请求，避免手工转义文件内容：

```sh
python -c 'import json,pathlib; print(json.dumps({"format":"json","content":pathlib.Path("daywheel-export.json").read_text(encoding="utf-8")}))' > preview-request.json
curl --fail -X POST "$DAYWHEEL_URL/api/v1/data/import/preview" \
  -H "Authorization: Bearer $DAYWHEEL_TOKEN" -H 'Content-Type: application/json' \
  --data-binary @preview-request.json
```

预览返回 `preview_token`、`format`、`is_empty_instance`、`importable_count`、`conflict_count`、六项 `summary` 与 `conflicts`。冲突含 `row_index`、`kind`、`reason`、`detail`。可导入行数计实际记录、待办和日志记录，分类、活动与日志项另外统计。

核对预览后，将令牌填入以下请求；取消时不调用确认接口：

```sh
curl --fail -X POST "$DAYWHEEL_URL/api/v1/data/import/confirm" \
  -H "Authorization: Bearer $DAYWHEEL_TOKEN" -H 'Content-Type: application/json' \
  -d '{"preview_token":"替换为预览返回的令牌"}'
```

确认返回 `imported_count`、`skipped_conflict_count` 和 `summary`。预览令牌绑定用户、15 分钟过期、保存在单进程内，确认时消费；重启或失效后需重新预览。确认会再次检查冲突，实际结果可能与预览不同。不要自动重试确认请求；网络中断后先检查数据，再重新预览。

空实例 JSON 可还原原始 ID、分类、排序、归档状态与设置。已有数据时按名称匹配分类和日志项，并只导入无冲突部分。CSV 用于记录交换，不保证往返还原。JSON 不包含密码、会话和 PAT，导入后需重新创建令牌。

## OpenAPI 与错误

部署后的交互式接口文档为 [`/docs`](/docs)，也可直接访问 `http://localhost:8080/docs`。规范为 `/openapi.json`，另有 `/redoc`。本地开发直连后端使用 `http://127.0.0.1:8000/docs`。当前鉴权由请求头解析，Swagger UI 未声明 Bearer 安全方案；带鉴权的调用请使用上述 curl 示例。

错误通常返回 `{"detail": ...}`：400 为格式或业务输入错误，401 为未登录或令牌失效，403 为权限不足，404 为对象或预览不存在，409 为业务冲突，422 为请求字段校验失败。以服务返回的 `detail` 和实际 OpenAPI 参数为准。
