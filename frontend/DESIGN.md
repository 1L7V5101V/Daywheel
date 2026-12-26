---
name: Daywheel
description: 个人时间轮、日历、待办与身体日志的 Web 视觉规范
colors:
  tint: "#0a66dc"
  dark-tint: "#1672ec"
  primary: "#0b63ce"
  primary-soft: "#e6f0ff"
  canvas: "#f4f5f8"
  surface: "#ffffff"
  text: "#17181c"
  muted: "#646873"
  line: "#d6dae2"
  hover: "#e2e6ee"
  field: "#eceff4"
  danger: "#d02b24"
  calendar-line: "#e5e8ef"
  calendar-today: "#0a66dc"
  calendar-now: "#ff3b30"
  unrecorded: "#d4d8e2"
  dark-primary: "#6eb5ff"
  dark-primary-soft: "#172c46"
  dark-canvas: "#111215"
  dark-surface: "#1a1c21"
  dark-text: "#f1f3f7"
  dark-muted: "#969ba7"
  dark-line: "#323640"
  dark-hover: "#2e323c"
  dark-field: "#24272f"
  dark-danger: "#ff6961"
  dark-calendar-today: "#1672ec"
  berry: "#AD1457"
  rose: "#D81B60"
  coral: "#E67C73"
  red: "#D50000"
  red-orange: "#F4511E"
  orange: "#EF6C00"
  amber: "#F09300"
  gold: "#F6BF26"
  mustard: "#E4C441"
  lime: "#C0CA33"
  grass: "#7CB342"
  deep-green: "#0B8043"
  mint: "#33B679"
  teal: "#009688"
  sky: "#039BE5"
  calendar-blue: "#4285F4"
  periwinkle: "#7986CB"
  indigo: "#3F51B5"
  lilac: "#B39DDB"
  mauve: "#9E69AF"
  violet: "#8E24AA"
  brown: "#795548"
  charcoal: "#616161"
  warm-gray: "#A79B8E"
typography:
  headline:
    fontFamily: "-apple-system, BlinkMacSystemFont, PingFang SC, Segoe UI, Microsoft YaHei, sans-serif"
    fontSize: "32px"
    fontWeight: 700
    lineHeight: 1.35
    letterSpacing: "-0.035em"
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, PingFang SC, Segoe UI, Microsoft YaHei, sans-serif"
    fontSize: "20px"
    fontWeight: 600
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, PingFang SC, Segoe UI, Microsoft YaHei, sans-serif"
    lineHeight: 1.7
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, PingFang SC, Segoe UI, Microsoft YaHei, sans-serif"
    fontSize: "14px"
  button:
    fontFamily: "-apple-system, BlinkMacSystemFont, PingFang SC, Segoe UI, Microsoft YaHei, sans-serif"
    fontSize: "14px"
    fontWeight: 500
rounded:
  chip: "8px"
  compact: "12px"
  field: "11px"
  button: "12px"
  navigation: "11px"
  panel: "18px"
  surface: "18px"
  circle: "50%"
spacing:
  tight: "4px"
  control-gap: "8px"
  item-gap: "12px"
  section-gap: "16px"
  inset: "20px"
  panel: "24px"
  surface: "28px"
components:
  button-primary:
    backgroundColor: "{colors.tint}"
    textColor: "{colors.surface}"
    typography: "{typography.button}"
    rounded: "{rounded.button}"
    padding: "10px 18px"
  button-primary-hover:
    backgroundColor: "color-mix(in srgb, #0a66dc 92%, black)"
  button-default:
    backgroundColor: "{colors.field}"
    textColor: "{colors.text}"
    typography: "{typography.button}"
    rounded: "{rounded.button}"
    padding: "10px 18px"
  input:
    backgroundColor: "{colors.field}"
    textColor: "{colors.text}"
    rounded: "{rounded.field}"
    padding: "12px 16px"
  navigation-active:
    backgroundColor: "{colors.primary-soft}"
    textColor: "{colors.primary}"
    rounded: "{rounded.navigation}"
    padding: "13px 18px"
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.surface}"
    padding: "28px"
  chip:
    backgroundColor: "{colors.field}"
    textColor: "{colors.text}"
    rounded: "{rounded.chip}"
    padding: "3px 8px"
