# 前端 UI / UX 问题与修复清单

审查基线：当前 `frontend` 源码（`0.23.10`），结合静态全量审计与真实无头 Chromium（`320px / 375px / 768px / 1100px / 1366×600 / 1440px`）动态实测，去重并剔除静态误判后共 **56 项** 真实问题。

---

## 一、P0：白屏崩溃 / 界面直接崩坏 / 功能锁死（17 项）

### 1. 非法 `binding_id` 导致全站白屏崩溃
- **问题**：访问 `/details?binding_id=not-exist` 时，`QueryAction` 自动刷新调 `OperationController.create('/room-bindings/not-exist/balance-refresh')`，触发 UUID 正则异常；全站缺少 `ErrorBoundary`，整棵 React 树卸载变全白屏。换成合法但不存在的 UUID 且仅 1 间寝室时，不渲染切室下拉框，用户无法切回正常寝室。
- **位置**：`frontend/src/features/history/HistoryPage.jsx:13,34`、`frontend/src/features/history/QueryAction.jsx:28`、`frontend/src/api/intents.js:10`
- **改法**：`HistoryPage` 校验 `binding_id` 为有效且在列表中的 UUID（否则提示并允许/自动回退默认寝室）；`QueryAction` 给 `controller.create` 加 `try/catch`；根应用补 `ErrorBoundary`。

### 2. 登录页 `.login-card h2` 劫持所有错误块与协议弹窗标题成 30px 巨字
- **问题**：`auth.css` 晚于 `base.css` 加载，`.login-card h2`（权重 `0,1,1`）覆盖 `.status-block h2`（同权重）和弹窗头 `h2`。登录双错叠加时两个红框膨胀至 `151px` / `208px`，375px 下登录按钮被顶出首屏 `195px`；登录页打开“应用使用协议”弹窗标题也变成 `30px` 与右上 `×` 错位。
- **位置**：`frontend/src/main.jsx:6-8`、`frontend/src/styles/auth.css:15`、`frontend/src/styles/base.css:56`、`frontend/src/components/feedback/StatusBlock.jsx:5`
- **改法**：改为直接子选择器 `.login-card > h2`；`StatusBlock` 标题改用 `<p className="status-title">`（支持 `as` 覆写），并增加紧凑变体。

### 3. `.room-actions button` 跨层穿透污染充值弹窗内全部按钮
- **问题**：`Modal` 未使用 `createPortal`，从 `/rooms` 点“电费缴费”打开 `PaymentDialog` 时，`<dialog>` 挂在 `.room-actions` DOM 子树内，弹窗内主按钮、金额预设、二维码刷新、关闭 `×` 全部被缩水成 `h=34px / 11px / padding: 6px 10px`。
- **位置**：`frontend/src/features/payments/PaymentEntry.jsx:16`、`frontend/src/components/Modal.jsx:16`、`frontend/src/styles/rooms.css:16`
- **改法**：`Modal` 改用 `createPortal(..., document.body)`；`.room-actions button` 收窄作用域。

### 4. 双层弹窗按一次 `Esc` 同时关闭两层，销毁填了一半的重认证表单
- **问题**：打开“我的账户”→ 展开“重新学校认证”→ 打开“阅读应用协议”→ 按一次 `Escape`。React 合成事件 `onCancel` 沿组件树冒泡到外层 `<Modal>`，两层瞬间全关，表单输入全丢。
- **位置**：`frontend/src/components/Modal.jsx:16`
- **改法**：`onCancel`、`onKeyDown` 补 `event.stopPropagation()`；配合 Portal 并尽量把双层弹窗改为单弹窗内视图切换。

### 5. 375px 明细页余额卡：无报错默认态已文字重叠，遇 500 左列塌缩为 `0px` 拉高至 1401px
- **问题**：公共支付关闭（无报错）时，Grid 算成 `65px 220px`，`¥128.56`（宽 `139.6px`）直接压在右侧提示文案上（重叠 `1552 px²`）。叠加刷新 500 报错后左列塌成 `0px`，文字一字一行竖排，卡片拉高到 `500–1401px`。另有失效选择器 `.details-balance .actions > button` 与重复 `@media (max-width: 760px)` 互相覆盖。
- **位置**：`frontend/src/styles/dashboard.css:30-43`、`frontend/src/features/history/BalancePanel.jsx:24-41`、`frontend/src/features/payments/PaymentEntry.jsx:13-17`
- **改法**：合并媒体查询，放弃 `display: contents` 硬切两列，移动端改为“上部余额主体 + 下部时间与操作栏”上下堆叠，报错放全宽独立行。

