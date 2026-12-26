# 后端工程

0.23.10 在 0.23.9 SOCKS5 支付通道基础上加固提交前预热与超时预算：E02/E03 在 `reserve_form()` 登记 `dispatched` 之前通过 `PaymentTransport.prepare()` -> `RotatingProxyTransport.prepare()` -> `Socks5Transport.prepare()` 校验最小剩余租约寿命（`min_ttl=20s`，E01 为 `25s`）并实际完成 TCP+SOCKS5 握手预热（遇 `ProxyError`/`ConnectError`/`ConnectTimeout` 作废坏 IP 并至多换一次新 IP），登记后直接复用全新预热隧道零建连发送 POST，预热均失败则在登记前返回可重试 `failed` 而不再误锁 `unknown`；继续保留 `Connection: close` 规避长连接空闲黑洞。代理模式 `connect` 超时统一放宽至 10 秒（直连保持 3 秒），支付单步读写 30 秒，`PaymentFlow` 总预算 80 秒（在 90 秒会话租约与 100 秒内部调用预算内，剩余超时在获全局槽后计算）。`PaymentTransport`/`PaymentFlow` 补充仅含白名单字段（`service`/`domain`/`route`/`request_id`/`error_code`/`exception_type`/`status`/`duration_ms`）的脱敏失败日志；E02/E03 按上一页 `referer` 拼接表单地址、E04 附带 `Referer` 且二维码地址匹配不区分大小写；`deploy/compose.core-build.yaml` 补齐 `school-adapter` 构建声明。POST 登记后不重放、单一提取链接及无新增依赖/迁移/API 字段/配置项不变，现有部署需重建 `school-adapter` 及受影响镜像生效，见[学校代理与小时批次采集](../docs/decisions/学校代理与小时批次采集.md)。

0.23.6 起学校与支付直连使用系统 DNS。HTTPX 按原域名连接，应用不再单独解析、筛选或固定目标 IP。显式代理仍负责解析学校域名。详见[学校连接规则](../docs/decisions/T2认证与读取.md)。

0.23.4放宽余额、历史、采集、快照及筛选受理预算，并将学校出口提高到全局10槽/后台8槽、Room查询4槽、监控直连和代理各4槽。浏览器余额仅成功根读取后冷却5秒，分钟预算及共享冷却按实际剩余时间提示；付款余额与二维码额度、Payment回查2槽和定时范围保持。0.23.5调整为同学校账号最多两路读取、B02至多一路，认证、恢复和学校写入独占；Room的B02类与history类各最多一个有效租约，可并行。激活发布及重放不覆盖较新token。无API字段、迁移、新配置或依赖变化，现有部署未升级；升级先停旧Adapter和Room后台，避免新旧混跑，规则见[查询额度与并发](../docs/decisions/查询额度间隔与并发改进方案.md)。

0.23.3将代理提取失败在Redis中共享退避5秒，防止并发等待者轮流重提；连接建立错误或407才换IP，学校5xx、读取超时与断流保留原租约。同一操作共用一次代理替换重试，外层不再叠加，直连与认证恢复、写入边界保持。无新API、迁移或配置项，见[代理复用与失败规则](../docs/decisions/学校代理与小时批次采集.md)。