---

# Design System: Daywheel

## Overview

Web 参考 iOS 17 的大标题、分组列表、系统蓝与紧凑分段控件。时间轮、日历、待办、身体日志和设置共用浅色与深色语义变量。电脑和手机 Web 保留相同功能。

Web 入口最后载入 `src/ios.css`，在基础布局和交互动效上定义配色、材质与断点。Windows 小窗沿用 `src/theme.css` 和桌面样式。业务规则见 `../DESIGN/DESIGN.md`。

### 实色玻璃

- `Button` 按需加载 Liquid Glass 的 `GlassLayer`。主操作、今天、本月、添加日程和部分设置操作采用 `material="tinted"`。底色由控件提供，边缘反射与按压光照由共享 WebGL 2 上下文渲染。
- 保持宿主的 `background-image` 为 `none`，否则库会跳过绘制。加载期间和 WebGL 2 不可用时，由 `::before` 显示 CSS 高光。浏览器设置减少动态效果时，控件保留状态反馈。
- 分段选中块、开关、勾选框和快捷活动用 CSS 表现同方向的高光与内阴影。日历网格、时间轮扇区和长列表保留数据色。透明模糊用于菜单、对话框、提示与手机底部导航。
- 库源码在 `src/vendor/liquid-glass/`，许可随构建发布到 `liquid-glass-LICENSE.txt`。日期滚轮的投影、弹簧与开关拖动逻辑按现有表单接口移植。

- 大区域使用白色与柔和画布色分层。
- 卡片、按钮和字段不画装饰边框。
- 日历、时间轮和统计保留有数据意义的线条。
- 使用原生 React 控件与共享组件，当前实现未使用 Fluent UI 包。

## Colors

界面操作以蓝色为主，活动配色使用用户参考图给定的 24 色，日历当天与当前时间保留独立语义色。

### Primary

- `primary` 表示导航和操作文本，`primary-soft` 用于浅色选中底。
- 实色主按钮使用 `tint` 或 `dark-tint` 并配白字。

### Secondary

- `calendar-today` 是日历当天圆标、日期选择与相关操作的蓝色。`calendar-now` 只标示当前时间线和圆点。
- `calendar-blue` 是默认日历蓝；24 色在 frontmatter 中从 `berry` 到 `warm-gray` 的顺序，严格对应 `src/lib/palette.ts` 的 `activityPalette`。
- 分类、日程与日志编辑器共用 `ColorPalette`。已有的非色板自定义颜色作为“当前颜色”追加显示，不强制替换。Google 来源颜色继续按其数据呈现。
- `danger` 用于错误和删除等操作；轻底色由危险色与当前主题区域色混合。

### Neutral

- `canvas` 承担页面背景；`surface` 承担主内容、卡片与弹层。
- `text` 承担主要文字；`muted` 用于说明、时间和次要操作。
- `field` 是字段与普通按钮底色；`hover` 是交互反馈底色。
- `unrecorded` 是未记录数据的中性灰；活动色板中的 `warm-gray` 仍是独立分类色。
- `calendar-line` 划分日历时刻与日期；`line` 用于其他数据分隔。深色主题采用对应的 `dark-*` 值，日历网格与普通数据线共用 `dark-line`。

**The Data Color Rule.** 保留活动色板的顺序与语义色用途。时间轮文字通过填充色的相对亮度自动选择深色或白色，不能固定成一种文字颜色。

## Typography