### 6. 768px 平板端结束日期被截断（`2026/10/15` → `2026/10/1`）+ 总览大余额末位被削掉
- **问题**：断点写死 `760px`，`768px` 平板走桌面双栏侧边栏：
  - `<ArrowRight size={16} />` 错放在第二个 `.date-field-wrap` 内，30px 宽度全扣在结束日期框上，结束日期末尾数字被切掉；
  - 总览 `.balance-card` 内容净宽仅 `192px`，`¥ 123456.78` 被 `overflow: hidden` 切掉 `31.6px` 变成 `¥ 123456.7`；
  - 监控双列网格缺 `minmax(0, 1fr)`，长邮箱撑破等宽。
- **位置**：`frontend/src/features/history/DateRangePicker.jsx:29-35`、`frontend/src/styles/shell.css:28-29`、`frontend/src/styles/dashboard.css:2,6,33-34`、`frontend/src/styles/monitor.css:5`
- **改法**：`<ArrowRight>` 移出作独立兄弟节点；将平板/单栏断点放宽到 `860–960px`；所有网格列用 `minmax(0, 1fr)`；余额字号改 `clamp(28px, 5vw, 48px)`。

### 7. 协议失败点“重试”真触发原生表单校验抢焦点（全站 45 处按钮缺 `type`）
- **问题**：`StatusBlock` 操作按钮在 `<form>` 内缺 `type="button"`，点击“无法加载使用协议 → 重试”直接触发 3 个字段原生 `invalid` 校验并抢走焦点；同在表单内的 `Modal` 关闭 `×` 和 `AgreementDialog`“我已阅读”同样默认 `type="submit"`。
- **位置**：`frontend/src/components/feedback/StatusBlock.jsx:6`、`frontend/src/components/Modal.jsx:34`、`frontend/src/features/auth/AgreementDialog.jsx:25` 及全站其余 42 处非提交按钮
- **改法**：所有非提交按钮补 `type="button"`，提交按钮显式 `type="submit"`，弹窗 Portal 脱离 `<form>`。

### 8. 验证码过期未用服务端校准时钟，电脑时间偏快永久登不上
- **问题**：`useCaptcha` 用本地 `Date.now()` 对比服务端 `expires_at`，本机时间偏快时新验证码一拿到立刻过期锁死；无图时 `setInterval` 每秒空转重渲染整张表单。
- **位置**：`frontend/src/features/auth/useCaptcha.js:9,26,34-37`
- **改法**：改用 `serverNow(now)` 对比；仅在有未过期验证码时启动定时器。

### 9. 切窗口复制密码回来触发 `/auth/me` 503，直接销毁填了一半的重认证表单
- **问题**：窗口重新获焦触发 `refreshUser()`，非 401 错误把已有 `profile` 清成 `null`，正在填写的 `<LoginForm reauthenticate />` 瞬间卸载。
- **位置**：`frontend/src/features/auth/SessionProvider.jsx:63,115-124`、`frontend/src/features/auth/AccountContent.jsx:27`
- **改法**：非 401 失败保留已有 `profile` 仅标记 `profileStatus: 'unavailable'`；`focus`/`visibilitychange` 加 30 秒节流。

### 10. 账户弹窗“退出应用”做成实心蓝主按钮无确认，展开重认证后极易误点
- **问题**：“退出应用”视觉权重最高，“重新学校认证”反而用白底次按钮；展开重认证表单后无取消按钮，且底下“退出应用”最显眼。
- **位置**：`frontend/src/features/auth/AccountContent.jsx:27-30`
- **改法**：“重新学校认证”升主按钮；“退出应用”移至底部分隔区用危险次要样式并加轻确认；展开重认证时隐藏退出并补“取消”。