0.23.2监控Scheduler按数据库时钟换算北京时间，每日23:00至次日06:00暂停新定时采集，直连和代理模式统一适用；06:00后沿原锚点合并积压，不逐条补夜间槽。手动查询、立即采集及已受理任务的原执行/重试预算保持，无API、迁移或配置变更；见[定时采集规则](../docs/decisions/学校代理与小时批次采集.md#定时采集按小时合批)。

0.23.9 起 Adapter 对 HTTP 目标改用易代理 SOCKS5（`type=3`，内置无新增依赖的 RFC 1928 传输），HTTPS 目标仍用 `type=2`；两类租约分别保存在 `school_adapter:proxy:socks5:*` 与 `school_adapter:proxy:https:*`。代理建连超时放宽至 6 秒（不超原 deadline），`PaymentTransport` 区分超时与连接失败，E02/E03 提交前先预检代理租约避免未发送即锁 `unknown`。提取链接仍为单一地址，`secret` 仍单独从环境注入，见[学校代理与小时批次采集](../docs/decisions/学校代理与小时批次采集.md)。

0.22.10低余额邮件冷却按当前监控间隔减2分钟计算，提醒创建和发送前许可共用函数；采集间隔保持原值。最近许可/发送时间、在途保护和其他发送条件保持，无API、迁移、Secret或部署配置变更，见[冷却容差规则](../docs/decisions/T5低余额与邮件.md)。

0.22.9未付款订单受理或显式恢复后自动处理最多15分钟，持久期限覆盖回查及建单/取码后续领取；到期保留原订单和占位，在途付款证据仍可提交。本人resume-check使用版本校验，活动窗口内重复请求不续期；付款后余额刷新规则不变。新增payment_0007，升级先停旧Payment后台再迁移并更新配套镜像，无Secret或容器变化，见[订单回查时限](../docs/decisions/订单自动回查时限.md)。

0.22.8总览昨日金额复用同一份合并日历史，按Room返回的上海日期范围结束日取前一天；不受14天其他缺失日期影响，0和负数保留，未知为null。OverviewSummary新增可选yesterday_estimated_amount，标明昨日估算来源；无新查询、迁移或Secret变更，见[消费合并口径](../docs/decisions/消费趋势合并监控估算.md)。

0.22.7修复缴费列表入口35秒超时提前截断45秒查询：HTTPS和私网HTTP模板为该路径设置50秒，浏览器仍等待55秒，普通API与登录预算保持；无后端业务/API字段、迁移或Secret变更，见[入口预算](../docs/decisions/缴费列表入口超时.md)。

0.22.6在付款后余额尚未受理、绑定明确失效时结束余额跟踪，订单保留已付款；临时故障和已有任务查询失败继续恢复，见[余额受理失败终结](../docs/decisions/付款后余额受理失败终结.md)。付款后独立B02、固定订单键和系统预算保持，当前按B02类排队且可与history类并行，见[付款后余额独立读取](../docs/decisions/付款后余额独立读取.md)。未发送建单拒绝与已发送未知保护保留，见[建单凭据失效与发送边界](../docs/decisions/建单凭据失效与发送边界.md)。无需迁移或Secret变更。

0.22.3将开启监控、修改有效监控间隔触发的立即采集纳入手动采集同owner预算，配置/任务/计额同事务提交，拒绝不改原状态；定期计划、关闭和无变化保存不新增计额。无需迁移或Secret变更，规则见[监控配置采集统一计额](../docs/decisions/监控配置采集统一计额.md)。

Identity将身份提交前的明确认证拒绝（含429）和恢复时的暂存404终结为failed；按数据库状态条件更新保护并发身份提交。状态查询限流、依赖故障与已提交身份的恢复仍进入原健康预算，见[登录拒绝与恢复健康](../docs/decisions/登录拒绝与恢复健康隔离.md)。

0.22.0增加学校缴费明细只读接口，Gateway→Payment→Adapter复用原权限，先核实本人active绑定，再读取D04不限渠道的已支付电费记录。精确合计与有界分页、未知数据和真实验收限制见[规则](../docs/decisions/学校缴费明细列表.md)。

0.21.1Monitoring按消费归属日汇总余额变化估算，每日首次有效减少归前一天，查询多读结束日次日后按归属过滤，Gateway在验证本人绑定后与Room日历史合并，再聚合天/周/月。学校非零金额优先；缺失或0且存在余额减少时以估算补充，公开DTO返回估算金额与日期数，失败退回学校数据。无新迁移/Secret/采集写入，见[消费趋势合并口径](../docs/decisions/消费趋势合并监控估算.md)。

0.20.3采集查询新增`meter_capture_delta`：本次止码减`previous_sample_id`对应止码，跨页与日期筛选不改变差值；缺失为null、相同为0、负差保留。原学校日差与来源字段兼容保留，无新增迁移。见[电表口径](../docs/decisions/电表读数与缴费结果确认.md)。

0.20.2补修AUD-14/AUD-07：Identity登录与撤回的未恢复错误持久保留，执行门繁忙单独跳过；5秒退避和其他任务成功不能清空60秒失败预算。规则见[后台健康手册](../docs/runbooks/后台健康与协调退出.md)，补修专项见[验收](../docs/acceptance/审计修复/Identity恢复健康补修.md)。恢复跨库水位门禁保持。

R6新增Identity本库会话接口`/auth/session`，与依赖Adapter的旧`/auth/me`分开；旧Me和登录响应保持兼容。无新增数据库迁移或Secret；协议和回退见[本地会话与学校资料](../docs/runbooks/本地会话与学校资料.md)。

0.19.7读取优化：会话每60秒条件续期、monitor GET无写一致性读、样本重复索引、Payment回查和Room三类读取各两个公平执行槽。连接池与学校预算不变；升级须monitoring_0010。实现/回退规则见[读取与有界调度](../docs/runbooks/读取与有界调度.md)，验证见[R5专项](../docs/acceptance/审计修复/R5读取与调度优化.md)。

0.19.6增加三域请求预算、支付系统来源验证、公平快照回收及冷热归档/去重，升级须七域新增迁移；[受理与保留规则](../docs/runbooks/请求预算与保留归档.md)记录参数、默认dry-run维护入口与回退限制。既有分派诊断、后台健康与三模式fatal/drain见[后台健康与协调退出](../docs/runbooks/后台健康与协调退出.md)。

0.19.1增加采集快照复用、受理配额及每60秒的小批到期清理，历史同步在本人锁内检查速率/待办/窗口配额。升级先应用`monitoring_0006`和`room_0005`，构建迁移清单已同步；不新增进程或Secret，详见[查询资源规则](../docs/decisions/查询资源受理与快照清理.md)。

0.19.0新增`python -m services.core`，一个Web服务和各领域上下文运行Gateway及六个业务域，School Adapter和邮件发送仍为独立进程。邮件入口不创建FastAPI应用；运行时读取构建生成的migration_heads.json，不加载Alembic。`ELECT_DEPLOYMENT_MODE=core`及回退/安全边界见[七容器方案](../docs/decisions/七容器核心组合.md)，下文业务规则沿用0.18.3。

后台自动认证每轮最多获取5张验证码、提交2次登录，仅在明确拒绝后换新图重试；保持总deadline、账号限流与人工修复，见[认证规则](../docs/decisions/后台认证与刷新反馈.md)。

沿用0.18.3业务规则：支付确认与建单/取码独立调度，Room控制与历史查询分开运行；正常支付/解绑每2秒安排回查，失败退避30秒，沿用原租约，见[自动更新规则](../docs/decisions/支付与解绑自动更新.md)。采集保存C02日读数；支付仍按[D04与原票据规则](../docs/decisions/电表读数与缴费结果确认.md)确认，协议2026-10-04.1与既有安全栅栏保持。

0.18.0增加已受测runtime镜像的CI固定版本/摘要发布及只依赖Docker的串行启动。镜像带版本/源提交标签，目标机发布配置无构建入口；见[运行手册](../docs/runbooks/固定镜像发布与启动.md)。第五步页面请求/数据清理和目标机容量尚未完成。

0.17.0在13容器共享生命周期上接通事务成功提交后的Outbox提示、1→2→5→10秒空闲退避、有界basic.consume和两个监控执行槽；邮件发送Worker保持独立单槽，签名/Inbox/提交后ACK、持久扫描/续租/取消不变，见[执行效率决策](../docs/decisions/Docker低资源执行效率.md)。默认仍为standalone；combined配置、升级与恢复方式见[生命周期决策](../docs/decisions/Docker低资源后台生命周期.md)。combined固定每池2+1、MySQL上限40，基础服务与OCR参数延续0.16.0，见[资源决策](../docs/decisions/Docker低资源资源参数.md)；2核2GB/50人容量仍待验收。

T0 工程/DTO/状态模型与七域初始 Alembic 迁移已完成。T1 已建立非 root Docker 镜像、八个 API 骨架、Secret 加载、UTC 连接池、脱敏日志、统一错误、live/ready、Ed25519 服务认证与 TLS 预检、Outbox/Inbox、Relay 与 Audit Worker；业务 API 在后续阶段实现。Python 固定为 3.12.10，使用 uv 管理独立依赖。

T2 后端已实现正式 httpx 学校认证、Redis 原子验证码、密文暂存/激活、持久登录恢复、应用 Cookie/CSRF、本人绑定同步与候选分页。真实学校指定账号认证、1 条本人绑定、候选第一页、退出与后台认证恢复已通过；生产前端/阶段验收见 [T2 记录](../docs/acceptance/T2验收记录.md)。设计与真实证据见 [T2 决策](../docs/decisions/T2认证与读取.md)。

T3 已接通 GET/PATCH monitor、配置/取消/代次事务、提交屏障、持久 retarget 与 Room 证明查询；Identity 登录先 prepare-update 再激活/确认，公开撤回返回持久操作，恢复器按屏障、Adapter 删除、Monitoring 确认续作。撤回清除历史密码暂存与旧 token，保留应用会话；Notification 发送前许可核对当前样本/代次/邮箱/冷却，尚无 SMTP Worker。见 [控制决策](../docs/decisions/T3监控控制基础.md)、[凭据决策](../docs/decisions/T3凭据协调与发送许可.md) 与 [增量验收](../docs/acceptance/T3凭据与许可验收记录.md)。新 head 为 identity_0003、school_0005、room_0004、monitoring_0003；现有 T2/T3 部署先重复运行 upgrade_controls 再迁移。

开发机安装 uv 后执行：

```sh
cd backend
uv sync --locked
uv run ruff check .
uv run pytest -q
uv run python -m scripts.generate_openapi --check
uv run python -m scripts.generate_protocols --check
uv run python -m scripts.schema_catalog --check
uv run python -m scripts.migrations --domain all --sql --output-dir /tmp/elect-ddl
```

配置/真实烟测/临时 MySQL 验证见 [开发说明](../docs/开发说明.md)，表结构见 [数据结构](../docs/database/README.md)。普通 pytest 不执行真实学校检查。

在仓库根目录运行 `docker build -t elect-backend:local backend`。Docker 构建默认从清华大学 PyPI 镜像安装依赖，添加 `--build-arg UV_DEFAULT_INDEX=https://pypi.org/simple` 可切回官方源，见[后端镜像构建](../docs/Docker部署配置说明.md#后端镜像构建)。BuildKit 缓存仅用于构建，不复制到生产镜像。构建不会改写宿主机的 `backend/uv.lock`。

服务使用 `python -m services.gateway` 等入口，须挂载对应运行 Secret 并配置 ELECT_PUBLIC_ORIGIN，正式编排已在 deploy/compose.yaml 交付。页面能力以当前服务端开关与状态为准。

容器检查在仓库根执行 `sh deploy/check.sh`，全新一次性集成使用 `sh deploy/test-stack.sh /absolute/new-directory elect-test-name`，包含 T2 合成上游、T3 控制及凭据/发送许可竞态检查，不调用真实学校或 SMTP。显式真实学校烟测独立执行，不进入 CI。Room 默认受理/恢复/补偿与首次同步默认初始化已接通；scripts.t3_default_smoke 验证响应丢失、迟到租约、目标失效和切换中关闭。绑定已实现幂等台账/一次 dispatch/B02 回查及默认子操作，三级筛选与本人 Binding 读取已接通；指定目标真实新增已通过 [绑定验收](../docs/acceptance/T3绑定与界面验收记录.md)。删除已接通单次 POST 方法覆盖/两次缺席/默认清空屏障与租约证明，指定同一目标真实删除通过 [删除验收](../docs/acceptance/T3删除绑定验收记录.md)。M1 已完成；真实采集/邮件/支付进入 T4/T5/T6。

T4 查询首批已接通余额/刷新、C02持久窗口/内容快照、日周月聚合和总览后端；[增量验收](../docs/acceptance/T4查询验收记录.md)记录逐寝室余额隔离与数据库故障验证。采集与前端继续接入；未知日期不补零，0.22.1起complete按金额日期覆盖判断，来源质量由估算字段说明，详见[消费趋势口径](../docs/decisions/消费趋势合并监控估算.md)。

T4采集引擎见 [增量验收](../docs/acceptance/T4采集引擎验收记录.md)。新增monitor-scheduler/monitor-worker/monitor-recovery、运行/取消/采集快照与内部指标；head为monitoring_0004。只采余额，未发送邮件，前端与阶段故障回归继续接入。

T4整体已通过 [完整验收](../docs/acceptance/T4验收记录.md)，真实本人B02/C02与一次持久采集、实际依赖/进程故障通过。下一步P6邮件事件与发送，未执行SMTP/支付。

T5 episode/slot、跨事件冷却、可释放序号与独立采集周期故障已接通，head 为 monitoring_0005；见 [事件验收](../docs/acceptance/T5事件验收记录.md)。Notification 投递继续实施，不将合成计数写入视为 SMTP 验收。

T5/P6 已完成，版本0.9.0，head 为 monitoring_0005、notification_0002。持久邮件 job、当前许可、DATA 边界、三次重试/unknown、不确定结果镜像、独立故障计数与本域邮箱密钥接通。真实本人 B02 到指定 SMTP 一次投递并由用户确认收件；见 [T5验收](../docs/acceptance/T5验收记录.md)。下一步 P7-01 支付能力/幂等台账。

0.10.0接通T6能力/幂等订单、Adapter D01及E01–E04、本人图片、持久Worker/恢复器和D02/D04安全回查。新增school_0006、payment_0002/0003。`scripts.t6_smoke`使用实际MySQL与合成学校验证一次发送、并发/未知屏障与迟到租约；精确状态映射仍为空，真实支付未验收，默认关闭。见[T6决策](../docs/decisions/T6支付与二维码.md)。

0.12.0交付T7集中回归、加密备份/隔离恢复、运行状态和模拟容量入口；证书部署/更换按用户要求跳过。完整范围与未验事项见 [T7验收](../docs/acceptance/T7验收记录.md)。

0.13.0增加显式私网HTTP部署、对应会话Cookie和安全随机UUID兼容、用户指定SMTP Secret导入及物理网卡定向出口；部署与验证范围见[本机私网部署](../docs/runbooks/本机私网部署.md)。