- 页面优先使用 Apple 系统字体和苹方，Windows 使用 Segoe UI 与 Microsoft YaHei。正文区域最大宽度为 1200px。
- 侧栏品牌图标使用蓝色渐变底托，账号长名称省略显示。跳至内容链接位于首个键盘焦点，聚焦时显示在侧栏上方。
- 待办页标题右侧显示全部未完成数量，完成项从“已完成”标题开始，保留原有排序、搜索和操作。
- 设置页提供八个分组的锚点导航。窄屏内横向滚动，点击后焦点落到目标分组；分组留出顶部间距。外观选择共用一块分段控件底色。
- 桌面小窗将月日与中文星期分开显示，连接状态使用独立行。设置入口至少 32px，模块页签至少 36px，快捷活动行至少 38px。短窗口圆盘随高度收紧，600px 及以上窗口可增大至 284px；列表内部继续独立滚动。

验证范围包含 Web 的 320、390、768、1024 和 1440px 宽度、两种主题，以及桌面小窗的 340×540 和 420×700。浏览器中的桌面预览用于检查渲染与交互，原生窗口的拖动、透明穿透和托盘行为需在安装后的程序中验收。



字体直接使用系统字体。页面标题、操作文字与数据标签依靠字号和字重区分；没有独立的展示字体。时间数字使用同一字体配合 `tabular-nums` 对齐。

### Hierarchy

- `headline` 对应页面标题，手机宽度下通常缩至 29px。
- `title` 对应普通二级标题；弹窗标题为 22px，设置分组标题为 19px。
- `body` 记录段落字体和行高，正文字号沿用基础样式与浏览器继承值。
- `label` 对应字段标签；说明文字通常为 12px 或 13px。
- `button` 对应普通操作；紧凑工具栏可使用 12px 或 13px。

## Layout

桌面采用固定侧栏与流式内容。侧栏宽 224px，内容区同量左偏移，顶部间距 30px，横向留白使用 `clamp(24px, 3.5vw, 56px)`。待办内容宽度上限为 900px，设置为 1050px，日历随可用宽度展开。

641px 至 1050px 使用 192px 侧栏，设置面板改为单列。640px 及以下隐藏侧栏，使用贴底的标签导航，内容横向留白 16px，并为安全区域与底部导航保留空间。日历工具栏允许换行，范围标题在窄屏单独成行，时间网格保留内部滚动。

间距以 frontmatter 的实际复用值为依据。内容区域常使用 24px 或 28px 内边距，手机按组件收紧；不能通过删除操作来压缩窄屏布局。页面保留主标题与功能信息，已移除通用页面说明、手机重复模块名、日志重复日期和额外时间轮键盘提示。时间轮主体沿用响应式网格，窄屏转单列。

## Elevation & Depth

静态卡片使用轻微轮廓和浅阴影。菜单与浮层使用更大范围的投影，对话框遮罩为 `rgb(8 8 18 / .32)`。

## Shapes

主区域采用 `surface` 圆角，设置、统计和手机主区域采用 `panel` 圆角。按钮、字段和导航使用更小的圆角。日期、颜色点与日志计数使用圆形。圆角随区域层级变化，不要求所有元素使用同一半径。

**The No-Line Rule.** 卡片、按钮和字段不加装饰描边。日历网格、数据分隔、时间轮刻度及可见焦点保留各自的线条。

## Components

### Buttons

普通按钮使用字段底色；主按钮使用蓝底。默认最小高度 44px，悬停切换底色；主按钮使用颜色混合加深。禁用态透明度为 .45，部分只读数据按钮保持原有可读性。`aria-pressed` 以浅蓝底和蓝字表达选中。

按钮按压缩至 95%，松开后用回弹曲线恢复。整行待办与日志点击区使用 98.5%，避免大块内容缩放过多。桌面主按钮、日期箭头、快捷活动和更多操作按钮悬停上移 2px。禁用按钮不触发按压或悬停位移。系统 `prefers-reduced-motion: reduce` 下保留静态状态反馈，取消位移与缩放。

### Chips

普通标记使用字段底色和紧凑圆角。日历事件色块按事件色与当前区域色混合，全天/月视图色块默认占事件色 35%，悬停为 52%；时间事件为 48%。颜色表示日历或活动归属。

### Cards / Containers

时间轮主区、日历与设置使用分组面板。待办按完成状态分组，每组仅首尾行保留外圆角，行间有内缩分隔线。