### 11. 删除绑定弹窗类名写错（`checkbox-label` 不存在），复选框与文字拆成两行
- **问题**：CSS 定义的是 `.checkbox-row`，写错类名导致复选框与文字断成上下两行，且“确认删除绑定”无警示色。
- **位置**：`frontend/src/features/rooms/RemoveBindingDialog.jsx:35-38`、`frontend/src/styles/base.css:48-53`
- **改法**：改 `className="checkbox-row"` 并加间距；确认删除用 `.danger` 样式，补“取消”按钮。

### 12. 30 天 / 90 天趋势图孤立数据点 0 像素完全隐形
- **问题**：`connectNulls: false` 且 `showSymbol: buckets.length <= 14`，默认 30 天内零散非空点既不连线也不画点，画布全空。
- **位置**：`frontend/src/features/history/ConsumptionTrend.jsx:32-35`
- **改法**：对孤立非空点单独设 `showSymbol: true, symbolSize: 6`；单点时 `xAxis.boundaryGap: true`。

### 13. 375px 下 ECharts Tooltip 未开 `confine`，点击首点/中点冲出屏幕左侧 60–169px
- **问题**：Tooltip 宽 `232px`，点第 1 个点向左侧冲出 `169px`（73% 内容在屏外），中点也冲出 `60px`。
- **位置**：`frontend/src/features/history/ConsumptionTrend.jsx:27`
- **改法**：`tooltip` 增加 `confine: true`。

### 14. 结束日期日历未夹紧有效区间：打开 42 天全灰、键盘锁死
- **问题**：开始日期填 `2024-01-01` 或未来日期再开结束日历，落到全禁用的月份，焦点无法进格子，需连点 22 次“上个月”。
- **位置**：`frontend/src/features/history/DateCalendar.jsx:16-25,42-52`
- **改法**：先校验 `start_date` 合法且 `<= today`，再将 `initial` 和 `focused` 严格夹紧在 `[minimum, maximum]`。

### 15. 缴费明细 429 / 503 冷却期静默吞点击，503 甚至无等待提示
- **问题**：按钮未禁用，点击后 `if (Date.now() < retryAt) return` 静默无反应，503 没有任何冷却倒计时提示。
- **位置**：`frontend/src/features/history/PaymentRecordsPanel.jsx:14,22-40`
- **改法**：按 `retryAt` 做秒级倒计时，冷却期统一禁用两按钮并展示剩余秒数。

### 16. 明细页 `?page=99` 越界纠偏劫持浏览器“返回”按钮死循环
- **问题**：自动纠偏到末页用 `push` 而非 `replace: true`，连续点浏览器返回始终弹回末页退不回上页。
- **位置**：`frontend/src/features/history/HistoryPage.jsx:28-32,45`、`frontend/src/features/history/SamplesPanel.jsx:32`
- **改法**：越界自动纠偏传 `{ replace: true }`。

### 17. `QueryAction` 报错框塞进标题栏和余额底栏，把标题挤成 60px 竖条
- **问题**：429/500 报错和 `PollingNotice` 渲染在 `.actions` 行内，375px 趋势标题栏暴增 `+197px`，768px 标题被挤成 60px 竖条。
- **位置**：`frontend/src/features/history/QueryAction.jsx:50-59`、`OverviewPage.jsx:58-60`、`ConsumptionPanel.jsx:19-20`、`BalancePanel.jsx:35-40`
- **改法**：拆离刷新按钮与反馈区，错误与暂停提示渲染在卡片独立全宽行或通过 Toast 展示。

---

## 二、P1：明显错位、交互阻塞、对比度与可访问性缺陷（23 项）

