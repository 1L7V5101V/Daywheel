import { test } from "@playwright/test";
import assert from "node:assert/strict";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const iso = "2026-11-29T01:00:00Z";
// Delayed mock responses exercise loading and saving without a backend or account.
for (const viewport of [
  { width: 1440, height: 1000 },
  { width: 390, height: 844 },
]) {
  test(`loading and saving preserve layout at ${viewport.width}px`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport,
      timezoneId: "Asia/Hong_Kong",
      // Measure layout independently of press/route transforms; motion has its own suite.
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date("2026-11-29T04:00:00Z"));
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    let slow = false,
      settingsDelay = 0,
      count = 1,
      socket;
    let settings = {
      user_id: "u",
      primary_timezone: "Asia/Hong_Kong",
      theme: "light",
      version: 1,
      updated_at: iso,
      first_record_start_at: iso,
      timewheel_reminder_enabled: 0,
      timewheel_reminder_interval_min: 60,
      dnd_enabled: 0,
      dnd_start_hhmm: "23:00",
      dnd_end_hhmm: "07:00",
      journal_reminder_enabled: 0,
      journal_reminder_time_hhmm: "21:00",
    };
    const types = [
      {
        id: "a",
        category_id: "c",
        name: "阅读",
        category_sort_order: 0,
        display_order: 0,
        archived_at: null,
        archived_with_category: false,
      },
      {
        id: "b",
        category_id: "c",
        name: "工作",
        category_sort_order: 1,
        display_order: 1,
        archived_at: null,
        archived_with_category: false,
      },
    ];
    const items = [
      {
        id: "j",
        name: "喝水",
        icon: "💧",
        color: "#A3B8D1",
        display_order: 0,
        archived_at: null,
        has_entries: true,
      },
      {
        id: "k",
        name: "运动",
        icon: "🏃",
        color: "#B1C9B6",
        display_order: 1,
        archived_at: null,
        has_entries: true,
      },
    ];
    const source = {
      id: "local",
      name: "个人日程",
      source_type: "local",
      read_only: false,
      is_selected: true,
      color: "#A3B8D1",
    };
    const google = {
      configured: true,
      connected: true,
      account_email: "test@example.com",
      sync_timezone: "Asia/Hong_Kong",
      calendars: [],
    };
    const occurrence = (day, i) => ({
      id: "e" + i,
      event_id: "e" + i,
      occurrence_date: day,
      is_recurring: false,
      is_exception: false,
      read_only: false,
      calendar_id: "local",
      calendar_name: "个人日程",
      calendar_source_type: "local",
      color: "#A3B8D1",
      title: "日程 " + i,
      description: "",
      location: "",
      is_all_day: false,
      start_at: day + "T0" + i + ":00:00Z",
      end_at: day + "T0" + i + ":30:00Z",
      start_date: null,
      end_date: null,
      event_timezone: "Asia/Hong_Kong",
      recurrence: null,
      reminders: [],
      display_from_at: null,
      display_from_date: null,
      external_html_link: null,
      version: 1,
    });
    const localDay = (value) =>
      new Date(Date.parse(value) + 8 * 3600000).toISOString().slice(0, 10);
    await page.routeWebSocket("**/api/v1/ws", (ws) => {
      socket = ws;
    });
    await page.route("**/api/v1/**", async (route) => {
      const req = route.request(),
        url = new URL(req.url()),
        path = url.pathname.replace("/api/v1", ""),
        params = url.searchParams,
        method = req.method();
      if (path === "/settings" && method === "GET" && settingsDelay)
        await sleep(settingsDelay);
      else if (slow && path !== "/auth/status") await sleep(650);
      let data;
      if (path === "/auth/status")
        data = {
          initialized: true,
          user: {
            id: "u",
            username: "layout-test",
            totp_enabled: 0,
            created_at: iso,
            updated_at: iso,
          },
        };
      else if (path === "/settings") {
        if (method === "PATCH")
          settings = { ...settings, ...req.postDataJSON() };
        data = settings;
      } else if (path === "/calendar/calendars") data = [source];
      else if (path.startsWith("/calendar/calendars/")) data = source;
      else if (path === "/calendar/events")
        data = {
          range_start: params.get("from"),
          range_end: params.get("to"),
          timezone: "Asia/Hong_Kong",
          occurrences: [1, 2, 3].map((i) =>
            occurrence(localDay(params.get("from")), i),
          ),
        };
      else if (path === "/calendar/comparison") {
        const day = params.get("date"),
          summary = {
            planned_event_count: 3,
            all_day_event_count: 0,
            planned_seconds: 5400,
            actual_recorded_seconds: 3000,
            overlap_recorded_seconds: 2000,
            unplanned_actual_seconds: 1000,
            elapsed_planned_seconds: 5400,
            coverage_ratio: 0.4,
          };
        data = {
          from_date: day,
          to_date: day,
          tz: "Asia/Hong_Kong",
          server_now: iso,
          summary,
          days: [
            { ...summary, date: day, all_day_events: [], timed_items: [] },
          ],
        };
      } else if (path === "/calendar/google/status") data = google;
      else if (path === "/calendar/google/sync")
        data = { synced_calendars: 1, failed_calendars: 0, status: google };
      else if (path === "/calendar/google/disconnect") {
        google.connected = false;
        data = google;
      } else if (path === "/timewheel/categories")
        data = {
          categories: [
            {
              id: "c",
              name: "日常",
              color: "#A3B8D1",
              types,
              sort_order: 0,
              archived_at: null,
            },
          ],
          display_order: types,
        };
      else if (path.startsWith("/timewheel/records"))
        data =
          method === "GET"
            ? {
                records: [],
                first_record_start_at: iso,
                latest_record_end_at: iso,
                server_now: iso,
              }
            : {};
      else if (path === "/journal/items") data = items;
      else if (path === "/journal/entries/increment") {
        count++;
        data = { id: "entry", ...req.postDataJSON(), count };
      } else if (path === "/journal/entries" && method === "DELETE") {
        count = 0;
        data = {
          item_id: params.get("item_id"),
          entry_date: params.get("entry_date"),
          count: 0,
        };
      } else if (path === "/journal/entries")
        data = {
          from_date: params.get("from_date"),
          to_date: params.get("to_date"),
          server_today: "2026-11-29",
          primary_timezone: "Asia/Hong_Kong",
          entries: count
            ? [
                {
                  id: "entry",
                  item_id: "j",
                  entry_date: params.get("to_date"),
                  count,
                },
              ]
            : [],
          recorded_dates: count ? [params.get("to_date")] : [],
        };
      else if (path === "/journal/stats") {
        const month = params.get("month") || "2026-11",
          year = params.get("year") || "2026",
          selected = items.filter((item) =>
            params.getAll("item_ids").includes(item.id),
          );
        const summary = {
          elapsed_days: 29,
          items: selected.map((item) => ({
            ...item,
            item_id: item.id,
            recorded_days: 1,
            ratio: 1 / 29,
            longest_streak: 1,
          })),
          co_occurrence: null,
        };
        data = {
          month,
          year,
          server_today: "2026-11-29",
          primary_timezone: "Asia/Hong_Kong",
          items: selected,
          month_days: [],
          month_max_counts: {},
          year_series: selected.map((item) => ({
            ...item,
            item_id: item.id,
            max_count: 1,
            days: [],
          })),
          month_summary: summary,
          year_summary: summary,
        };
      } else if (path === "/todos")
        data =
          method === "GET"
            ? {
                incomplete: [
                  {
                    id: "t",
                    title: "测试待办",
                    created_at: iso,
                    completed_at: null,
                    incomplete_since: iso,
                  },
                ],
                completed: [],
                has_more_completed: false,
              }
            : {
                id: "n",
                title: req.postDataJSON().title,
                created_at: iso,
                completed_at: null,
                incomplete_since: iso,
              };
      else if (path === "/push/vapid-public-key")
        data = { configured: false, public_key: null };
      else if (["/auth/sessions", "/tokens"].includes(path)) data = [];
      else throw new Error("Unmocked " + method + " " + path);
      await route.fulfill({ json: data });
    });
    const visit = async (path) => {
      slow = false;
      await page.goto("http://127.0.0.1:5174" + path);
      await page.locator("#page-content h1").waitFor();
    };
    const box = (selector) =>
      page
        .locator(selector)
        .first()
        .evaluate((el) => {
          const r = el.getBoundingClientRect();
          return {
            x: r.x + scrollX,
            y: r.y + scrollY,
            width: r.width,
            height: r.height,
          };
        });
    const same = (before, after, label) => {
      for (const key of ["x", "y", "width", "height"])
        assert.ok(
          Math.abs(before[key] - after[key]) < 1,
          `${viewport.width} ${label} ${key}: ${before[key]} -> ${after[key]}`,
        );
    };
    const mark = (selector) =>
      page
        .locator(selector)
        .first()
        .evaluate((el) => {
          window.retainedElement = el;
        });
    const retained = (selector) =>
      page
        .locator(selector)
        .first()
        .evaluate((el) => el === window.retainedElement);
    const check = (name) => console.log(`PASS ${viewport.width}: ${name}`);

    // Settings arrives late; both it and realtime notices must leave the page fixed.
    settings.primary_timezone = "UTC";
    settingsDelay = 650;
    await visit("/todo");
    await page.locator(".todo-row").waitFor();
    const content = await box("#page-content");
    await page.locator(".timezone-banner").waitFor();
    same(content, await box("#page-content"), "timezone insertion");
    socket.send(
      JSON.stringify({
        type: "notification.reminder",
        reminder_type: "journal",
        title: "测试提醒",
        body: "请记录",
        target_path: "/journal",
        timestamp: iso,
      }),
    );
    await page.locator(".reminder-notice").waitFor();
    same(content, await box("#page-content"), "reminder insertion");
    await page.getByRole("button", { name: "关闭测试提醒" }).click();
    same(content, await box("#page-content"), "reminder dismissal");
    await page.getByRole("button", { name: "暂不切换" }).click();
    same(content, await box("#page-content"), "timezone dismissal");
    assert.equal(await page.locator(".timezone-banner").count(), 0);
    // Subsequent reload with unchanged system timezone inherits UTC without prompting again.
    settingsDelay = 0;
    await visit("/todo");
    await page.locator(".todo-row").waitFor();
    assert.equal(await page.locator(".timezone-banner").count(), 0);
    settings.primary_timezone = "Asia/Hong_Kong";
    check("timezone and reminder overlays");

    const input = await box("#todo-search");
    await page.locator("#todo-search").fill("新待办");
    same(input, await box("#todo-search"), "todo input");
    slow = true;
    await page.getByRole("button", { name: "新增待办" }).click();
    await page.locator("#todo-search").waitFor();
    same(input, await box("#todo-search"), "todo submit");
    await page.waitForFunction(
      () => document.querySelector("#todo-search").value === "",
    );
    same(input, await box("#todo-search"), "todo cleared");
    check("todo input width");

    await visit("/calendar?date=2026-11-23");
    await page.locator(".calendar-grid-scroll").waitFor();
    await page.locator(".calendar-grid-scroll").evaluate((el) => {
      el.scrollTop = 620;
    });
    await sleep(50);
    await mark(".calendar-grid-scroll");
    const grid = await box(".calendar-grid-scroll");
    slow = true;
    await page.getByRole("button", { name: "下一周", exact: true }).click();
    await sleep(80);
    assert.ok(await retained(".calendar-grid-scroll"));
    same(grid, await box(".calendar-grid-scroll"), "calendar loading");
    assert.equal(
      await page
        .locator(".calendar-grid-scroll")
        .evaluate((el) => el.scrollTop),
      620,
    );
    await page.waitForFunction(
      () =>
        document.querySelector(".calendar-page").getAttribute("aria-busy") ===
        "false",
    );
    await page.getByRole("button", { name: "日", exact: true }).click();
    await sleep(50);
    assert.ok(await retained(".calendar-grid-scroll"));
    assert.equal(
      await page
        .locator(".calendar-grid-scroll")
        .evaluate((el) => el.scrollTop),
      620,
    );
    await page.waitForFunction(
      () =>
        document.querySelector(".calendar-page").getAttribute("aria-busy") ===
        "false",
    );
    await page.getByRole("button", { name: "月", exact: true }).click();
    await page.locator(".calendar-month").waitFor();
    await page.waitForFunction(
      () =>
        document.querySelector(".calendar-page").getAttribute("aria-busy") ===
        "false",
    );
    await page.getByRole("button", { name: "周", exact: true }).click();
    await page.locator(".calendar-grid-scroll").waitFor();
    assert.equal(
      await page
        .locator(".calendar-grid-scroll")
        .evaluate((el) => el.scrollTop),
      620,
    );
    await page.waitForFunction(
      () =>
        document.querySelector(".calendar-page").getAttribute("aria-busy") ===
        "false",
    );
    const gridAfterView = await box(".calendar-grid-scroll");
    await page.locator(".calendar-sources button").click();
    await sleep(100);
    same(
      gridAfterView,
      await box(".calendar-grid-scroll"),
      "calendar save status",
    );
    assert.equal(
      await page
        .locator(".calendar-navigation button")
        .first()
        .evaluate((el) => getComputedStyle(el).opacity),
      "1",
    );
    await page.waitForFunction(
      () =>
        document.querySelector(".calendar-page").getAttribute("aria-busy") ===
        "false",
    );
    check("calendar identity, scroll, day/week/month and save layout");

    await visit("/journal?date=2026-11-29");
    await page.getByRole("button", { name: /喝水，1 次/ }).waitFor();
    slow = true;
    const list = await box(".journal-list");
    await page.getByRole("button", { name: /喝水，1 次/ }).click();
    await sleep(120);
    same(list, await box(".journal-list"), "journal saving");
    await page.waitForFunction(
      () =>
        document.querySelector(".journal-page").getAttribute("aria-busy") ===
        "false",
    );
    same(list, await box(".journal-list"), "journal saved");
    await page.getByRole("button", { name: /清空 喝水/ }).click();
    await sleep(100);
    same(list, await box(".journal-list"), "journal clearing");
    await page.waitForFunction(
      () =>
        document.querySelector(".journal-page").getAttribute("aria-busy") ===
        "false",
    );
    same(list, await box(".journal-list"), "journal cleared");
    await page.getByRole("button", { name: "上一周", exact: true }).click();
    await sleep(100);
    same(list, await box(".journal-list"), "journal switching week");
    await page.waitForFunction(
      () =>
        document.querySelector(".journal-page").getAttribute("aria-busy") ===
        "false",
    );
    check("journal increment, clear and week navigation");

    await visit("/journal/stats");
    await page.locator(".journal-month").waitFor();
    slow = true;
    await mark(".journal-month");
    const month = await box(".journal-month");
    await page.getByRole("button", { name: "上月", exact: true }).click();
    await sleep(100);
    assert.ok(await retained(".journal-month"));
    same(month, await box(".journal-month"), "stats month loading");
    await page.getByRole("button", { name: "上月", exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelector(".journal-page").getAttribute("aria-busy") ===
        "false",
    );
    assert.equal(await page.getByLabel("统计月份", { exact: true }).inputValue(), "2026-09");
    await page.getByRole("button", { name: "运动", exact: true }).click();
    await sleep(100);
    assert.ok(await retained(".journal-month"));
    await page.waitForFunction(
      () =>
        document.querySelector(".journal-page").getAttribute("aria-busy") ===
        "false",
    );
    await page.getByRole("button", { name: "上一年", exact: true }).click();
    await sleep(100);
    assert.ok(await retained(".journal-month"));
    await page.waitForFunction(
      () =>
        document.querySelector(".journal-page").getAttribute("aria-busy") ===
        "false",
    );
    check("statistics filters, rapid month navigation and year retention");

    await visit("/timewheel?date=2026-11-29");
    await page.locator(".comparison-summary").waitFor();
    await page.locator(".wheel-schedule-list").waitFor();
    await mark(".comparison-summary");
    slow = true;
    await page.getByRole("button", { name: "上一天", exact: true }).click();
    await sleep(730);
    assert.ok(await retained(".comparison-summary"));
    assert.equal(await page.locator(".wheel-schedule-list li").count(), 3);
    await page.waitForFunction(
      () =>
        document.querySelector(".wheel-schedules").getAttribute("aria-busy") ===
          "false" &&
        document
          .querySelector(".planned-comparison")
          .getAttribute("aria-busy") === "false",
    );
    const schedules = await box(".wheel-schedules"),
      comparison = await box(".planned-comparison");
    await page.locator(".quick-activity").first().click();
    await sleep(350);
    same(schedules, await box(".wheel-schedules"), "quick saving schedules");
    same(
      comparison,
      await box(".planned-comparison"),
      "quick saving comparison",
    );
    assert.equal(
      await page
        .locator(".quick-activity")
        .last()
        .evaluate((el) => getComputedStyle(el).opacity),
      "1",
    );
    await page.waitForFunction(
      () =>
        document.querySelector(".timewheel-page").getAttribute("aria-busy") ===
        "false",
    );
    same(schedules, await box(".wheel-schedules"), "quick saved schedules");
    same(
      comparison,
      await box(".planned-comparison"),
      "quick saved comparison",
    );
    check("timewheel date retention and saving feedback");

    await visit("/settings");
    await page.getByRole("button", { name: "保存时区", exact: true }).waitFor();
    slow = true;
    const timezoneButton = page.getByRole("button", {
      name: "保存时区",
      exact: true,
    });
    await timezoneButton.scrollIntoViewIfNeeded();
    const zone = await box(".settings-panel button[type=submit]"),
      panel = await box(".settings-panel:nth-of-type(2)");
    await timezoneButton.click();
    await sleep(100);
    same(
      zone,
      await box(".settings-panel button[type=submit]"),
      "timezone button busy",
    );
    same(
      panel,
      await box(".settings-panel:nth-of-type(2)"),
      "feedback pending panel",
    );
    await page.getByRole("button", { name: "保存时区", exact: true }).waitFor();
    same(
      zone,
      await box(".settings-panel button[type=submit]"),
      "timezone button done",
    );
    same(
      panel,
      await box(".settings-panel:nth-of-type(2)"),
      "feedback saved panel",
    );
    const remindersButton = page.getByRole("button", {
      name: "保存提醒设置",
      exact: true,
    });
    await remindersButton.scrollIntoViewIfNeeded();
    const remind = await remindersButton.boundingBox();
    await remindersButton.click();
    await page
      .getByRole("button", { name: "正在保存…", exact: true })
      .waitFor();
    const remindBusy = await page
      .getByRole("button", { name: "正在保存…", exact: true })
      .boundingBox();
    assert.equal(remind.width, remindBusy.width);
    await remindersButton.waitFor();
    const sync = page.getByRole("button", { name: "立即同步", exact: true });
    await sync.scrollIntoViewIfNeeded();
    const syncBefore = await sync.boundingBox(),
      disconnectBefore = await page
        .getByRole("button", { name: "断开连接", exact: true })
        .boundingBox();
    await sync.click();
    await page
      .getByRole("button", { name: "正在同步…", exact: true })
      .waitFor();
    assert.equal(
      syncBefore.width,
      (
        await page
          .getByRole("button", { name: "正在同步…", exact: true })
          .boundingBox()
      ).width,
    );
    assert.equal(
      disconnectBefore.x,
      (
        await page
          .getByRole("button", { name: "断开连接", exact: true })
          .boundingBox()
      ).x,
    );
    await sync.waitFor();
    await page.getByRole("button", { name: "断开连接", exact: true }).click();
    const confirm = page.getByRole("button", {
        name: "确认断开连接",
        exact: true,
      }),
      confirmBox = await confirm.boundingBox();
    await confirm.click();
    await page
      .getByRole("button", { name: "正在断开…", exact: true })
      .waitFor();
    assert.equal(
      confirmBox.width,
      (
        await page
          .getByRole("button", { name: "正在断开…", exact: true })
          .boundingBox()
      ).width,
    );
    await page.locator(".calendar-dialog").waitFor({ state: "detached" });
    check("settings, reminders, sync and disconnect button widths");
    assert.deepEqual(errors, []);
    await context.close();
  });
}