### Inputs / Fields

待办搜索与加号共用一个圆角表单底，间距为 0，子字段与按钮保持透明底，避免接缝。聚焦时由外层显示 2px 内嵌焦点线；加号的键盘焦点轮廓向内偏移 3px。

输入框、选择框和文本域使用字段底色，最小高度 46px，聚焦时切换为悬停底色。键盘焦点保留 2px 实线外轮廓与 3px 偏移。错误使用危险色反馈；占位文字沿用次要文字色。

`DateInput` 保留 `date`、`month`、`time`、`datetime-local` 原生字段、ISO 值、`required`、`min`、`max` 等约束。可视文字使用中文日期，聚焦时可直接编辑原生字段。日期保持本地日期时间语义。

日期浮层通过 portal 放入当前原生 `dialog` 或 `document.body`，再使用原生 Popover API 显示。日期模式为七列、42 个日期；月份模式为三列。支持方向键、Home、End、PageUp、PageDown 导航，Escape 关闭并恢复字段焦点。日期浮层最宽 336px，纯时间浮层最宽 246px，位置随视口调整。

日期、月份及日期时间可在月历与滚轮间切换。提醒时刻直接打开滚轮。滚轮支持拖动、轻点、滚轮滚动与键盘调节，按 Enter 或“完成”写入，取消或 Escape 丢弃滚轮草稿。日期受月份天数及字段上下限约束。秒级记录保留秒列。

### Navigation

`DateNavigation` 将时间轮日界面、时间轮历史月份和日志月度日历统一为“今天/本月、前后箭头、中文日期字段”的紧凑导航。箭头是透明圆形按钮，日期字段不再独立铺白底；日期与月份选择均复用 `DateInput`。时间轮两个视图保持标题、页签和日期栏位置一致，日志月度栏在窄屏换行以保留全部操作。

桌面侧栏以文字和图标显示模块，当前模块使用浅蓝底与蓝字。手机底部导航保持相同入口，白色底托与页面背景分离。模块内部采用圆角分段导航，选中项使用区域底色，不能仅依靠悬停进入功能。

### Time wheel and calendar

时间轮以实际时间扇区和外围日程环呈现记录，保留边界操作和数据刻度。未记录活动使用 `unrecorded`，对应 `--gray`，覆盖主轮扇区、快捷按钮、补录预览与迷你轮；独立桌面快捷入口也沿用此未记录色。缺失分类的归档活动继续使用 `warm-gray`。色块内部文字使用对应分类色占 35%、白色占 65% 的浅色版，字号为 16 个 SVG 单位，字重为 700，不加文字阴影。

快捷活动以分类色圆点和浅色底标识归属，文字使用主题正文色。保留排序手柄及保存中的完整可读性。

日历日/周视图共用时刻网格，当天以蓝色实心圆标示，当前时间使用红线和圆点。月份与日期导航沿用紧凑工具栏。此语义配色不随活动色替换。

日历时间网格由 `calendar-grid-frame` 裁切外轮廓，桌面圆角 18px、右内边距 8px，手机圆角 16px、右内边距 6px，并设置 `overflow:hidden`。内部 `calendar-grid-scroll` 不设圆角，保留原生滚动；滚动条宽高为 6px，轨道两端留 24px，避免轨道伸出圆角。

### Color palette

`ColorPalette` 的每一项是带中文色名及色值的按钮，使用 `aria-pressed` 表达当前值。选中圆点显示 2px 文字色轮廓，偏移 2px。桌面按 13 列、26px 点击区域排列；手机改为六列、44px 宽点击区域，色点增至 22px。

## Do's and Don'ts

### Do:

- **Do** 优先复用 `ios.css` 的主题变量，深色模式继续通过同一语义变量工作。
- **Do** 保留日期输入的原生约束、键盘路径与本地时间语义。
- **Do** 共用 24 色与 `ColorPalette`，保留已有自定义颜色。
- **Do** 在手机上保留桌面功能，通过换行、单列与内部滚动适配。
- **Do** 保留有数据意义的线和清晰的焦点轮廓。