### 登录、外壳与弹窗
18. **登录表单双错割裂、协议重试空等 3.8s 无加载态、429 不倒计时、按钮静默禁用**：协议与验证码并行加载并补 loading 态；验证码错就地一行小字+重试；唯一提交反馈位且输入变化即清旧错；429 做倒计时；密码加显隐切换、验证码图可点刷、学号空格即时标红提示。
19. **打开任意弹窗按 `Enter` 直接关窗 + 拖选误关 + 背景滚动穿透 + 矮屏无滚动提示**：`Modal` 初始焦点落正文中首个输入/滚动区或 `<dialog tabIndex={-1}>`；判断 `pointerDown` 在遮罩才关；锁 `body` 滚动；协议区用 `ResizeObserver` 判免滚。
20. **侧栏“我的账户”用 `LogOut` 图标误导 + hover 爆亮主蓝 + 矮屏（`<469px`）裁切滚不到**：图标换 `ChevronRight`/`UserCog`；显式补 `.sidebar-profile:hover`；侧栏加 `overflow-y: auto`；长学号限制 2 行省略。
21. **移动端（320–375px）与 768px 壳层挤压溢出 + 详情页面包屑/回跳错**：320px 顶部导航溢 `23px`、375px 顶留 `42px` 空洞且 `.sidebar-bottom` 绝对定位压 `.topbar` 边线、768px 长房名把面包屑挤成 2–3 行竖排、`/rooms/:id` 面包屑永远显“选择与绑定”且重登回跳丢路径。改为移动端单行 Header 文档流、面包屑不换行 + `.top-room` 单行省略、`matchPath` 三级面包屑、回跳放行 `/rooms/:id`。
22. **全局降级横幅高达 143–167px 却与底色融为一体、漏状态、点“重新认证”不直达**：改为紧凑横向 warning 条，覆盖 `requires_reauth / revoked / missing / revoking`，点“重新认证”直达重认证视图，资料重试补 loading 与失败反馈，资料缺失隐藏“在校学生”。
23. **同账号重认证成功清空全站缓存，闪回 loading 并爆发 11 次重复请求（含多发 POST 刷新）**：`previous === user?.id` 时原地更新 token/profile 并按需 invalidate，不 `clear()`；`QueryRefreshProvider` 按 `user?.id` 记忆。

### 总览、明细、图表与日期筛选
24. **慢接口首屏三段跳闪（先闪假文案“所选寝室 · 独立查看”再二次重载）+ 并发双发 `/room-bindings`**：`overview` 的 `queryKey` 移出 `default_binding_id`；回退取 `overview.profile?.default_binding?.display_name`；全站统一 `useBindings({ pageSize: 100 })`。
25. **总览 3 张统计卡 375px / 768px 强行 3 列压成畸形竖条**：`<=760px` 改 2+1 格（第 3 张跨满整行）或单列；金额加 `white-space: nowrap` 与 `clamp(18px, 4.5vw, 29px)`；`查看状态` 不折断。
26. **超长寝室名在 `<select>` 尾部核心房号被下拉箭头切掉并重叠**：加大右内边距、`text-overflow: ellipsis`、`title` 全名提示，移动端取消 `max-width: 360px`。
27. **总览降级告警 `<p role="alert">` 裸排成 `16px` 正文色且文案自相矛盾**：加 `.inline-alert`（12px 警示色），`history === 'failed'` 时不渲染“正在展示已有学校历史”。
28. **余额状态重复/矛盾、跨寝室错用阈值、负余额格式 `¥ -18.50` / `¥-1.20` 无欠费危险态**：`amount == null` 不判过期、合并重复过期句；负数统一 `-¥XX.XX` 并给欠费/偏低配语义色；仅当 `bindingId === control.data?.binding_id` 传阈值并在明细页同步接入。
29. **日期选择器反直觉 + 内联日历抖动 430–442px + 双日历冲突 + 结束日历左偏 509px + 翻月抢焦点**：快捷范围点击直接 `onApply`；日历改绝对定位浮层（起止左右对齐）；统一受控文本输入/整框点击弹同一日历；翻月不抢焦点；清空开始日期不误高亮 `.in-range`。
30. **图表实测/估算无区分、月粒度丢年份带 `/01`、负值压底轴、切粒度销毁塌缩 328–398px、90 天详情拉长 2166px**：估算用不同点型/虚线+图例区分；按 `granularity` 格式化 X 轴；加 `placeholderData: keepPreviousData` 和 `containLabel: true`；负值留底余量；日粒度 tooltip 只显单日；`.chart-data ul` 限高 `280px` 滚动。
31. **双明细表 375px 横滚溢出 463px 无提示 + `<abbr>` 手机失效 + 缴费刷新失败踢回第 1 页**：`<=760px` 转紧凑卡片列表（或缩 `min-width` + 滚动渐隐阴影 + 订单号折行复制）；表头口径改可见说明行或可点气泡；`setPage(1)` 移到 `refetch()` 成功后。