### Don't:

- **Don't** 恢复旧的小圆角、带装饰边框的卡片和字段风格。
- **Don't** 将界面强调色改回紫色；活动色板中的紫色保留原义。
- **Don't** 用固定文字色覆盖所有时间轮活动色。
- **Don't** 将活动颜色、当天蓝色和当前时间红色互相替代。
- **Don't** 为静态卡片普遍添加阴影，或增加代码中不存在的动效承诺。
- **Don't** 将本 Web 规范应用到独立 Windows Widget 的外观。

### Menus and dismissible dialogs

所有 Web `select` 共用 `Select`，保留原生字段值、校验与表单提交，菜单使用自动轻关闭的 popover。菜单宽度跟随字段，适应上下可用空间，最大内容高度 320px。选项最小高度 44px，选中项使用蓝色浅底和勾选图标，支持方向键、首尾跳转、文字搜索与 Escape。分组及禁用选项保留原义。

`Dialog` 共用外部点击关闭：按下和释放均在窗口外才关闭，避免从表单内拖出时丢失草稿。保存中禁止关闭。日期和选项弹层的 Escape 只关闭当前弹层。

弹窗外壳负责圆角裁切，滚动区放在 6px 内边距以内；日期和选项菜单同样使用内层滚动，避免滚动条贴着外轮廓。热力图和统计表通过 `scroll-frame` 留出底部、右侧空间，保留横向滚动。

### Journal management

日志管理使用一块圆角列表，每行最小高度 64px，去掉打卡计数和第二排操作按钮。名称直接打开编辑器，右侧省略号菜单提供编辑、上移、下移、归档或恢复及允许时的删除。菜单点击外部或按 Escape 关闭。查看归档与完成管理位于同一工具栏。拖动入口仅在管理活跃项目时显示，以细双线代替点阵，并保留 40×44px 操作区域；支持拖动和 Alt + 上下方向键排序。日常打卡不显示拖动入口。

### Monthly journal fills

月度统计日期格用当天已记录项目的原始颜色填满；仅一项时整格使用该色，多项时从左到右按项目数量等宽均分，不按次数分配面积。无记录格保留浅灰蓝底。有颜色的日期格使用白色日期数字，不铺圆形底；不加文字阴影。保留每项次数提示与点击日期跳转；年度热力图继续按次数强度呈现。

### Quick activity controls

时间轮快捷活动区域省去标题和操作说明。按钮保留分类浅色底及名称，去掉重复色点，最小高度 48px；活动按钮右侧恢复细双线排序把手，操作区域宽 32px、高至少 44px。单击记录、长按或 Shift+Enter 补录及拖动排序保持原有交互。圆盘不显示边界把手和中心圆点，保留透明边界操作区域；扇区和圆盘外边框保留原有 1 单位细线；内部共用边界单独绘制 5 单位分割线，整条线采用时间顺序中前一色块的颜色占 35%、白色占 65% 的浅色，终点止于圆周内，不覆盖外圈边框。

### Activity typography

快捷活动按钮文字使用对应活动块的原始分类色，字重 700，桌面 16px、手机 15px，不加文字阴影。分类浅底保留。

### Compact mobile header

手机页面省去独立品牌栏，正文顶边距为 24px 加安全区。退出登录在设置页右上角提供，底部主导航保留。时间轮标题下方将视图页签与今天或本月放在同一行，前后箭头和日期字段放在下一行；日界面与历史统计共用同一网格位置。桌面沿用原来的侧栏与页头。

### Compact activity settings and period controls

设置中的时间轮活动采用紧凑分类列表：桌面两列、手机单列；类别标题同一行显示新增活动和更多菜单，活动名称直接编辑，归档或恢复收进共享 `ActionMenu`。活动行高度为 48px，去掉逐项分隔线和整排操作按钮。

年度导航由 `YearNavigation` 共用，提供今年、前后箭头和直接输入年份。输入在 Enter 或失焦后确认，支持 1 至 9999 年，界限处禁用越界箭头。API 日期年份补齐四位；周历使用数值时间遍历，避免最大年份最后一周越界。

圆角按区域层级统一：面板 24px、统计卡片 16px、常规控件 14px、菜单 20px；日期圆点和圆形按钮保留原有语义。统计卡片移除装饰描边，日均说明缩为“日均仅计有活动的 N 天”，原有分母及计算不变。活动排序还支持 Alt 加方向键；圆盘边界继续只保留透明拖动区域。

### Journal and chart alignment

桌面宽度从 1024px 起，身体日志的打卡与管理列表使用双列，窄屏保持单列。已记录的计数圆点及周历记录点使用主题强调蓝色。

历史月历悬停背景使用页面底色，空环改用线条色，避免与背景融合。今年按钮使用字段浅底，与白色卡片分开。热力图行标题和色标在水平滚动区域内固定在左侧，日期格与月份可滚动。

时间轮文字通过实际 SVG 字形包围盒测量，在角边方向平衡文字矩形的两侧留白，并补偿字体基线；径向位置同时参考圆弧留白，整圆文字放在中心。


### Micro interactions

正常模式增加可见的动态反馈。CSS 负责按钮、菜单和状态图标，Web Animations API 负责导航底片与方向切换，不引入动画依赖。`MotionNav` 仅移动选中底片，按钮和链接的点击区域始终留在原位；变更尺寸后重新测量，快速切换覆盖前一次动画。

| 交互 | Trigger 触发 | Rules 规则 | Feedback 反馈 | Loops & modes 循环与模式 |
|---|---|---|---|---|
| 按钮 | 鼠标、触摸或键盘激活 | 原有操作立即执行，禁用状态不响应 | 90ms 按压，150–180ms 回弹，常用图标按钮悬停上移 | 每次激活一次；触屏不依赖悬停 |
| 主导航与分段导航 | 点击模块、页签或日历视图 | 保留路由、焦点和表单状态 | 选中底片在 300ms 内移动，手机主导航图标轻弹 | 连续切换更新到最新目标；窗口变化重新对齐 |
| 页面与日历切换 | 更换模块、内部页签、日周月或日期 | 不等待动画，不重新挂载页面容器 | 新内容按导航次序从左右 20px 淡入，桌面 280ms；触屏 10px、200ms | 首次加载不播放通用入场；查询刷新不重复播放 |
| 对话框 | 打开编辑器，取消、Escape 或点外部 | 保留保存锁与原生模态焦点；退出时保持焦点在弹窗 | 打开轻微上移并放大，关闭缩小淡出，遮罩独立淡变 | 进入 260ms，退出 140ms；关闭完成后恢复触发控件焦点 |
| 日期、选择与操作菜单 | 打开、选项提交、Escape 或轻关闭 | 保留原生 popover 关闭与键盘行为 | 外壳淡变，内部 6px 位移与轻微缩放；退出更快 | CSS 离散过渡保留退出帧；不改变定位用的外壳尺寸 |
| 待办与日志 | 标记完成或打卡返回成功 | 原有服务端结果决定最终状态 | 勾选图标回弹，日志计数按新数字重新入场 | 不乐观伪造成功；每次成功结果触发一次 |
| 操作反馈 | 请求处理中、成功、失败或收到提醒 | 原有延迟处理提示、错误和重试规则保留 | 提示短距离浮入，成功与错误继续使用状态区播报 | 处理提示延迟 250ms，避免短请求闪烁；错误不自动隐藏 |

动画主要改变 `transform`、`opacity` 及独立的 `translate`、`scale`、`rotate`。导航的几何尺寸只在状态和布局改变时测量，不逐帧修改布局。触屏缩短 CSS 动效时长，日期箭头与紧凑页签的点击区域至少 44px。系统减少动态效果时跳过 JS 动画，CSS 动画与过渡由现有全局规则关闭；运行中切换该系统选项会取消内容与底片动画，并立即完成正在退出的对话框。