### 监控、寝室绑定与充值缴费
32. **监控页 375px 校验报错滚在视口上方 `-236px` 看不见 + 校验倒序 + `aria-describedby` 乱指 + 缺范围与 23:00–06:00 夜间静默提示**：输入框下补规则与夜间静默说明（间隔加常用预设）；返回全量字段错就近展示、精准绑 `aria-describedby`、失败滚动聚焦首错；加“放弃修改”，`!dirty` 禁用保存；顶部寝室卡加“更换默认寝室”链接。
33. **监控页核心运行态与“立即采集”藏折叠区 + 异常信息重复渲染 2–3 遍**：运行概览与“立即采集”提至显性主卡，异常去重；移除常驻“读取最新运行”按钮；375px `.monitor-room` 允许 `flex-wrap: wrap`。
34. **寝室列表多房错位、重复噪音 5 遍、发 N+1 能力请求、进度卡把首屏挤空 + 切换默认弹窗报错串味**：`.room-row` 改显式 Grid；全局支付不可用提到列表顶部只显一次；操作进度卡合并折叠；拆出独立 `defaultError`。
35. **新增绑定弹窗高度猛跳 +238px、选房后确认卡掉出可视区、步骤切后焦点落回 `BODY`、双层弹窗叠套**：弹窗固定高度内滚 + 确认卡吸底；切步聚焦搜索框、高亮已选房；`.selected-candidate` 改纵向 flex 消 0px 贴死；单弹窗内切确认视图，消除双层 `<dialog>`。
36. **独立寝室页 `RoomView` 裸拼、375px 链接被拦腰撕成两段、上下余额过期状态矛盾**：改用 `PageHeading`、传 `displayName`、操作区包 `.actions`、下方补 `.card` 删重复余额、统一用 `isBalanceStale`。
37. **充值弹窗默认金额格式打架、`min_amount > 1` 开窗即报蓝字错、二维码贴左忽略 `qr_expires_at`、已停止仍提示“关闭不取消”**：默认取合法下限去 `.00`、加 `touched` 校验并补 `.form-error`；二维码居中卡片化展示大字金额与截止时间；停止态隐藏“关闭窗口不会取消订单”；加 3 步状态条和语义图标。
38. **全站 4 大区域按钮/链接 `0.0px` 贴死 + 危险操作无红警 + 确认弹窗缺“取消”**：监控版本冲突、绑定恢复、支付暂停/停止确认区统一包 `.actions`（`gap: 10px`）；`StatusBlock` 补 `.button-link` 上边距；新增 `.danger` 按钮与 `.status-warning`；绑定/解绑/切换默认确认弹窗补“取消”。

### 全站视觉与控件状态
39. **全站大面积对比度低于 WCAG AA（4.5:1）且残留 9 处绿色主题杂色**：拉深文字与交互令牌至 ≥ 4.5:1（保持浅蓝基调），9 处绿灰统一换冷蓝灰，补全绿/黄/红语义色。
40. **42 处 CSS + 2 处图表字号 `< 12px` + 触控热区偏小 + 5 处 `:hover` 失效 + 禁用/只读态缺失 + 焦点环被裁 + `aria-label` 冲突**：字号底线 `12px`、热区扩至 `40–44px`；补 `:not(:disabled):hover`、`:active`、禁用/只读与 `select[aria-invalid]` 样式；修复 `.captcha-image`/`.filter-list`/`.date-field` 焦点环裁切与压字；修复 `学号` 与 `aria-label="学校账号"` 冲突。

---

## 三、P2：体验一致性、性能与细节打磨（15 项）