这些动态规则作用于桌面浏览器与手机 Web。Windows Widget 保留原有操作模式，共用 `interactions.css` 的按钮反馈和导航底片，并以 `desktop-motion.css` 调整紧凑界面的动效。


### Windows desktop widget

桌面端读取账号设置中的 `theme`，支持 `light`、`dark`、`system`，Web 端更改后通过已有实时同步更新。断网时沿用账号缓存快照中的主题；未登录时跟随系统。两端共用 `useTheme` 处理系统配色变化。

桌面端保留半透明背景、透明度设置、点击穿透和紧凑的三个模块。背景透明度只作用于窗口画布，文字、字段和浮层保持主题本色。组件的视觉规则如下：

桌面背景从上方实色连续渐变到下方透明；底色与磨砂贡献分别沿整个高度平滑减弱，到底部均为 0。明暗主题沿用 `--bg`。透明度设置调节中间区域浓度，1 也保留底部透明。底色通过独立 SVG mask 着色，文字和图标不参与背景的透明度与滤镜。Windows 原生背景由桌面采样、CSS 模糊与渐变遮罩提供；实现与验证见 `../docs/desktop-floating-card.md`。

- 页签使用柔和底色和圆角选中面，强调色与 Web 导航一致。
- 时间轮复用 `TimeWheelSvg`，活动按钮保留业务配色，使用同样的浅色混合背景和圆角，活动文字混入主题正文色以保证浅配色可读，未记录按钮使用主题次要文字色。
- 待办列表使用 18px 圆角行、8px 行距和圆形勾选状态，新增字段为连续的圆角输入区域。
- 日志列表使用圆角行，计数圆点改为主题强调色，与 Web 日志一致。
- 登录字段使用 14px 圆角，按钮使用 16px 圆角，设置、提醒和反馈浮层使用 20px 圆角及主题面板色。
- 桌面端字号、间距和控件高度按 340×540 至 420×700 的窗口压缩，保留现有功能边界与离线行为。


### Desktop and timewheel motion

悬浮窗的模块页签通过 `MotionNav` 在选中项之间滑动底片，内容按切换方向平移进入，快速切换从当前显示位置继续。按钮保留 Web 的按压、回弹和颜色过渡；待办保存完成后勾选图标确认，日志计数按新数字重新入场。设置、补录、提醒和操作反馈使用共用的进入节奏。

Web 与悬浮窗共用的 `TimeWheelSvg` 在记录成功后用 360ms 从扇形起点逐步填入，修改已有记录时平滑调整起止角度；活动类型改变时填充色同步过渡。首次读取、换日期、拖动边界和补录预览直接显示准确几何，不延迟指针反馈。连续操作从当前已显示的角度继续，隐藏页面不播放，移除记录和卸载组件会取消对应帧。系统切换到减少动态效果时立即显示最终状态，保存与点击功能保留。

悬浮窗内所有 Web 链接经 `desktopWebUrl` 解析。本地开发连接根路径的 `localhost:8000`、`127.0.0.1:8000` 或 `[::1]:8000` 时，页面跳转改用当前前端端口，保留配置中的主机名；API 地址与会话不变。远程地址、子路径部署与打包后的同源部署使用原服务器地址。


### Flat daily timewheel dashboard (2026-12-26)

Web 日界面使用白色（深色主题沿用主题面板色）画布、紧凑中性侧栏及无玻璃材质的页签。桌面双列，活动盘与快速记录区域约 43:57；窄屏改为纵向单列，快速记录始终三列。活动按钮按原大类色浅底深字、文字居中，未记录为中性灰；排序手柄悬停或键盘聚焦时显示，保留直接拖动和长按补录。

实际活动绘制为中空圆环，10 分钟细刻度与整点长刻度分离，中央展示当天实际记录的小时、分钟。当前时刻标记位于外侧，拖动调整补录终点时仍显示红线提示；日程保留为活动圆外侧独立细环，空日程环无装饰背景。下方日程与原统计功能不变。Windows 悬浮窗保持既有圆盘和交互模式。