41. **空账号 `sync_status='ready' && total=0` 跳过引导页 + 首行卡片错位 + `— 元`**：统一进入引导态，修正 `.overview-top > .status-block` 外边距，空金额只显 `—`。
42. **总览与明细寝室选择器分裂矛盾**：抽取统一选择器，去重复/空项，仅按 `bindingId !== default_binding_id` 判独立查看，监控卡注明目标寝室。
43. **总览“监控状态”链接零可点提示**：加链接色与右箭头（或整卡可点）。
44. **两张明细表空态/加载态/分页栏与对齐分裂**：抽统一分页组件（0 条/单页隐藏按钮、多页显 `第 X/Y 页`），数字右对齐等宽，空止码单 `—`，缴费长拉取超 3 秒提示预期。
45. **`server_time` 校准致跨日首屏双发请求**：稳定默认 `range` 初始化避免二次重刷。
46. **全站时间格式代码混用 + 午夜 `24:xx:xx` 兼容风险**：`timestampLabel` 改 `hourCycle: 'h23'` 补零输出 `YYYY-MM-DD HH:mm:ss`，替换 4 处手写 `toLocaleString`。
47. **`Toast` 全站零使用且存在 4 个 Bug**：改带 `id`/`tone` 队列 + 关闭按钮 + `popover="manual"` 盖过 `<dialog>`，接入轻量反馈。
48. **缺动态 `document.title`、切路由不回顶、移动端登录缺 `<h1>`、跳链失效**：路由变化改标题+回顶；登录主标题改 `<h1>`；初始化页补 `#main-content`；删除死代码 `FoundationPage`。
49. **`BalancePanel` 每秒全量重渲染 + `QueryAction` 切日期不清空旧错 + `PollingNotice` 无样式封装**：过期改一次性 `setTimeout`；切日期清旧错；补 `.polling-notice` 样式与恢复中态。
50. **账户弹窗信息粗糙 + 顶栏加载闪烁“尚未设置默认寝室” + `CredentialProgress` 静默吞错**：账户改 `<dl>` + 徽章并区分 loading/error；顶栏区分 loading/error/空态；`refreshUser` 返回结果状态。
51. **日期范围报错笼统且双框同标红**：按具体错因分字段精准标红提示。
52. **监控折叠区左右卡片标题不统一 + 右卡底部 450px 空白 + 换行按钮间距 24px**：统一 `.card-heading`，`align-items: start`，按钮包 `.actions`。
53. **操作进度卡完成后滞留关不掉**：终态允许手动关闭或成功收起提示 Toast。
54. **超长文本与矮屏边角**：全局 `h1-h3` 加 `overflow-wrap: anywhere`，弹性子项补 `min-width: 0`，微调 `1366×600` 登录页内边距。
55. **死样式、孤儿类与对齐毛刺清理**：清理 5 处失效 CSS 规则与 4 处孤儿类，抽离跨模块公共样式，补齐 `.filter-list button`/`.text-button` 左对齐、`.room-list-footer` flex、`.payment-amount input` 间距、`.modal-content > p` 保护与空列表不渲空 `<ul>`。

---

## 四、全站界面文案“说人话”改造（第 56 项）

- **8 处裸露英文 `error_code` + 36 位 UUID**：新增统一 `errorCodeLabel(code)` 中文映射；单号仅显前 8 位配“复制完整单号”，密码/验证码错误不吐 `requestId`。
- **去官僚腔与防御式表述**：
  - `/auth/session` 503 文案改为“暂时无法连接服务器，请检查网络或稍后重试”（仅 `FEATURE_DISABLED` 显示未开放）。
  - 邮件状态去掉“邮件服务器已接收 / 不代表最终送达或已阅读 / 失败状态不会被显示为已送达”，改直白“已发送（如未收到请检查垃圾邮件箱）/ 发送失败…”。
  - 二维码提示优先展示 `qr_expires_at`，去掉制造焦虑的“二维码有效期尚未确认”。
  - 支付停止处理与暂停恢复改直白，同时保留“不会取消学校订单、不会退款、请勿再扫旧二维码”三项事实。
  - 全站 `受理 / 原请求 / 建单 / 本人寝室 / 读取/取得 / 控制状态` 替换为自然用语，缴费入口/弹窗统一叫 `充值电费 / 生成付款码`。

---

## 五、改造必须守住的 4 条既有规则

1. 登录协议：未读点击勾选框保持不勾选，下一行红字提示“请先阅读协议”；已读仅登录成功后记入 `localStorage`，不自动勾选。
2. 异步操作：不加回“查询最新进度 / 查询认证进度 / 查询支付结果”手动按钮；刷新使用旋转图标，不加回冗余过程文字。
3. 采集明细：不加回“读数来源与质量”列；消费估算合并口径不变。
4. 支付停止处理：文案精简直白，但必须保留“不会取消学校订单、不会退款、勿再扫旧二维码”事实。
