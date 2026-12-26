## 2026-12-26 · 0.23.10 易代理支付提交前 SOCKS5 隧道预热、超时放宽与脱敏失败日志

### 已完成

- 基于线上 0.23.9 实测日志与本地 1 元易代理实测定位取码超时锁单根因：线上 `/payments/flow` 在 6640ms 失败（E01 成功后，E02 在已登记 `dispatched` 后撞上 6 秒 `ConnectTimeout` 被锁成 `unknown`）；本地用易代理实测 1 元全流程 `D01(type=2) -> E01~E04(type=3)` 1.66 秒成功取得 PNG 二维码，同时抽样观测到易代理 SOCKS5 节点长连接空闲易黑洞（因此继续保留 `Connection: close`），且新建连接存在 3–6 秒抖动与偶发 `ProxyError`。
- 支付表单提交前预检升级为真实隧道预热：E02/E03 在 `reserve_form()` 登记 `dispatched` 之前，通过 `PaymentTransport.prepare()` -> `RotatingProxyTransport.prepare()` -> `Socks5Transport.prepare()` 预先校验租约最小剩余寿命（E02/E03 `min_ttl=20s`，E01 `min_ttl=25s`）并实际完成 TCP+SOCKS5 握手预热；若预热期间遇 `ProxyError`/`ConnectError`/`ConnectTimeout`，作废坏 IP 并换新 IP 最多重试一次。`reserve_form()` 登记后 E02/E03 直接消费该全新预热隧道零建连发送 POST；若预热均失败则在登记前返回可重试 `failed`，不再误锁 `unknown`。已登记发送后仍严格不自动重放 POST。
- 放宽代理与支付链路超时预算并延后计时起点：代理模式 `connect` 超时统一放宽至 10 秒（直连保持 3 秒），支付单步读写超时放宽至 30 秒，`PaymentFlow` 总预算放宽至 80 秒（仍在 90 秒会话租约与 100 秒内部调用预算内）；剩余超时改在获取全局槽之后计算。
- 补充支付失败脱敏日志：`PaymentTransport` 与 `PaymentFlow` 仅记录白名单字段（`service`、`domain`、`route`、`request_id`、`error_code`、`exception_type`、`status`、`duration_ms`），不记录 URL、`prePayId`、Cookie、代理地址或异常原文。
- 修复表单请求与核心构建细节：E02/E03 表单地址按上一页 `referer` 拼接，E04 附带 `Referer`，二维码地址匹配不区分大小写；`deploy/compose.core-build.yaml` 补齐 `school-adapter` 构建声明。
- 前后端版本与锁文件同步至 `0.23.10`，同步 AGENTS、README、决策、部署及计划/架构文档。维持单一提取链接，无新增依赖、配置项、密钥、API 字段或数据库迁移。

### 进行中

- 无代码待改项；已准备推送 `dev` 触发 GitHub Actions CI 复验。

### 阻塞与风险

- 源码与文档同步无阻塞。现有生产部署尚未升级，需重建 `school-adapter`（及受影响镜像）后生效；旧的 `qr_status=unknown` 订单仍保留未知状态不会自动重放。易代理长连接空闲易黑洞特征继续以 `Connection: close` 规避，不跨请求保留空闲 SOCKS5 隧道。

### 下一步

- 推送 `dev` 确认 GitHub Actions CI 通过；用户随后在部署机拉取最新提交重建 `school-adapter` 及受影响镜像，验证生产取码链路并核对脱敏失败日志。

### 主要文件或模块

- `backend/services/school_adapter/infrastructure/`（`socks5.py`、`proxy.py`、`proxy_transport.py`、`payment_transport.py`、`payment_protocol.py`、`transport.py`）与 `application/payment_flow.py`；`deploy/compose.core-build.yaml`；对应单元测试、前后端版本/锁文件与代理/部署/架构文档。

### 验证

- 本地已用易代理实测 1 元全流程 `D01(type=2) -> E01~E04(type=3)`，1.66 秒成功取得 PNG 二维码，并抽样复核到 SOCKS5 节点长连接空闲易黑洞、新建连接 3–6 秒抖动与偶发 `ProxyError`（未记录任何账号、密钥、代理地址或支付链接）。
- 改造后本地经真实易代理 `type=3` 对 `cwcwx.hbue.edu.cn` 完成 3 组只读预热验证：`prepare()` 预热后模拟 50ms `reserve_form` 间隔再发起请求，`extra_dials_on_req=0`，3/3 返回 200（62–125ms）。
- 全量 `ruff check services tests` 通过（0 错误）；Windows 可运行学校代理/支付定向单元测试 114/114 通过；前后端五处版本号一致为 `0.23.10` 且 `uv lock --check --offline` 通过；完整 Linux 后端单测与前端构建交由推送 `dev` 后的 GitHub Actions CI 复验。

## 2026-12-26 · 0.23.9 易代理 HTTP 支付改走 SOCKS5 并修复建连超时与提交前误锁

### 已完成

- 排查 0.23.7/0.23.8 开启易代理后新建订单仍取码失败的根因。对照实测多个易代理节点证实：`type=1`（HTTP）与 `type=2`（HTTPS）节点对携带任意 `Content-Type` 请求头的明文 HTTP 请求均直接返回 `407 Proxy Authentication Required`（即使对 `cwcwx.hbue.edu.cn` 发只读 GET 只要带 `Content-Type` 即返回 407，不带则返回 200）；经 `CONNECT :80` 隧道发带 `Content-Type` 明文请求也会被断开。因而支付流程 E01（无 `Content-Type` GET）成功后，E02（必带 `Content-Type: application/x-www-form-urlencoded; charset=UTF-8` 的明文 POST）必然失败，并因提前登记 `dispatched` 而把订单永久锁成 `qr_status=unknown`。此外，易代理节点连接/握手常达 3–6 秒，触发原 `connect=3` 超时（影响取码及 D04 回查）；`PaymentTransport` 也将全部 `httpx.HTTPError` 笼统映射为 `SCHOOL_TIMEOUT`。
- 实测易代理公开文档 `type=3`（SOCKS5）在传输层转发明文 HTTP，不拦截 `Content-Type`，可正常通过带大 `__VIEWSTATE` 表单、Cookie、Referer 和 `Content-Type` 的 HTTP POST 及 `cwcwx.hbue.edu.cn` 读取。
- 新增无第三方依赖的 RFC 1928 异步传输 `backend/services/school_adapter/infrastructure/socks5.py`（使用远端域名解析、受单次 `connect` 超时约束、异常统一映射为 `httpx.ProxyError`/`ConnectTimeout` 并在失败时关闭流）。
- 更新 `proxy.py`、`proxy_transport.py`：HTTP 目标改提 `type=3` 并生成 `socks5://` 租约，独立存放在 `school_adapter:proxy:socks5:*` 命名空间，与 0.23.7 残留 `http` 键隔离并校验缓存租约协议前缀；HTTPS 目标继续使用 `type=2` 与 `school_adapter:proxy:https:*`。
- 更新 `payment_transport.py`、`transport.py`、`payment_flow.py`：代理模式下将 `connect` 超时由 3 秒放宽至 6 秒（仍不超过原操作 `deadline`），直连保持 3 秒；`PaymentTransport.request` 区分超时（`504 SCHOOL_TIMEOUT`）与非超时连接/代理错误（`503 SCHOOL_UNAVAILABLE`）；E02/E03 在调用 `reserve_form` 登记 `dispatched` 之前先通过 `prepare()` 确认可取得有效代理租约，代理提取失败时返回可重试 `failed` 而非锁定 `unknown`，已登记发送后仍严格不自动重放 POST。
- 前后端版本与锁文件同步至 `0.23.9`，同步公开模板注释、AGENTS、README 与架构/决策/部署文档；仓库无 `AGENT.md`。无新增依赖、配置项、密钥、API 字段或数据库迁移。

### 进行中

- 无进行中实现项。

### 阻塞与风险

- 源码与只读实测无阻塞。本轮未新建真实学校订单（D01）或提交真实支付表单（E02/E03），也未升级现有线上部署；真实易代理 SOCKS5 全流程取码需在用户更新部署后或获得单独建单授权后验证。若线上环境的 `ELECT_SCHOOL_PROXY_API_URL` 未附带 `jsonMeta=1111`，代理仍按 60 秒兜底缓存而非供应商返回的真实过期时间。

### 下一步

- 用户在部署机拉取 `dev` 最新提交并重建 `school-adapter` 镜像后，先以一笔新订单核对 E01–E04 取码与 D04 回查（建议同时确认 `ELECT_SCHOOL_PROXY_API_URL` 包含 `jsonMeta=1111`）；旧的 `qr_status=unknown` 订单仍保留未知状态不会自动重放，可按原流程取消后再发起新订单。

### 主要文件或模块

- `backend/services/school_adapter/infrastructure/socks5.py`、`proxy.py`、`proxy_transport.py`、`payment_transport.py`、`transport.py`、`application/payment_flow.py`；对应单元测试、版本号、模板注释与代理决策文档。

### 验证

- Windows Python 3.12.10 定向单元测试 143 项通过（覆盖全部 `test_school_*.py`、`test_payment_polling_roles.py`、`test_payment_check_window_rules.py`，含新增 `test_school_proxy_socks5.py`）；`test_payment_records`/`test_payment_history` 因本机 Windows venv 缺少 `tzdata` 未在本机收集。
- 使用正式 `ProxyPool`、`RotatingProxyTransport`、`Socks5Transport`、`PaymentTransport` 与 `SchoolTransport` 对真实易代理执行严格只读验证：`type=3` 访问 `http://cwcwx.hbue.edu.cn/zhifu/payAccept.aspx`（含携带 `Content-Type` 复用租约）均返回 200（0.30–0.55 秒），`type=3` 向 `http://httpbin.org/post` 发送 8KB `__VIEWSTATE` 表单 + `Content-Type` + `Cookie` + `Referer` 返回 200 且回显完整，`type=2` 访问 `https://sdgl.hbue.edu.cn/api/getInfo` 返回 200（0.61 秒）；4 个抽样 `type=3` 节点访问 `cwcwx` 全部返回 200（0.28–1.37 秒）；`auth.txt` 经 `type=2` 只读登录、B02 与 D04 查询通过。未创建任何订单、未提交学校支付表单、未记录或输出任何密钥/账号/代理 IP。
- 0.23.9 首次 `dev` CI（run 51916152555）因 `test_school_proxy_socks5.py` 中对单调时钟剩余 `connect` 超时做了精确 `== 6` 断言而在 Linux 纳秒精度时钟下失败（其余 530 项后端用例与前端构建均通过）；已改为 `pytest.approx(6, abs=0.5)` 并在本机复跑定向单测与 Ruff 通过，重推 `dev` 复验 CI。
- Ruff 检查、uv 离线锁检查、前后端版本对齐、模板仅注释变更与 `git diff --check` 通过。

## 2026-12-21 · 0.23.8 后端 Docker 构建默认使用清华 PyPI 镜像

### 已完成

- 修复直接切换 UV_DEFAULT_INDEX 后 uv sync --locked 拒绝安装的问题。backend/Dockerfile 在构建副本中同步替换索引与包地址，测试阶段沿用同一副本。默认清华源，构建参数可切回官方源。前后端版本已对齐，依赖版本、哈希、运行配置和迁移保持不变。

### 验证

- 在本机 WSL Docker 构建清华源 runtime、test 及官方源 dependencies，通过两种配置安装的 44 个运行依赖版本一致。测试镜像在禁网下执行 uv lock --check --offline 通过，共解析 67 个包。未执行全量业务测试。

### 进行中、风险与下一步

- 本地构建无阻塞，未升级现有部署。镜像站不可用时可通过 UV_DEFAULT_INDEX 切回官方源。下一步在 Debian 备份并收起此前的手动换源修改，快进 dev 后用原参数重建镜像。

## 2026-12-21 · 0.23.7 按学校请求协议选取易代理

### 已完成

- 原实现用同一条短期代理租约处理 HTTPS 学校 API 和 HTTP 支付页。按用户确认的类型，Adapter 对每一跳按学校目标协议提取 HTTP（type=1）或 HTTPS（type=2）代理。保留当前单一提取地址及独立密钥，设置 type 和 secret 后保留其余参数。
- 两个协议分别按需提取，Redis 租约、提取锁、失效和失败退避互相独立。旧共用键自然到期。保留总时限、一次换 IP 重试及已登记支付表单不重放。主要改动在 common/business.py、school_adapter/infrastructure/proxy.py 和 proxy_transport.py，已同步版本、公开模板注释和相关文档。无新增密钥、配置、依赖、API 或迁移。

### 验证

- Windows Python 3.12.10 下代理提取、失败退避、读取重试预算和传输 4 组共 63 项通过。模拟 HTTP→HTTPS 跳转后再访问 HTTP，仅按 1、2 各提取一次，原 HTTP 代理可复用。HTTP 提取失败时 HTTPS 租约仍可用。首次 Ruff 报一处测试行过长，换行后该定向用例和 Ruff 复查通过。uv 离线锁检查、前后端版本对齐、两份配置模板仅注释变化及 git diff --check 通过。

### 进行中、风险与下一步

- 源码交付无阻塞。用户截图显示订单回查与取码分别返回 SCHOOL_TIMEOUT，支付表单处在结果未知状态，无法单凭该码判定供应商代理类型是唯一原因。本次未连接真实供应商、学校或部署，未再次建单，未操作存量订单。
- 后续如升级，使用配套 Adapter 镜像，先以不携带票据的只读请求核对 HTTP 支付站和 HTTPS 学校站的代理连通性。已有 unknown 表单继续按原单核对，不自动重放。

## 2026-12-21 · 0.23.6 学校直连改用系统域名解析

### 已完成与验证

- 用户要求删除学校请求前的手动 DNS 解析、公网 IP 判断、Google DoH 查询和固定 IP 连接。本机取码曾在额外解析阶段失败，实际部署未确认同因。本次调整限于 School Adapter 的普通请求和支付请求，保留逐跳目标限制、HTTPS 证书校验、显式代理及支付写入不重放。
- 删除原解析器，普通与支付直连均交由 HTTPX 按原域名连接。移除测试和冒烟脚本中的解析开关，更新版本、锁文件、认证与支付决策及架构说明。无新依赖、配置、API 或迁移。
- Windows Python 3.12.10 定向离线检查 21 项通过，覆盖原域名与 Cookie、重定向、共享冷却和代理行为。变更 Python 文件 Ruff、uv 离线锁文件检查及 git diff --check 通过。

### 进行中、风险与下一步

- 本步无阻塞。直连信任系统解析结果，应用不再额外排除内网地址。未再次建单或操作部署。
- 下一步按用户补充的供应商规则，针对学校 HTTP 和 HTTPS 请求分别选择代理类型，隔离租约和提取退避，并核对支付表单不重放。

## 2026-12-21 · 支付二维码 SCHOOL_UNAVAILABLE 本机排查

### 已完成与验证

- 按用户要求以 dev 的 961ac3a 源码在 Windows 本机测试。本人认证、唯一寝室绑定查询成功，建单前近两天 D04 待支付筛选返回 0 条。该结果仅表示此筛选下无可见记录。
- 经用户明确授权，对唯一绑定寝室执行一次 1 元 D01，HTTP 200 并取得支付链接。E01 首次在发往学校之前失败。系统 DNS 返回 `198.18.0.0/15` 虚拟地址，直连解析器改查 `dns.google/resolve` 时发生 ReadTimeout，映射为 `SCHOOL_UNAVAILABLE`。不带票据的受理页检查也出现过相同错误。
- 仅在测试进程内用阿里公共 DNS 的 HTTPS 查询核对支付域名，与此前 Google 成功查询的公网地址一致。使用校验结果继续同一订单，E01、E02、E03、E04 均为 HTTP 200，133 × 133 PNG 在内存解码确认为微信支付码。两次表单各发送一次，未扫码、未付款，学校可能保留未付订单。未保存账号、票据或二维码到测试记录。
- 复用 SchoolOrders.send、PaymentFlow.advance 和正式 HTTP 客户端，单进程测试以本地一次性发送标记和内存状态替代服务端持久台账。模拟取码通过，另验证解析超时和学校 HTTP 503 都映射为 `SCHOOL_UNAVAILABLE`，前者向学校发送 0 次请求，学校响应读取超时映射为 `SCHOOL_TIMEOUT`。

### 进行中、风险与下一步

- 本次诊断完成，无测试阻塞。未改业务代码或部署，未验证运行环境与本机是否同因。直连模式遇到虚拟地址时仍依赖单个外部解析服务。启用项目学校代理时由代理解析，路径不同。
- 如需修复，下一步验证在既有请求总时限内为虚拟地址解析加入备用 HTTPS 解析服务，保留公网校验、固定连接地址和支付写入不重放。
- 主要模块为 `backend/services/school_adapter/` 下的 `infrastructure/dns.py`、`infrastructure/payment_transport.py`、`application/payment_orders.py` 和 `application/payment_flow.py`。

## 2026-11-11 · 0.23.5 同账号读取并行实施

### 已完成

- 用户明确“开始修改”，按已推送的并行方案实施；起始dev工作区干净，HEAD为45936dc。计划同账号最多两路学校读取、B02至多一路，认证和学校写独占；Room允许B02与历史两类同时领取。
- 改造原因与范围：原SchoolSessions整段账号锁及Room统一IDLE共同阻挡同用户不同读取；本轮仅分离读取许可/认证恢复及分类领取，保留B02观测顺序、付款独立读取、原deadline/重试/租约和资源池。
- 已实现SharedStore账号读取许可：Redis一次Lua原子登记总读2/B02为1，B02等待不占总读槽；独占先阻新读再等已有读排空，排空期间超时/取消/缓存故障仍按持有者释放原门。沿用110秒租约，不新增配置或通用协调框架。
- SchoolSessions普通读取走共享许可，缓存缺失或首次token失效退出读许可后独占恢复并复查缓存，重入读取时取得当前token；终次失效仅在凭据和失败token仍匹配时清理。B02成功/失败observer保持许可内，原最多两次业务发送、单Deadline及一次代理替换预算不变。显式激活与token发布共用独占，已有同版本缓存时重放复用，清理后的激活回执仍可重放。
- Room候选预筛和偏好行锁内复核使用同一分类条件，B02类与历史类各持一个有效租约，可并行。保留32候选游标、SKIP LOCKED、stop、历史epoch/续租与付款独立根任务；原Room四槽、监控四槽、Payment两槽及2+1池不变。
- 最后定向审查发现解绑回查的直接B02调用遗漏余额分类，已补balance=True；真实Redis确认其等待read_bound时，另一槽C02仍可执行。已搜索所有B02调用点，保持查询原始返回值及解绑台账语义。
- 同步0.23.5前后端版本、锁文件、README/AGENTS、契约、架构/计划、并发决策和相关运维规则；无AGENT.md。无API字段、迁移、依赖、配置、容器或部署变更。SchoolSessions的read_attempts超过60行已评估：分支对应不同许可阶段与重试/observer出口，保留就近处理，未机械拆分helper。

### 进行中

- 无实现进行中项；源码、文档与定向验证已完成，按开发分支流程提交推送dev。现有部署未升级。

### 阻塞与风险

- 无实现阻塞。真实学校同token并发行为尚未核对；新旧Adapter/Room后台不得混跑，本轮不升级部署，不调用真实学校/供应商或其他外部业务副作用。
- Windows venv缺少Asia/Shanghai时区数据且既有测试含Linux绝对路径假设，子任务本机收集/后台检查失败不作功能证据；最终定向检查统一在WSL现有Python3.12.10测试镜像执行。首次临时容器因WSL会话结束收到SIGTERM，保持WSL会话后重新启动一次性环境并完成全部检查，未改项目依赖。

### 下一步

- 核对0.23.5推送触发的快速CI/check结果；本轮不合并main或升级运行环境。学校同token真实两路读取的结果与合成检查分开记录。

### 主要文件或模块

- Adapter SharedStore/SchoolSessions/Authentication/RemovalWrites及B02观测说明；Room read_claims/history_jobs；对应既有和新增定向检查、版本及查询并发规则文档。

### 验证

- 一次性MySQL8.4.6、internal网络、无业务Secret/原卷：分类领取/付款后新鲜读取/历史执行共18 passed（33.28秒）；Adapter许可/会话/激活/代理单测、真实MySQL余额观测、登录429恢复健康与建单凭据边界共60 passed（33.40秒）。共78项定向检查通过，未重复全量或浏览器检查。
- 同一internal网络内的真实Redis跨实例Lua检查通过：两路读进入、第三路等待、B02至多一路且等待不占总槽、独占阻新读并排空、释放后集合和门归零；两个SchoolSessions实例同token同时失效仅一次认证、共四次业务发送并正常结束。补修后另以真实Redis验证解绑B02等待read_bound、C02另一槽并行及observer仍在B02许可内。
- 修改Python文件Ruff、uv lock --check及git diff --check通过；32份改动文件UTF-8严格解码/替换字符与Python语法、38个变更Markdown文件链接及五处0.23.5版本字段核对通过。上述学校响应均为合成，没有真实学校/供应商、绑定写、建单/支付、SMTP或部署操作。

## 2026-11-11 · 同账号读取并行方案评估

### 已完成

- 按用户引用读取上一轮查询429聊天，确认0.23.4只扩大跨账号并发；本轮按“看看怎么优化同账号串行”及“应该可以改为并行的”核对源码并细化方案。起始dev工作区干净，HEAD为35ef69c。
- 两项只读子任务分别核对Adapter会话/共享锁及Room领取/余额顺序。确认普通读取用独立HTTP client与Bearer token，具有并行基础；当前Adapter整段账号锁与Room统一IDLE均阻挡同用户不同查询。
- 方案收敛为Adapter同账号总读取2、B02至多1，认证/token恢复/学校写独占；使用Redis原子许可和原账号门，保持账号许可在全局槽之前。Room将B02类（绑定同步/余额刷新）与历史类分开领取，两类可同时持有效租约，现有四槽不再扩大。
- 明确B02观测序号在响应后分配，不能仅依赖现有序号允许B02完全并行；保留B02到成功/失败observer的顺序、付款后独立根读取和旧结果拒绝。历史窗口范围可重叠，首批仍按owner串行，不更改历史写入口或增加取消能力。
- 细化并发token失效单飞、迟到失败不得清除新token，以及原已存在的同版本激活/重放覆盖缓存路径；拆为Redis许可、查询恢复、激活发布、Room分类领取及集成五个可核对小步。具体源码与验证点已补入既有决策并同步文档索引。
- 检查README、AGENTS、后端README与现行契约：本轮仅方案，不改变0.23.4业务规则，因此保留其当前串行说明；无AGENT.md。无业务代码、版本、API、迁移、依赖、配置或部署变更。

### 进行中

- 无代码实现进行中项；并行方案评估完成，同账号仍按0.23.4串行执行。

### 阻塞与风险

- 无源码评估阻塞。学校真实同token并行行为、限流阈值及本轮吞吐收益尚未验证；未读取运行日志或业务数据库，不能量化现场等待改善。
- 实施时须配套Adapter许可与Room分类领取，否则单改一层仍可能串行。新旧Adapter/Room后台不能混跑两种协调规则；本轮不升级现有部署。

### 下一步

- 下一实现小步为SharedStore账号总读取2/B02为1的Redis原子许可与独占排空，并用一次性Redis定向检查跨实例共享、两路进入、B02等待不占槽及释放；随后按决策中的独立小步接入SchoolSessions。

### 主要文件或模块

- 本轮变更仅docs/decisions/查询额度间隔与并发改进方案.md、docs/README.md、PROJECT_PROGRESS.md；分析涉及Adapter会话/认证/Redis许可及B02观测、Room读取领取/历史提交/付款后余额规则。

### 验证

- 已完成两项只读源码交叉核对与关键调用点检查；三份文档差异、UTF-8严格解码/替换字符检查、决策中20个相对文件链接及git diff --check均通过。未运行业务测试、浏览器、学校/供应商请求、绑定、建单、支付、SMTP或部署操作，不将方案评估记为并行功能或真实容量验收。

## 2026-11-11 · 0.23.4 查询额度、间隔与并发快速调整

### 已完成

- 按用户“开始快速修改”实施第一批查询限制调整；起始dev工作区干净，HEAD为8ebe2f6。浏览器余额提高到30次/分钟、600次/滚动24小时、32待办；只对最近成功根读取施加5秒冷却，按数据库时钟返回实际剩余秒数，失败及合并别名不延长成功冷却。
- 历史同步提高到20/120/32、4个未完成sync及128个待处理窗口；手动与配置立即采集共用20/240/32，配置事务、原键重放、合并计额及拒绝无残留保持。快照提高到每分钟30份、每用户48份，单份20,000及总成员60,000保持，超范围不再提示固定等待或自动重试。
- 学校共享槽提高到全局10/后台8；候选5次/秒、筛选10次/秒。分钟预算、余额与Redis共享冷却按实际剩余返回等待，待办/快照容量分别提示原因；前端保留服务端原文及原键退避。
- Room查询提高到四槽，监控直连/代理均四槽；Payment回查仍两槽。公共读取槽由调用点指定数量，原同owner串行领取、学校账号锁、数据库池、租约、续租及协调退出保持。
- 同步0.23.4前后端版本、锁文件、README、AGENTS、契约与相关决策/运维规则；无AGENT.md。无新API字段、迁移、配置、依赖或容器；付款后独立余额与QR的6/60/8预算、登录/认证/学校写、定时60至1440分钟、23至06时静默及小时合批保持。
- 源码提交411ca41f8d1b51f91e1234be59105233cffaaee6已推送origin/dev；[快速CI42976034948](https://github.com/ChaceQC/elect/actions/runs/42976034948)已启动，收尾时仍在运行，未宣称CI成功。

### 进行中

- 无实现进行中项；源码与dev推送完成，快速CI正在运行。现有部署未升级，收尾仅提交本Markdown结果记录。

### 阻塞与风险

- 无实现阻塞。Windows本机Node24原生Request拒绝jsdom创建的AbortSignal，导致自动查询夹具请求未到MSW；相同隔离场景在项目指定Node22.23.2返回200。临时进程级统一原生AbortController/AbortSignal后15项定向检查通过，未修改产品、依赖或持久测试配置，临时文件已删除。
- 同账号两路只读、15分钟定时、D04跨页面退避及B02等待信息传播仍按方案另列后续；当前单账号查询互斥未放宽。现有部署未升级，本轮未读取真实Secret或执行学校/供应商、绑定、支付、SMTP操作。

### 下一步

- 核对源码411ca41的快速CI结果；下一实现任务为同账号两路只读的共享读写协调及Room领取配套，本轮不合并main或升级运行环境。

### 主要文件或模块

- backend/services/common/admission.py、read_slots.py；Room余额/历史受理与read_loop；Monitoring预算/快照/Worker；Adapter Redis槽与TTL及筛选/候选；对应既有测试/隔离探针、前端useRequestIntent、版本与规则文档。

### 验证

- 一次性MySQL8.4.6、internal网络、无业务Secret/卷：六份定向集成用例47 passed（100.15秒），覆盖余额/历史/监控配置/快照新边界、并发拒绝回滚、原键与付款来源、5秒成功根冷却、50合成账号单槽对照当前Room4/Payment2槽及原2+1池、心跳和续租。未重复全量套件，合成学校不代表真实容量。
- network none的Linux进程检查6 passed（28.85秒），覆盖core/combined/standalone在SIGTERM后Room四槽与Payment双槽停止领取、完成drain并正常退出；本机预算/控制/支付角色共11项通过，监控槽单测8 passed、Adapter共享限流单测3 passed。
- 隔离Redis实际Lua验证8个后台、2个前台及第11槽拒绝、释放归零、缓存故障保护；45秒/1.25秒学校冷却返回45秒/2秒，登录原5/60额度保持、1.25秒/0.4秒窗口剩余返回2秒/1秒。临时容器已删除，无真实网络访问。
- 前端自动查询/原键恢复共15项定向检查在上述临时测试环境修正后通过，改动文件ESLint、类型检查与生产构建通过；未运行全量浏览器检查。修改Python的Ruff、uv lock --check、48个变更文件UTF-8/替换字符与五处版本字段核对、git diff --check通过；首次WSL脚本因CRLF未启动，改用内存过滤行尾后上述隔离检查完成，未改变部署脚本。

## 2026-11-11 · 查询额度、间隔与并发排查

### 已完成

- 按用户反馈同时核对每日/分钟额度、余额冷却、快照存量、任务在途数、学校共享槽及同账号锁；起始dev工作区干净，基线a1e17bf，fetch后与origin/dev一致。
- 确认余额成功或失败后30秒固定冷却、历史24次/滚动24小时、采集快照每分钟6份及存量12份等正常使用拦截点；登录/重载自动余额与历史也消耗原预算。
- 确认学校全局5/后台4与账号锁均会等待，不能笼统称为锁忙立即429；Room同owner读取互斥、跨入口账号锁竞争及固定Retry-After进一步影响体验。D04每页放锁，未把整份45秒预算误写成持续持锁。
- 整理候选调整值：余额30/600/32及5秒成功冷却、历史20/120/32及4个sync/128窗口、采集20/240/32、快照30次/分钟及48份、学校出口10/8、Room4槽及监控4/4。同账号两路只读另列读写协调，定时15分钟候选另列迁移与小时合批规则。
- 新增方案并同步文档索引；已核查README、AGENTS和相关既有决策，本轮不改变其现行规则，无AGENT.md，无业务代码、版本、API、Secret、迁移或部署调整。

### 进行中

- 无代码实现进行中项；本轮源码诊断与建议整理完成，候选值尚未实施或验收。

### 阻塞与风险

- 无源码排查阻塞。未查询现有部署日志或业务数据库，不能把源码可达的竞争路径断言为某次现场429的唯一原因。
- 四槽/10路出口及同token两路只读尚无本轮容量或真实学校证据；现有账号锁承担认证、学校写及余额观测顺序，不能仅改锁许可数。真实学校429仍须遵守共享冷却。

### 下一步

- 首先实施余额5秒成功冷却与实际剩余Retry-After，随后按方案逐项放宽调用点预算和跨账号执行槽；同账号两路只读在独立改动中处理共享读写协调及观测顺序。

### 主要文件或模块

- 本轮仅docs/decisions/查询额度间隔与并发改进方案.md、docs/README.md、PROJECT_PROGRESS.md；分析涉及Room受理/领取、Monitoring采集/快照、Adapter锁/会话/传输及前端查询恢复。

### 验证

- 三项只读子任务交叉核对阈值、窗口、锁范围与前端触发；未运行业务测试、浏览器、学校/供应商请求、绑定、支付、SMTP或部署操作。三份变更文档的差异、相对链接、UTF-8及Git状态检查通过；git diff --check通过，纯文档排查不记为业务或容量验收。

## 2026-11-11 · 0.23.3 主分支合并

### 已完成

- 用户要求CI成功后合并main；起始dev工作区干净，dev与origin/dev同为5babf3700968f3796c8a847bfeb108a6d0bbbd75，已包含最新origin/main（e1ed75af1a95ed789307febd356c617284c05561）。
- 核对待合入7个提交与30个文件：0.23.1供应商过期时间/原样提取URL、0.23.2夜间定时静默、0.23.3共享失败退避/失效分类/重试收敛及相关测试和文档；无新API、迁移、依赖或配置项。
- 服务器main保护要求PR、严格GitHub Actions check（App ID 15368）、管理员保护及禁止强推/删除；0个额外审批要求。已有源码6b31fe4快速CI成功，仍须为本次最新PR候选等待完整五组/check。
- README、AGENTS及相关代理/定时规则已同步0.23.3，无AGENT.md；本轮合并准备仅更新进度与PR说明，不变更业务代码、版本或部署。
- [PR #16](https://github.com/ChaceQC/elect/pull/16)候选72886db1456e9be1ee94e3b0b00d4e89147b4f15的[完整CI42964943924](https://github.com/ChaceQC/elect/actions/runs/42964943924)于2026-11-11 13:41:43（Asia/Shanghai）完成；前端、后端、业务消息、兼容性、交付恢复五组及check均success，publish按普通PR设计跳过。
- 合并前重新fetch，核对源SHA、最新main祖先、CLEAN/MERGEABLE、六个必需成功结果均属于本次完整运行及服务器严格保护；13:43:24以普通merge和match-head-commit完成PR #16，合并提交905303eb07f42b7256bdbaca38153729ac11385b，未使用admin或绕过保护。
- 本地main/dev均快进到合并提交，dev同步推送origin；合并文件树与受测候选完全一致。结果记录继续按开发分支流程提交推送，不直接向main提交或推送。

### 进行中

- 无进行中项；0.23.1—0.23.3已通过本次PR完整门禁并合入main，收尾仅提交本Markdown记录。

### 阻塞与风险

- 无合并阻塞；完整门禁和受保护合并均已满足。现有部署未升级，未新增真实代理、学校、支付或SMTP操作。

### 下一步

- 后续通过既有升级入口更新0.23.3配套Adapter镜像，以指定账号只读核对代理提取次数、期限和失败恢复；监控镜像同步升级时核对夜间静默规则。本轮仅合并代码，不升级运行环境或创建发布标签。

### 主要文件或模块

- PROJECT_PROGRESS.md及dev → main PR；业务改动范围沿用0.23.1—0.23.3。

### 验证

- 起始状态、远端分支、待合入差异、服务器保护及既有快速CI只读检查通过；git diff --check通过。本轮不重复本地业务测试，完整验证由PR CI执行。
- 本次最新PR候选完整五组/check成功；合并前未有缺失、失败、取消或意外跳过的必需检查，保留严格主分支保护。合并后git diff --quiet 72886db origin/main返回0，main/dev及两个远端分支均为905303e；最终仅结果记录留在dev，纯Markdown分支push按规则不触发新CI，验证追溯上述PR候选。

## 2026-11-11 · 0.23.3 并发代理失败提取修复

### 已完成

- 用户明确开始修复；起始dev工作区干净，HEAD为710ae28，fetch后与origin/dev一致。沿用上一轮离线排查结果，不调用真实供应商或学校接口。
- 确定小范围实施方案：Redis持锁发布5秒共享提取失败状态；明确代理连接失败或407才换IP，学校5xx、已连接后的读写超时/断流交给原查询恢复；同一Deadline至多使用一次换代理重试，外层查询不再追加一轮。
- 三个子任务已完成并集成：复用原持锁发布Lua写入5秒无敏感失败标记，有效租约优先，供应商失败/超时/取消传播前记录；提取前预算耗尽、缓存异常或失锁不发布失败标记。只对ProxyError、ConnectError、ConnectTimeout及407作废租约；删除不再需要的响应流包装，学校5xx、读写故障和连接池超时保留IP。
- Deadline增加内部proxy_retry_used标志，实际安排一次安全GET/HEAD换代理时消耗，SchoolSessions外层不再叠加；直连与认证恢复、POST不重放、原到期时间、总预算和完整租约失效比较保持。真实代理持续失败或实际到期仍允许后续操作换IP，本轮不增加固定提取配额。
- 同步0.23.3前后端版本与锁文件、README、AGENTS、后端架构/实施计划、代理决策与部署说明；无AGENT.md，无新API、迁移、依赖、环境配置项或Secret变化。
- 修复提交6b31fe499cbae96117c4ce53da1291ca9e9e901a已推送origin/dev；[快速CI42963728797](https://github.com/ChaceQC/elect/actions/runs/42963728797)于2026-11-11 13:15:06（Asia/Shanghai）完成，frontend / build、backend / build与check均success。

### 进行中

- 无实现进行中项；源码、定向验证、dev推送与本次快速CI/check已完成，收尾仅提交本Markdown结果记录。

### 阻塞与风险

- 无实现阻塞；现有部署未升级，未执行真实供应商提取、学校查询、绑定、支付或SMTP。合成响应和隔离Redis验证不视为真实供应商/学校验收。

### 下一步

- 后续通过既有升级入口更新0.23.3配套Adapter镜像，再以指定账号只读验收实际提取次数、供应商期限与失败恢复；若合入main，为最新dev候选创建PR并等待完整五组/check。本轮不合并main或自动升级运行环境。

### 主要文件或模块

- School Adapter代理池、代理传输、Deadline、SchoolSessions只读重试；test_school_proxy.py、test_school_proxy_transport.py及新增test_school_proxy_backoff.py、test_school_proxy_read_budget.py；相关代理决策和版本文件。

### 验证

- Python3.12.10定向检查分组完成：代理提取/共享退避29 passed，代理传输分类27 passed，跨层预算及既有会话恢复9 passed，共65项。覆盖并发失败一次提取、5秒退避到期恢复、提取中超时/取消、失锁/旧租约保护、错误分类、POST一次发送及直连/认证恢复；未重复全量本地套件。
- WSL一次性Redis使用network none，验证容器共享其隔离网络命名空间，只有services源码只读挂载、无业务Secret或原卷。实际Redis和现有ProxyPool/RotatingProxyTransport执行四并发场景：成功、供应商持续失败、学校持续503均只提取1次（原复现分别1/4/8次），约0.104/0.103/0.114秒；供应商失败标记剩余TTL为4910毫秒，退避内后续请求不再提取。实际Lua持锁发布及旧租约不能删除新租约检查通过，脚本退出0。
- 首次临时Redis未存活到下一次WSL调用；将启动/验证/清理放入同一调用后，曾因Windows管道CRLF影响heredoc收尾导致断言已通过但脚本退出非零。归一化输入行尾后同一隔离检查完整退出0；临时容器已清理，现有业务容器未操作。
- 各子任务修改文件Ruff通过，uv lock --check及git diff --check通过；23个变更文件UTF-8/替换字符检查、五处0.23.3版本字段与完整差异核对通过。
- 本次源码6b31fe4的快速CI前后端与check成功；business、compatibility、delivery及publish按快速场景跳过，不记为完整发布/恢复或真实供应商/学校验收。推送源码后工作区干净、dev与origin/dev一致，最后仅更新本Markdown记录，按纯Markdown分支push规则不触发新CI，验证追溯上述源码提交与运行。

## 2026-11-11 · 并发查询重复提取代理排查

### 已完成

- 起始dev工作区干净，HEAD为15bf63a；fetch后与origin/dev一致。按用户“看看问题在哪”的范围检查代理共享租约、失效处理和两层学校只读重试，仅定位问题，未修改业务代码、版本或运行环境。
- 确认成功路径已有Redis NX提取锁、拿锁后二次读取及持锁发布；完整租约条件删除能保护新租约，不存在本次可复现的“成功且持续有效时仅因并发重复提取”。
- 确认失败结果没有共享退避：提取失败后立即释放锁且不记录失败状态，等待中的查询依次重新提取。学校连接/超时/断流或407/502/503/504又会立即作废当前租约，安全GET最多执行两次；SchoolSessions.read_attempts对学校不可用/超时再重试一轮，可形成最多四次传输尝试，仍受原总预算限制。
- 当前实现与既有代理决策中的失败后重提规则一致；本次发现的是失败场景的提取放大，不能将其表述为提取锁失效。学校本身503与代理故障目前共用换IP分支，存在将目标站故障放大为代理消耗的路径。
- 已核查README、AGENTS及相关代理决策：本轮无行为、API、迁移、配置或开发规范变更，只更新本排查记录；无AGENT.md。

### 进行中

- 无代码实现进行中项；本轮诊断完成，修复尚未实施。

### 阻塞与风险

- 无源码定位阻塞。截图仅精确到分钟，缺少当时学校/供应商错误类别及租约到期记录，不能确定12:06两次提取的直接触发原因，也不能排除该分钟内正常到期换IP。
- 本次仅在内存使用合成供应商与学校响应；没有读取真实密钥、调用真实提取接口或执行学校、绑定、支付、SMTP及部署操作。

### 下一步

- 后续修复首先为ProxyPool的提取失败共享短暂退避与同批失败结果，再收口SchoolSessions与代理传输的换IP重试预算，并区分目标学校服务错误与确认的代理连接故障；以同样的四请求离线场景验证提取次数，不增加真实提取消耗。

### 主要文件或模块

- backend/services/school_adapter/infrastructure/proxy.py、proxy_transport.py、transport.py、protocol.py、application/sessions.py及既有代理单元测试夹具；本轮仅PROJECT_PROGRESS.md有持久改动。

### 验证

- 使用项目Python3.12.10、既有Clock/FakeStore及httpx.MockTransport，直接执行现有ProxyPool与RotatingProxyTransport的三个四请求并发场景，无新增测试文件、无真实网络、未运行全量套件。
- 成功响应：供应商调用1次、约0.110秒；供应商持续503：调用4次、约0.343秒；学校持续503且开启安全GET代理重试：调用8次、约0.391秒。三个场景提取最大同时执行数均为1，租约时钟未推进，排除了模拟中的自然过期；后两项是合成故障复现，不代表现场实际响应为503。
- 核对SchoolSessions.read_attempts源码的两次上限及协议层retry_proxy=True，额外的外层重试放大属于静态调用链证据，未将上述8次表述为完整业务调用链上限。
- 本次只有Markdown排查记录，UTF-8及替换字符检查、git diff --check通过；按纯Markdown分支push路径规则不触发CI，不将其记为CI成功。
- 首次依赖探测误在仓库根执行，因根目录不是后端uv项目且缺少pytest失败；改至backend后确认Python3.12.10和离线依赖可用，三个复现均完成。未为此安装依赖或改动环境配置。

## 2026-11-10 · 0.23.2 监控定时采集夜间静默

### 已完成

- 起始dev工作区干净，HEAD为918609e；fetch后与origin/dev一致。核对监控Scheduler、Worker与原小时合批规则，按用户“快速，23:00至06:00不查询”要求限定新定时触发。
- 在直连/代理共用调度入口按数据库UTC时钟换算Asia/Shanghai，23:00（含）至次日06:00（不含）跳过新定时采集；06:00恢复后沿用最近逻辑槽合并积压及原锚点，不逐条补跑夜间任务。
- 手动查询、立即采集及配置触发采集保持原规则；已受理/在途任务与有限重试仍按原预算完成，不扩大至学校请求全局禁用。
- 同步0.23.2前后端版本/锁文件、README、AGENTS及后端计划/架构与定时规则。无AGENT.md，无API字段、迁移、Secret或配置项变化。
- 修复提交051395a787f0d085de9d77c8e198b7224eaa1c1b已推送origin/dev；[快速CI42842586490](https://github.com/ChaceQC/elect/actions/runs/42842586490)已启动，收尾时仍在运行，未宣称CI成功。

### 进行中

- 无实现进行中项；源码与dev推送完成，快速CI正在运行。

### 阻塞与风险

- 无实现阻塞。现有部署未升级，未执行真实学校查询、绑定、支付或邮件操作。

### 下一步

- 通过既有升级入口更新0.23.2配套镜像，核对北京时间23:00静默及06:00恢复，使运行环境采用新规则。

### 主要文件或模块

- backend/services/monitoring/scheduler.py、backend/tests/unit/test_t4_schedule.py、监控小时/配置集成用例、前后端版本/锁文件及定时规则文档。

### 验证

- `uv run --locked --no-sync pytest tests/unit/test_t4_schedule.py -q`为10 passed，覆盖上海22:59:59、23:00、次日05:59:59和06:00在直连/代理两种模式的调度边界、静默无扫描/创建及恢复逻辑槽/锚点；未重复全量本地测试。
- 四个受影响Python文件Ruff通过，`uv lock --check`、17个变更文件UTF-8/替换字符检查、五处0.23.2版本字段核对及`git diff --check`通过。
- Windows虚拟环境缺少IANA时区数据，单元验证临时以本机已有tzdata目录设置PYTHONTZPATH，未改依赖。小时合批与配置计额集成用例已适配日间时钟，避免受实际执行时间影响；本轮未运行隔离MySQL集成，不将单元检查描述为真实学校验收。
- 源码推送后工作区干净且dev与origin/dev一致；最终仅提交本Markdown结果记录，CI状态追溯上述源码提交。

## 2026-11-10 · 0.23.1 学校代理按供应商过期时间复用

### 已完成

- 起始dev工作区干净，HEAD为e1ed75a；fetch后与origin/dev一致。核对现行代理实现与用户提供的新A池提取链接，确认固定55秒租约及强制BEAPI会分别忽略供应商期限、改写EAPI套餐参数。
- 核对易代理公开协议：`data[].expire_time`为IP过期时间字符串，`jsonMeta=1111`请求包含该字段。用户提供链接一次直接GET仅返回供应商`code/info`，未取得成功租约；没有打印或保存真实请求URL、密钥、订单参数与响应原文。
- 代理入口优先解析供应商到期时间，无时区按上海时间换算UTC Unix秒；缺失/null/空字符串才从开始提取计60秒。Redis按剩余毫秒缓存，较长期限不截为一分钟，较短期限不延长，非法或已过期时间不缓存。
- 按用户明确规则原样请求配置URL，仅拼接环境密钥secret，不添加或覆盖其他参数；公开示例链接本身给出单条JSON/HTTPS及过期字段选项。同步公开占位配置与0.23.1版本、相关README/AGENTS、架构/计划/部署/决策文档。无AGENT.md，无新API、数据库迁移或配置项。
- 修复提交97f6d031ac960182f8e8095506d58be6b0d76e8b已推送origin/dev；[快速CI42772029058](https://github.com/ChaceQC/elect/actions/runs/42772029058)于2026-11-10 15:05:44（Asia/Shanghai）完成，frontend / build、backend / build与check均success。

### 进行中

- 无实现进行中项；源码、dev推送和快速CI/check已完成，收尾仅提交本Markdown验证结果记录。

### 阻塞与风险

- 无实现阻塞。真实提取未取得成功响应，期限计算使用合成供应商响应核验；现有部署未升级，未调用学校、支付或SMTP。

### 下一步

- 后续部署时按既有升级入口更新0.23.1镜像，配置供应商生成的完整API URL及独立密钥，执行指定订单/账号只读验收，核对实际过期字段与缓存时效；如合入main，为最新dev候选创建PR并等待完整五组/check。

### 主要文件或模块

- backend/services/school_adapter/infrastructure/proxy.py、backend/tests/unit/test_school_proxy.py、deploy/.env*.example、前后端版本/锁文件及学校代理规则文档。

### 验证

- Python3.12.10环境执行`uv run --locked --no-sync pytest tests/unit/test_school_proxy.py tests/unit/test_school_proxy_transport.py -q`最终34 passed。覆盖长短过期时间、上海/显式时区、缺失/null/空字符串60秒、TTL扣提取耗时、到期重新获取、无效/过期不缓存，以及URL已有参数/重复额外参数原样保留与未提供参数不补齐。
- 两个受影响Python文件Ruff通过，`uv lock --check`通过；19个变更文件UTF-8解码/替换字符检查、五处0.23.1版本字段及`git diff --check`通过。未新增依赖，不重复全量本地业务套件。
- 上述修复提交的快速CI前后端与统一check成功；business/compatibility/delivery/publish按快速场景跳过，不记为完整发布/恢复或真实代理学校验收。最后仅更新PROJECT_PROGRESS.md结果记录，按纯Markdown路径规则不触发新push CI，业务验证追溯97f6d03及上述运行。

## 2026-11-10 · 0.23.0 学校代理与小时批次采集

### 已完成

- 读取引用聊天“查明问题原因”，确认易代理短效IP约60秒、HTTPS类型使用HTTP CONNECT且部分IP连接失败；用户补充仅拼接API URL直接GET，不使用代理账号/密码。
- 核对dev工作区与学校认证/查询、独立支付页请求入口及监控持久调度；按小范围子任务完成提取缓存和小时批次，主会话集成两类学校传输与配置。
- 新增环境开关/提取API URL/密钥，固定GET拼接BEAPI/number=1/format=json/type=2，无代理用户名密码；供应商JSON字段依据公开B池文档核实，真实密钥不写入文件或输出。
- Adapter Redis共享获取时间/55秒有效租约，提取耗时计入时效，并发共享成功提取；过期、连接/断流或网关错误使租约失效并更新，只读可换一次IP重试，POST不重放，TLS/逐跳限制/学校限流保持。
- 代理模式首个到期计划带动本自然小时其他有效账号；每事务100条及真实run的Outbox小时标记续批，四个共享Worker槽，学校5/4/1/数据库池/租约预算不变。积压折叠到本小时最近逻辑槽，避免恢复后同账号被续批重复受理，原时间锚点不漂移。
- 复核并补齐原支付页确认入口的代理池注入；三种部署组合和两种隔离恢复的开关/密钥范围检查通过，恢复强制关闭并清空提取配置。
- 同步0.23.0前后端版本及锁文件、README/AGENTS和后端计划/架构/部署/决策文档；无AGENT.md，无API字段、数据库迁移或新增容器。
- 源码提交45507a5f488d705b4fe32c1cca0633fa55306ecb已推送origin/dev；对应[快速CI42752009043](https://github.com/ChaceQC/elect/actions/runs/42752009043)于2026-11-10 11:57:42（Asia/Shanghai）完成，frontend / build、backend / build与check均success。

### 进行中

- 无实现进行中项；源码、dev推送和快速CI/check已完成，收尾仅提交本次Markdown验证结果记录。

### 阻塞与风险

- 无实现阻塞；真实API密钥不写入仓库或输出，学校写入和SMTP不在本轮验证范围。
- 现有部署未升级；本轮仅交付源码和公开配置模板，真实供应商订单/学校账号经代理登录尚未验收。

### 下一步

- 后续部署时以0.23.0配套镜像配置真实代理环境变量，通过原升级入口重建Adapter与Monitoring/core，先执行指定账号只读查询验收；若合入main，按dev → main PR等待该候选完整五组/check通过。本轮不自动升级运行环境或合并main。

### 主要文件或模块

- backend/services/school_adapter/infrastructure/、backend/services/monitoring/scheduler.py与job.py、backend/services/common/business.py与runtime.py、deploy公开配置和相关规则文档。

### 验证

- 起始git status干净，当前dev为1c0ba52，已fetch origin；uv可提供项目要求的Python3.12.10。
- WSL/Docker无网络单元检查：学校代理传输/协议/DNS/支付协议/会话一轮57 passed；更新供应商异常用例及支付原页注入后，代理提取/传输/支付回查/监控槽位另一轮54 passed（范围有重叠）。提取模块最终13项通过；不重复全量本地测试。
- WSL一次性MySQL8.4专项`test_monitor_proxy_hour.py`最终6 passed：无到期/手动不启动小时批次、北京时间小时/日界与授权栅栏、106账号续批及在途合并、双Scheduler标记竞争、积压完成后不重复、非代理仅到期。仅internal网络/tmpfs新库，原业务容器未操作，测试资源已清理。
- Ruff覆盖所有受影响Python文件通过；`uv lock --check`通过。使用公开模板和合成环境值检查standalone/combined/core/restore/core-restore，普通组合仅Adapter有代理密钥，两种恢复均关闭并清空；未读取真实配置。
- 初次单元验证因pytest.raises错误放入async with失败，修正测试上下文后通过；首次恢复Compose核对缺少ops覆盖，按现有要求补入compose.ops.yaml后通过。业务范围内发现的重定向预算丢失、支付原页漏接及积压二次受理均已修复并由定向检查覆盖。
- 源码提交前38个变更文件UTF-8解码/替换字符、前后端版本/锁文件与Git差异检查通过；推送后工作区干净且dev与origin/dev一致。不以历史匿名代理访问或供应商示例作为本轮真实账号验收。
- 本次快速CI的后端基础套件429 passed、174因平台/显式条件skipped，后续实际隔离MySQL170 passed；前端规则/构建/浏览器及统一check成功。business/compatibility/delivery/publish按快速场景跳过，不记为完整发布/恢复或真实学校验收。
- 最终仅更新PROJECT_PROGRESS.md结果记录，按纯Markdown路径规则不触发新push CI；业务/配置验证追溯45507a5及上述运行。

## 2026-10-14 · 0.22.10 低余额提醒冷却容差

### 已完成

- 核对干净dev与origin/dev，起始提交40e85df；读取现行规范、总计划和后端/T5发送许可规则，确认两处冷却均使用完整监控间隔。
- 按用户要求完成提醒冷却为当前监控间隔减2分钟，alerts.cooldown与permits.authorize共用reminder_cooldown函数；采集计划及最近许可/发送、在途、次数、新鲜度和授权检查保持。
- 新增8个定向场景，实际调用提醒冷却与发送许可两条路径，覆盖60/1440分钟间隔的到期前1秒、恰好到期、原周期提前90秒、无历史及在途保护；与既有T5新鲜度测试共15项通过。
- 同步0.22.10补丁版本、T5/T3决策、后端架构/计划及受影响README、AGENTS；无AGENT.md，无API、迁移、Secret或部署配置变更。
- 修复提交a78d894c6002a0c41923429f34ec9889067388ff已推送origin/dev；对应[快速CI38509152961](https://github.com/ChaceQC/elect/actions/runs/38509152961)于2026-10-14 12:08:30（Asia/Shanghai）完成，frontend / build、backend / build与check均success，结果与该提交单独关联。

### 进行中

- 无实现进行中项；两处业务修改、定向验证、dev提交推送及快速CI/check完成，收尾仅提交本Markdown结果记录。

### 阻塞与风险

- 无实现阻塞。2分钟只处理边界偏差，异常积压仍可能被新鲜度、在途或其他发送条件阻止。
- 现有部署未升级；本轮验证使用合成数据库响应，不读取真实配置/凭据，不调用学校、支付或SMTP。

### 下一步

- 本轮dev源码交付完成；后续合入main时为包含a78d894及本记录的最新候选创建dev → main PR并通过完整五组/check门禁，再按既有部署手册升级配套镜像。本轮不合并main或升级现有运行环境。

### 主要文件或模块

- backend/services/monitoring/alerts.py、permits.py、对应定向测试、前后端版本文件、docs/decisions/T5低余额与邮件.md及相关规则文档。

### 验证

- 开始时git status干净，已fetch并确认当前dev与origin/dev一致；后端pyproject和.python-version均要求Python3.12.10，提醒间隔DTO与数据库约束为60..1440分钟。
- `cd backend`后运行`uv run pytest tests/unit/test_alert_cooldown.py tests/unit/test_t5_alerts.py`：15 passed（新增8项、既有7项）；仅内存数据库响应，无真实外发。首次因未启用异步测试插件而失败，改用项目既有asyncio.run风格后同范围通过，未增加插件或依赖。
- `uv run ruff check tests/unit/test_alert_cooldown.py services/monitoring/alerts.py services/monitoring/permits.py`全部通过；`uv lock --check`通过。Python3.12.10与五处版本字段0.22.10核对一致，17个变更文件UTF-8解码/替换字符检查及git diff --check通过。
- 本轮未重复全量本地套件；当前push快速CI的frontend / build、backend / build与check均成功，后端含既有隔离查询资源/快照清理验证。business、compatibility、delivery及publish按快速场景跳过，不记作完整验证或真实邮件验收。
- 最终仅更新PROJECT_PROGRESS.md结果记录；按当前纯Markdown路径规则不触发新push CI，业务验证追溯a78d894及上述运行。

## 2026-10-08 · 0.22.9 主分支合并

### 已完成

- 按用户要求依据docs/GitHub协作与合并流程.md准备dev → main；起始工作区干净，dev与origin/dev同为77c6ef949cbb59ca2237170129c8dc3f53dfa5f7，包含最新main（63a006efb4b73059d276d46be2acc7db8ff6468b）。
- 核对待合入的6个提交与55个文件：0.22.8昨日消费卡片与曲线一致、0.22.9订单15分钟自动处理/原单恢复，以及相关测试、契约、迁移和前次合并记录；新增payment_0007，Secret及容器数不变。
- 核对服务器main要求PR、严格GitHub Actions check（App ID 15368）、管理员保护与禁止强推/删除；dev允许直接提交推送但禁止强推/删除。已有快速CI不替代本次PR完整门禁。
- 根README、AGENTS、前后端README及相关契约/决策已与0.22.9同步，无AGENT.md；本轮合并准备只更新进度，不变更业务规则、版本或部署。
- [PR #14](https://github.com/ChaceQC/elect/pull/14)候选a612dda4855b7a159dc54feb14ef1b22f6630eae的[完整CI37753847207](https://github.com/ChaceQC/elect/actions/runs/37753847207)于2026-10-08 17:24:03（Asia/Shanghai）完成；前端、后端、业务消息、兼容、交付恢复五组及check全部success，publish按普通PR设计跳过。
- 合并前重新fetch并核对源SHA、最新main祖先、CLEAN/MERGEABLE、检查所属运行和服务器严格保护；17:28:46使用普通merge及match-head-commit完成PR #14，合并提交8186f8cf01b1e4b03947c92993a03267c2ae0bc3。
- 本地main/dev已快进到该合并提交，合并后的文件树与受测候选一致；合并结果记录按开发分支流程提交推送dev。

### 进行中

- 无进行中项；0.22.8/0.22.9已通过本次最新PR完整门禁并交付main，收尾仅提交本Markdown记录。

### 阻塞与风险

- 无合并阻塞；完整门禁与分支保护均已满足，未使用admin或绕过保护。
- 现有部署本轮不升级；payment_0007及新窗口需要后续配套部署，真实学校、支付和邮件验收边界保持。

### 下一步

- 本轮合并已完成。后续部署0.22.9时按部署手册先停旧Payment后台、执行payment_0007并更新配套镜像，再核对昨日卡片与旧订单暂停/原单恢复；本轮不创建标签或升级运行环境。

### 主要文件或模块

- PROJECT_PROGRESS.md、GitHub PR/Actions及dev/main分支；待合入业务范围见下文0.22.8/0.22.9记录。

### 验证

- git diff --check、分支状态、待合入差异、版本/迁移清单和服务器保护核对通过；真实凭据和部署配置未读取。
- 本轮不重复本地业务套件，以本次PR完整CI作为合并门禁；准备记录为纯Markdown，按既有路径规则不触发push CI，不能记为新的验证成功。
- GitHub连接器创建PR返回403；改用文档中的gh成功创建并合并，权限配置未调整。auth.txt、email_auth.txt及deploy/.env均未跟踪且受忽略规则保护，未读取内容。
- 六项必需检查均属于本次PR运行37753847207并针对a612dda；已核对合并前最新main为63a006e且是候选祖先。合并后的文件树比较、工作区和本地main同步检查通过，真实学校、支付、SMTP或部署操作未执行。
- 最终仅更新PROJECT_PROGRESS.md并推送dev；按现有路径规则不触发新的push CI，main push亦按规则不重复运行，完整验证追溯上述PR与候选。

## 2026-10-08 · 0.22.9 订单自动回查时限

### 已完成

- 核对干净dev / 066e7a0；确认未付款订单回查与原建单/二维码重试缺少总时限，学校过期/关闭没有实际确认映射。
- 按用户明确选择15分钟，先记录自动处理窗口、暂停与原订单恢复规则，再完成实现，见docs/decisions/订单自动回查时限.md。
- Payment受理/显式恢复持久保存期限，回查和建单/二维码后续领取、重启恢复及迟到任务写入共同执行期限；旧订单按原创建时间计算，到期保留状态、原任务、学校台账和未解决占位。在途付款证据仍可落库，付款后余额刷新保持原规则。
- 新增本人版本保护的resume-check接口；活动窗口重复请求不续期。页面以服务端暂停字段停止订单/二维码轮询，保留原单恢复与停止处理，重开只读；恢复响应丢失先GET原单对账，旧响应缺字段兼容。
- 同步0.22.9版本、Order可选期限/暂停字段、公开OpenAPI/前端类型、内部路由说明、payment_0007与七域迁移/结构/保留清单，以及根/子目录README、AGENTS、计划和部署说明。未发现AGENT.md，无Secret、依赖版本或容器数变化。
- 修复提交68c10de3c1af04d5e86910d80c1c13431398961a已推送origin/dev；[首次快速CI37737041099](https://github.com/ChaceQC/elect/actions/runs/37737041099)前端成功，后端暴露新增恢复接口后核心路由数量断言仍为56，实际已为57；本次补齐数量与resume-check注册断言，业务规则不变。
- 最终业务/测试候选68b8b377d91f2e36fe44cf36e9a4b3121da4a91c已推送origin/dev；[快速CI37738593031](https://github.com/ChaceQC/elect/actions/runs/37738593031)于2026-10-08 14:42:19（Asia/Shanghai）完成，frontend / build、backend / build与check均success，包含10项新增MySQL期限/恢复专项。

### 进行中

- 无实现进行中项；源码、定向验证、dev提交推送和快速CI/check均完成，收尾仅提交本Markdown验证记录及决策中的证据链接。

### 阻塞与风险

- 无实现阻塞。本机Docker Linux引擎当前未运行，实际MySQL专项由既有GitHub快速CI的隔离环境执行；不启动现有业务环境，不读取真实配置/凭据，不调用学校、支付或邮件。
- 暂停不表示学校订单取消/过期，未解决占位保留；已领取任务沿原预算结束，真实付款证据仍可落库。

### 下一步

- 本轮源码交付完成；后续上线先为dev → main执行PR完整门禁，再按部署手册停旧Payment后台、执行payment_0007并升级配套镜像，核对旧未付款订单已暂停及原单恢复入口。当前未合入main或升级部署。

### 主要文件或模块

- backend/services/payment/、backend/services/gateway/payment_api.py、frontend/src/features/payments/、公开契约与Payment迁移、相关定向验证。

### 验证

- uv/Python3.12.10使用临时tzdata环境执行期限规则与公开/内部/数据库契约，13 passed（3.89秒）；变更Python Ruff、五类契约/结构/迁移/保留生成一致性与前端类型/定向ESLint通过。
- Node22.23.2执行既有支付组件文件，5 passed（4.04秒）。本机Node24首次5项失败，定向诊断确认为原生fetch拒绝jsdom的AbortSignal；移除临时诊断后改用项目固定Node版本全部通过，无生产代码或测试环境配置绕过。
- 浏览器首轮新暂停/恢复与既有长等待/隐藏/付款后余额行为共3 passed（17.7秒）。随后将视口高度与参考统一为1000，用Node22.23.2/Edge对1440和375宽度执行新流程2 passed（19.2秒），核对同视口参考的弹窗宽度、浅蓝样式和内容可读性，无横向溢出。
- 本机contract:check入口因Windows无法直接spawn npx失败，等价openapi-typescript --check通过；固定Linux入口由CI再次验证。未更改无关工具脚本。
- git diff --check及47个变更文件UTF-8解码通过；fetch后dev与origin/dev一致。新增MySQL专项纳入现有隔离查询CI，未在本机启动Docker或执行真实学校/支付/邮件操作。
- 首次CI后端离线检查为1 failed、391 passed、168 skipped；唯一失败为test_every_core_endpoint_is_registered的旧数量断言，MySQL专项尚未进入，不能将跳过记作通过。前端固定容器检查已成功；首次check失败，不作为交付通过证据。
- 核心路由补正的Ruff与单项注册检查通过（1 passed，1.45秒）；只更新该测试及进度记录，README、AGENTS和业务契约无需再次改变。
- 第二轮CI后端离线392 passed、168 skipped（74.39秒），随后一次性MySQL查询/状态/迁移专项164 passed（120.03秒），包含本轮新增10项期限/恢复检查；学校/Room调用均为合成，旧库升级与新库迁移实际执行成功。
- 第二轮固定Node前端16个单元/组件文件共67 passed，浏览器56 passed（45.6秒），包含新增桌面/手机暂停恢复及旧字段兼容；类型、lint、契约、生产构建和check均通过。business/compatibility/delivery及publish按quick规则skipped，不视为完整CI、真实学校验收或发布。
- 最终仅补充Markdown证据；按现有路径规则不触发新push CI，业务/测试验证追溯68b8b37与上述成功运行。现有部署、业务数据和Secret保持，本轮没有真实学校、支付或邮件调用。

## 2026-10-08 · 0.22.8 昨日消费与曲线一致

### 已完成

- 确认干净dev / b0e97df与origin/dev一致；定位总览网关将yesterday_amount固定置空，导致昨日曲线已有金额但卡片仍显示未取得。
- 按用户要求，昨日卡片改为读取同一份学校历史与监控估算合并后的日金额，并单独标记昨日估算来源；0金额保持有效，其他日期缺失不阻断昨日展示。
- 同步OverviewSummary可选yesterday_estimated_amount、公开OpenAPI/前端类型、0.22.8版本及根/子目录README、AGENTS、设计/计划/合并决策；无AGENT.md，无迁移、内部协议或依赖版本变更。
- 完成后端33项定向/公开契约检查、桌面与手机2项页面回归、前端类型/定向ESLint、变更Python的Ruff及契约一致性检查。
- 修复提交dcd8985deee6be058b2e343ac53341404d0aa5f2已推送origin/dev；[快速CI37731461395](https://github.com/ChaceQC/elect/actions/runs/37731461395)于2026-10-08 13:22:33（Asia/Shanghai）完成，frontend / build、backend / build及check均success。

### 进行中

- 无实现进行中项；本轮修复、本地定向验证、dev提交推送和快速CI/check已完成，收尾仅提交本Markdown验证记录。

### 阻塞与风险

- 无实现阻塞。现有部署未升级，本轮不读取真实凭据或配置，不调用学校、支付或邮件；估算来源保持可见，不宣称学校结算或完整日精度。

### 下一步

- 本轮源码修复与dev交付完成；后续发布任务先为dev → main执行PR完整门禁，再按本机私网部署手册升级elect-local并核对昨日卡片与同日曲线。当前未合入main或升级部署。

### 主要文件或模块

- backend/services/gateway/consumption.py、query_api.py、backend/services/room/dto.py、frontend/src/features/history/OverviewPage.jsx，以及公开契约、合并口径文档和定向回归。

### 验证

- uv/Python3.12.10定向执行tests/unit/test_consumption_merge.py与tests/contract/test_public_contract.py，33 passed（4.64秒）；覆盖实际总览组装、学校金额替换估算、学校0补估算、估算0、学校0/负数、昨日未知和缺桶不借邻日、范围不完整仍显示昨日。
- 本机Windows首次收集因缺少IANA时区库而未执行测试；使用uv run --locked --with tzdata临时环境后通过，未修改项目依赖。Ruff首次提示新断言超过100列，折行后全部通过。
- 本机Node24.13.0与Edge执行overview-yesterday.spec.js，1440px/375px共2 passed（24.8秒），包含生产构建；覆盖估算、学校金额、估算0、学校0和未知切换，且无横向溢出。已核对两种宽度截图与同宽参考的卡片布局；截图为合成响应，页面其他接口的未登记404不代表真实服务故障。
- 前端typecheck、变更文件ESLint、变更Python的Ruff、OpenAPI/内部协议--check、openapi-typescript --check均通过；未重复本地全量业务/容器套件，固定容器验证结果见下文CI记录。
- git diff --check、版本/文档及生成差异检查通过；fetch后dev与origin/dev一致，工作区仅本轮源码、测试、契约和文档。未读取真实凭据/配置或执行部署。
- GitHub快速CI针对dcd8985运行前后端固定容器检查并通过check；business、compatibility、delivery及publish按quick规则skipped，不计作完整验证或发布。收尾仅更新PROJECT_PROGRESS.md，按现有路径规则不触发新CI，业务/测试验证追溯上述修复提交。

## 2026-10-08 · 0.22.7 六项审查修复合入 main

### 已完成

- 按用户要求依据docs/GitHub协作与合并流程.md准备dev → main；起始工作区干净，dev与origin/dev同为d60ec260a4b78e94a7e32d456249fd209d45e0f7，已包含最新main（fe4ea15a5783a50b87855faa6b8464675bcf9a2b）。
- 核对待合入的14个提交、53个文件及差异，范围为0.22.2—0.22.7六项审查修复、专项回归和相关文档，以及此前部署/合并记录；无新增迁移或Secret变更。
- 核对服务器main要求PR、严格GitHub Actions check（App ID 15368）、管理员保护和禁止强推/删除，普通PR发布作业按设计跳过；原有六次push快速CI均success，不能替代本次PR完整门禁。
- 根README、AGENTS、前后端README和专项契约/决策已与0.22.7实现同步，无AGENT.md；合并准备阶段仅新增进度记录，不改变业务代码、版本或部署。
- [PR #13](https://github.com/ChaceQC/elect/pull/13)首轮候选fb9ca2706218ee49b9077b3448006177f6ff9878的[完整CI37717227470](https://github.com/ChaceQC/elect/actions/runs/37717227470)暴露旧合成脚本与立即受理规则不一致：stale_hints取消了配置创建的run，随后仅将next_run_at改为当前时间仍命中已取消逻辑槽，等待学校调用30秒超时；未合并该失败候选。
- 仅补正monitoring_combined_smoke的合成时间：同一事务内将该合成用户已有run的scheduled_for、监控锚点与next_run_at回拨一个间隔，保留已取消记录和原积压/共享池/续租/恢复/退出断言。生产调度、用户预算和0.22.7版本不变，专项决策同步说明；根/子目录README和AGENTS所述业务规则不受影响。
- 首轮完整运行已结束：前端、后端、business、delivery四组success，compatibility与check失败，publish按普通PR设计跳过；失败记录不作为最终通过证据。
- 最终候选f1c3db40ef64696c3b3e43e1ddff03d224938f1a的[快速CI37718722493](https://github.com/ChaceQC/elect/actions/runs/37718722493)及[完整CI37718726809](https://github.com/ChaceQC/elect/actions/runs/37718726809)均success；完整五组与check于2026-10-08 10:56:19（Asia/Shanghai）全部通过，publish按普通PR设计跳过。
- 合并前重新fetch并核对候选SHA、最新main祖先、CLEAN/MERGEABLE、检查所属运行及服务器严格保护；于10:57:41使用普通merge及match-head-commit完成PR #13，合并提交63a006efb4b73059d276d46be2acc7db8ff6468b。未使用admin或绕过保护，本地main/dev已快进到该提交，最终结果记录按开发分支流程提交推送dev。

### 进行中

- 无进行中项；0.22.7六项审查修复已通过最新完整门禁并交付main。

### 阻塞与风险

- 无合并阻塞。首轮合成脚本问题已修正并通过完整兼容验证；本轮未升级现有部署，真实学校/付款后余额与目标机长期容量等验收边界保持。

### 下一步

- 本轮合并任务已完成。如需让六项修复在运行环境生效，按后续指定部署要求升级至0.22.7并重新渲染Nginx缴费列表配置，再核对入口与后台健康；本轮不创建标签、发布镜像或执行部署。

### 主要文件或模块

- PROJECT_PROGRESS.md、backend/scripts/monitoring_combined_smoke.py、docs/decisions/监控配置采集统一计额.md、dev/main分支和GitHub PR；不修改生产服务实现。

### 验证

- git diff --check、工作区及远端一致性、main祖先、变更范围和服务器保护核对通过；auth.txt、email_auth.txt与deploy/.env不受Git跟踪且受忽略规则保护，未读取其内容。
- 本轮不重复本地业务套件，以当前PR完整CI作为合并门禁；纯Markdown准备提交按现有路径规则不触发push CI，不能记为新CI通过。
- 合成脚本补正使用uv/Python3.12.10执行变更文件Ruff、UTF-8解码和AST语法检查，全部通过，git diff --check通过；完整容器结果仍以修正后PR运行作为最终依据。
- 最终PR运行的后端普通入口378 passed/158 skipped（79.71秒），一次性MySQL154 passed（126.07秒）；前端67 passed、浏览器52 passed（44.1秒）。跳过项不计通过。
- 完整兼容组通过合并角色调度、50并发控制读取期间续租、签名重复积压、请求中取消、旧epoch恢复、协调退出，以及MQ降级/恢复禁用和原卷13→30→13切换；business与delivery各自独立空库的完整组也成功。五组及check均针对f1c3db4对应PR合并结果，不复用首轮或push快速证据替代。
- 最终收口仅修改PROJECT_PROGRESS.md；按现有路径规则不触发新的push CI，main push按规则不重复运行，验证追溯最终候选与上述完整运行。未读取真实凭据或配置，未调用真实学校、支付或邮件。

## 2026-10-08 · 问题6：缴费列表入口超时

### 已完成

- 核对干净dev / 01de90c与origin/dev一致，保留问题1—5修复；本轮仅处理问题6。
- 核对Adapter45秒整体预算、浏览器55秒等待及内部ServiceClient100秒传输超时，确认两份Nginx模板的35秒普通API超时会提前截断缴费结果。
- HTTPS/私网HTTP模板仅为缴费列表增加嵌套location和50秒读取超时，显式沿用原proxy_pass，继承TLS/请求头/no-store/禁止重试；普通API35秒与登录70秒保持。
- 同步0.22.7版本、部署说明、缴费规则与专项决策；无API字段、迁移或Secret变更，无AGENT.md。
- 修复提交4c2db727a993f08c3d615cc532d2219f9d979d01已推送origin/dev；[快速CI37716079183](https://github.com/ChaceQC/elect/actions/runs/37716079183)于2026-10-08 10:13:04（Asia/Shanghai）完成check，backend / build、frontend / build与check全部success；business/compatibility/delivery及publish按quick规则skipped。

### 进行中

- 无实现进行中项；问题6修复、定向验证、dev提交推送和快速CI/check均已完成，本次收尾仅提交本Markdown验证记录。

### 阻塞与风险

- 无实现阻塞。Docker Desktop Linux Engine当前不可用，本机未预装nginx；使用官方Nginx1.28.0 Windows临时目录、本机回环监听和合成证书/上游完成定向验证，结束已清理，不替代Linux容器完整验收。
- 现有部署未升级；不读取真实配置/凭据，不调用学校、支付或邮件。本次快速CI不替代main PR完整门禁或真实学校验收。

### 下一步

- 本轮问题6交付完成。后续若要求合入main，为最终候选创建dev→main PR并通过完整五组/check；若要求部署，需应用新模板并重新渲染、重建Nginx。本轮不自动合并、部署或发布。

### 主要文件或模块

- deploy/nginx/default.conf.template、local.conf.template、前后端/公开契约版本、部署与缴费列表文档。

### 验证

- 官方Nginx1.28.0的两份渲染模板语法通过；真实等待7项定向检查通过：旧模板缴费路径35.00秒返回504；新HTTPS/HTTP模板均在40.03秒返回完整200、46.03秒返回部分200且total_amount为null；普通API均在35.03秒返回504。完整路径/查询参数、两种Host格式、转发协议/来源/请求ID和no-store均核实。
- 首轮定向验证发现嵌套正则location仅覆盖timeout时未建立代理处理器，补齐原proxy_pass后上述7项全部通过；近似/附加子路径不匹配与普通API35秒、登录70秒由静态检查核实。临时进程、监听、下载文件及合成证书已清理，未新增业务测试。
- uv/Python3.12.10：uv lock --check、OpenAPI与DTO/端点生成一致性、变更生成器Ruff通过；OpenAPI首轮遇Windows默认GBK读取错误，使用python -X utf8重跑通过，未修改无关生成器逻辑。
- 17个修复文件UTF-8/无冲突标记、前后端与锁版本、根/子目录README和6个专项文档入口检查通过，git diff --check通过；未运行本地完整业务套件或访问真实学校、支付、邮件、密钥。
- 配置提交4c2db72的CI后端普通入口378 passed/158 skipped（126.18秒），一次性MySQL154 passed（195.75秒）；前端67 passed、浏览器52 passed（33.8秒）。跳过项不计通过，完整三组按quick设计跳过；本次未发布镜像或升级部署。
- 收尾仅更新PROJECT_PROGRESS.md，按现有paths-ignore规则不触发额外push CI；最新配置的验证追溯4c2db72及上述运行，不能将纯Markdown收尾描述为新的CI通过。

## 2026-10-08 · 问题5：付款后余额刷新受理失败终结

### 已完成

- 核对干净dev / 83aee7d与origin/dev一致，保留问题1—4修复；本轮仅处理问题5。
- 确认Room受理前绑定缺失或inactive返回404 NOT_FOUND，Payment误将其保持pending并每30秒重试；已有operation的状态读取失败需要继续保留关联与重试。
- Payment仅在尚无operation且受理返回404 NOT_FOUND时沿用failed终结，订单保留paid_confirmed，错误保留NOT_FOUND，原终态提交清空下一次回查与租约。旧pending记录下轮正常恢复可终结；429/503、解绑中409和已受理任务查询404仍保留重试。
- 新增9项Room/Payment MySQL专项并加入既有CI入口；同步0.22.6前后端/锁文件/OpenAPI版本、根与前后端README、AGENTS、文档索引、契约、架构、运行手册及专项决策。无AGENT.md，无API字段、新迁移、Secret、资源池或部署配置变更。
- 修复提交5d65321072475496164ec7e4bb06e16c4bc07c95已推送origin/dev；[快速CI37714524776](https://github.com/ChaceQC/elect/actions/runs/37714524776)于2026-10-08 09:51:23（Asia/Shanghai）完成check，backend / build、frontend / build与check全部success，business/compatibility/delivery和publish按quick规则skipped。

### 进行中

- 无实现进行中项；问题5修复、定向验证、dev提交推送和快速CI/check均已完成，最终仅提交本Markdown验证记录。

### 阻塞与风险

- 无实现阻塞；不读取真实配置或凭据，不调用学校、支付、邮件，不升级现有部署。问题6不在本轮范围。
- 快速CI不替代main PR完整五组门禁或真实学校验收；本次0.22.6尚未部署。

### 下一步

- 本轮问题5交付完成。问题6的缴费列表入口超时仍待另行指定；若后续要求合入main，针对最终候选创建dev→main PR并通过完整五组/check。本轮不自动合并、部署或发布。

### 主要文件或模块

- backend/services/payment/reconciliation.py、支付后余额受理定向回归、余额终态契约与运行文档。

### 验证

- 修改前新增inactive绑定回归按预期失败，复现余额pending而非failed；不计作通过。
- 一次性MySQL8.4.6/internal网络、随机Room/Payment新库及生产2+1池：新增受理边界9项、既有余额终态4项和付款后独立读取8项，共21 passed（34.01秒）。覆盖首次确认/旧pending、绑定inactive/缺失、无操作创建/重启停止领取、429/503/409恢复、已受理查询404保留关联及问题4原规则；学校确认与B02均为合成。
- 本机uv/Python3.12.10：支付调度及公开/内部契约共7 passed（2.99秒）；变更文件Ruff、uv lock --check、OpenAPI与内部协议/状态生成校验通过。首轮OpenAPI检查发现生成器版本未同步，补齐0.22.6后通过；Windows时区由uv --with tzdata临时提供，未改变依赖。
- 最终源码5d65321的CI后端普通入口378 passed/158 skipped（76.57秒），一次性MySQL154 passed（120.73秒，包含本次9项专项）；前端67 passed、浏览器52 passed（43.6秒）。跳过项不计通过，完整三组按quick设计跳过。
- 20个变更文件UTF-8/无冲突标记、6处版本元数据和6个专项文档链接检查通过，git diff --check通过；收尾fetch确认origin/dev与修复源码一致、工作区干净。最后仅提交本Markdown记录，按当前paths-ignore不触发额外push CI，业务验证追溯5d65321及上述运行。
- 已独立确认一次性容器/网络清理完成；未启动真实业务服务、读取真实配置/凭据或调用学校、支付、邮件，未运行完整容器验收。快速CI与真实验收分别记录，现有部署未升级。

## 2026-10-08 · 问题4：付款后余额刷新独立读取

### 已完成

- 核对干净dev / 3cca3f9与origin/dev一致；问题1—3修复保留，本轮仅处理付款后余额刷新复用付款前查询的问题4。
- 确认Payment在学校确认付款后受理刷新，Room却无条件合并到已有余额根任务；现有owner串行领取与Adapter每次B02读取可承接独立付款后任务。
- 支付来源新请求保留独立read_school根任务，同订单固定键重放、owner串行、系统6/60/8预算和浏览器合并/冷却保持；旧payment别名不继承根结果，在原owner/操作锁内按原ID恢复独立读取，历史终态不重写。
- 新增8项MySQL专项并加入既有CI入口；同步0.22.5前后端/锁文件/OpenAPI版本、根与前后端README、AGENTS、文档索引、内部契约注释、架构、运行手册及专项决策。无AGENT.md，无API字段、新迁移、Secret、资源池或部署配置变更。
- 修复提交612911e351aa69a8acf71e25be150dc4a1ba5c6c已推送origin/dev；[快速CI37712906079](https://github.com/ChaceQC/elect/actions/runs/37712906079)于2026-10-08 09:34:43（Asia/Shanghai）完成check，backend / build、frontend / build与check全部success，business/compatibility/delivery和publish按quick规则skipped。

### 进行中

- 无实现进行中项；问题4修复、定向验证、dev提交推送和快速CI/check均已完成，最终仅提交本Markdown验证记录。

### 阻塞与风险

- 无实现阻塞；问题5、6不在本轮范围，现有部署不升级，不读取真实配置或凭据，不调用学校、支付或邮件。
- 快速CI不替代main PR完整五组门禁或真实学校验收；本次0.22.5尚未部署。

### 下一步

- 本轮问题4交付完成。问题5的余额刷新受理失败分类与问题6的入口超时仍待另行指定；若后续要求合入main，针对最终候选创建dev→main PR并通过完整五组/check。本轮不自动合并、部署或发布。

### 主要文件或模块

- backend/services/room/balance.py、balance_store.py、read_claims.py、支付后余额定向回归、余额/支付契约和版本元数据。

### 验证

- 修改前新增回归按预期失败：付款前的B02响应提交后，Payment余额状态错误变成succeeded；不计作通过。
- 一次性MySQL8.4.6/internal网络、随机Room/Payment新库、生产2+1池：新增支付余额专项8项、相邻余额终态/请求预算/余额观测/读取调度17项，共25 passed（36.08秒）。覆盖旧响应迟到、不同订单、付款后读取失败、排队、并发重放、响应丢失/执行器重建、旧别名恢复、owner串行与失租栅栏；学校确认/B02均为合成。
- 首轮新请求独立读取与相邻检查19 passed（26.73秒）；随后发现持久旧别名仍可传播旧结果，补齐该恢复路径后执行上述25项最终定向集。
- 本机uv/Python3.12.10：余额缓存、支付调度及公开/内部契约共10 passed（3.27秒）；变更文件Ruff、uv lock --check、OpenAPI与内部协议/状态生成校验通过，git diff --check通过。Windows时区由uv --with tzdata临时提供，未改变依赖。
- 最终源码612911e的CI后端普通入口378 passed/149 skipped（114.30秒），一次性MySQL145 passed（156.25秒，包含本次8项专项）；前端67 passed、浏览器52 passed（44.1秒）。跳过项不计通过，完整三组按quick设计跳过。
- 22个变更文件UTF-8/无冲突标记、6处版本一致与6个专项文档链接检查通过；独立核对一次性容器/网络均已清理。收尾fetch确认origin/dev与修复源码一致、工作区干净。最后仅Markdown记录按当前paths-ignore不触发额外push CI，业务验证追溯612911e及上述运行。
- 未读取真实配置/凭据，未启动真实业务服务或调用学校、支付、邮件；未运行完整容器验收。现有部署未升级，合成验证不代表真实付款后学校余额验收。

## 2026-10-08 · 问题3：建单排队期间凭据变化的明确终结

### 已完成

- 核对干净dev / 4e99c4b及Payment Worker、Adapter建单/台账、凭据版本和订单占位规则；问题1、2修复保留，本轮仅处理问题3。
- 确认凭据校验在创建发送台账前抛出SCHOOL_REAUTH_REQUIRED，Worker通用错误恢复保留旧版本，导致未发送订单持续重试。
- Adapter将无既有台账的凭据拒绝与订单密文同事务写为rejected；既有台账优先且保留owner/摘要冲突检查。发送前拒绝在settle台账行锁内复核prepared且dispatched_at为空，已发送错误继续unknown。
- Payment沿用原rejected/failed处理、原键重放及占位释放，旧submitting/submit_unknown与reconciling记录可按原上游编号恢复终结；未修改Worker通用重试或付款后余额逻辑。
- 同步0.22.4前后端与锁文件、OpenAPI版本、状态模型说明、根/前后端README、AGENTS、文档索引/契约/后端架构及专项决策；无AGENT.md，无API字段、迁移、Secret或部署配置变更。
- 新增16项支付建单MySQL专项并纳入既有CI入口，结合相邻余额终态4项全部通过；本机29项支付单元/公开与内部契约通过。
- 修复提交bb019a980f6036624dc3ad1652193ccfe14d0d12已推送origin/dev；[快速CI37709796146](https://github.com/ChaceQC/elect/actions/runs/37709796146)于2026-10-08 08:57:07（Asia/Shanghai）完成check，backend / build、frontend / build及check全部success，business/compatibility/delivery与publish按quick规则skipped。

### 进行中

- 无实现进行中项；问题3修复、定向验证、dev提交推送及快速CI/check已完成，最后仅提交本Markdown验证记录。

### 阻塞与风险

- 无实现阻塞；不读取真实配置/凭据，不调用真实学校、支付或邮件，不升级现有部署。问题4—6不在本轮范围。
- 快速CI不替代main PR完整五组门禁或真实学校验收；0.22.4本轮未部署。

### 下一步

- 本轮问题3交付完成。后续若要求合入main，针对最终候选创建dev→main PR并核对完整五组/check门禁；问题4—6仍待另行指定，本次不自动合并、部署或发布。

### 主要文件或模块

- backend/services/school_adapter/application/payment_orders.py、infrastructure/payment_ledger.py、支付定向回归与契约/决策文档。

### 验证

- 修复前2项新增回归按预期失败，复现新订单submitting与遗留订单submit_unknown持续占位；不计作通过。
- 一次性MySQL8.4.6/internal网络、Payment与Adapter随机新库、生产2+1池：新增支付专项16项与相邻支付后余额终态4项，共20 passed（27.03秒）。覆盖排队/旧记录、无发送与已发送边界、原键/新键、凭据缺失/撤回/禁用/引用变化、台账冲突、拒绝响应丢失/执行器重建、依赖恢复、回滚及并发重复prepare。
- 本机uv/Python3.12.10：支付调度/付款证据单元及公开/内部契约共29 passed（2.73秒）；变更文件Ruff、uv lock --check、OpenAPI与内部协议/状态生成校验通过，git diff --check通过。
- Windows第一次单元检查因缺少tzdata在收集阶段停止；以uv --with tzdata临时提供时区数据后通过，未改变项目依赖。首次WSL包装因Python文本stdin转换CRLF在set处退出；改用UTF-8字节stdin后脚本正常退出0，一次性容器/网络已独立确认清理。
- 前端既有contract:check在Windows启动npx子进程失败；直接以Node执行同一openapi-typescript工具、内存生成并规范CRLF后，与已提交类型完全一致。前后端/锁文件版本一致，23个变更文件UTF-8及无冲突标记检查通过。
- 最终源码bb019a9的CI后端普通入口378 passed/141 skipped（122.92秒）、一次性MySQL137 passed（170.56秒，包含本次16项支付专项）；前端67 passed、浏览器52 passed（43.0秒），Linux原contract:check通过。跳过项不计通过。
- 提交后6个专项文档链接检查通过；收尾fetch确认origin/dev仍为本次源码SHA，工作区干净。最后仅修改本Markdown，按既有paths-ignore不触发额外push CI，业务验证追溯bb019a9及上述运行。
- 未读取真实配置或凭据，未运行完整容器套件、未启动真实业务服务或调用学校、支付、邮件；合成学校会话及本库事务验证不代表真实支付/生产验收。

## 2026-10-08 · 问题2：监控配置立即采集统一计额

### 已完成

- 核对干净dev / 27dbe78及远端一致状态；问题1修复保留，本轮仅处理修改监控间隔绕过手动采集额度。
- 确定保留开启监控、修改间隔后的立即采集，将这两类用户操作与手动采集统一按owner使用6次/分钟、48次/滚动24小时、8个非终态映射的持久预算。
- 完成monitor锁内先校验预算，再同事务改代、创建run/Outbox和180天计额映射；立即任务受理时推进下一定期槽，拒绝保留原配置、任务、版本与计划，关闭及无变化保存仍可执行。正常Scheduler不消费用户额度。
- 同步版本元数据0.22.3、根/前后端README、AGENTS、文档索引、接口约定、后端架构、预算手册及专项决策；无AGENT.md，无新增迁移、Secret或前端页面变更。
- 新增10项配置采集MySQL回归并纳入已有查询预算CI入口；既有T5合成场景显式推进下一分钟后继续配置采集，保留原键和每日计数，未放宽生产限额。
- 修复提交2a05c5e93e25186b18f212b75d9582762a35cab2已推送origin/dev；[快速CI37708095480](https://github.com/ChaceQC/elect/actions/runs/37708095480)于2026-10-08 08:36:47（Asia/Shanghai）完成check，backend / build、frontend / build与check全部success，完整business/compatibility/delivery及publish按quick规则skipped。

### 进行中

- 无实现进行中项；问题2修复、定向验证、dev推送及快速CI/check已完成，最终仅提交本Markdown验证记录。

### 阻塞与风险

- 无实现阻塞；只操作源码和独立合成测试环境，不读取真实配置或凭据，不调用学校、支付或邮件。本机现有部署本轮不升级。
- 问题3—6不在本轮范围；完整容器验收与真实学校验收未执行。

### 下一步

- 本轮问题2交付完成。后续若要求合入main，针对最终候选创建dev→main PR并核对完整五组/check门禁；本次不自动合并、部署或发布。

### 主要文件或模块

- backend/services/monitoring/configuration.py、run_admission.py、scheduler.py、配置受理定向测试及预算/契约文档。

### 验证

- 修改前新增定向回归复现手动额度已耗尽仍能通过配置安排采集，两项回归按预期失败，不计作通过。
- 一次性MySQL8.4.6、internal网络和生产2+1连接池：配置采集10项、既有三域受理5项、Monitoring归档原键恢复1项，共16 passed（25.51秒）。覆盖连续60↔61、分钟/每日/待办上限、开启/关闭/无变化/不可执行设置、配置与手动并发、事务回滚、正常调度以及既有低余额事件/提醒计数。合成日期推进不等于实际等待24小时。
- 本机uv/Python3.12.10：监控控制/双槽及公开/内部契约共15 passed（3.58秒）；变更文件Ruff、uv lock --check、OpenAPI与内部协议生成校验通过，前后端/锁文件版本一致，git diff --check通过。
- 首轮修复后回归有1项失败：合成时间只回拨monitor锚点，命中既有run逻辑槽；同步回拨该合成run后定向集全部通过，生产逻辑未因此修改。Windows首次契约读取因Python默认GBK失败，显式PYTHONUTF8=1后重新检查通过。
- 测试脚本通过Python UTF-8读取并在内存规范换行后传给WSL sh，无临时明文配置或脚本文件；一次性容器和网络已清理。未启动真实业务服务、读取真实配置/凭据或调用学校、支付、邮件；未运行完整容器验收。
- 最终源码2a05c5e的CI后端普通入口378 passed/125 skipped（87.33秒），一次性MySQL121 passed（113.45秒，包含本次10项配置采集专项）；前端67 passed、浏览器52 passed（41.7秒）。跳过项不计通过，快速CI不替代main PR完整门禁。
- 提交前UTF-8/无冲突标记/差异检查通过；收尾fetch确认origin/dev仍为本次源码SHA。最终仅Markdown记录按当前workflow的paths-ignore不触发额外push CI，业务验证追溯2a05c5e及上述运行。

## 2026-10-08 · 问题1：登录拒绝与恢复健康隔离

### 已完成

- 核对干净dev / b51a897与登录、Adapter暂存、Identity恢复及健康监督调用链，确认认证限流429遗留authenticating，暂存404持续进入60秒失败预算。
- 身份提交前的前台明确认证拒绝（含429）现在终结为failed；后台确认暂存404也终结旧authenticating/staged记录。共用SQL条件更新保护并发身份提交和终态；状态查询429/5xx、已提交/激活中404/429及撤回依赖失败保持原60秒监督，公共健康/退出实现不变。
- 版本元数据同步0.22.2，完成状态模型/生成契约、根README/AGENTS、后端README、文档索引、后端架构、健康运行手册和专项决策的同步，并补注旧验收边界。无AGENT.md；前端仅版本元数据变动，无页面行为修改。
- 新增限流、旧记录/重启和提交前查询故障回归，扩展已提交/激活阶段边界；定向MySQL24项及相邻单元/契约15项通过。
- 提交前fetch发现远端新增纯部署记录d8f7dcb，已快进同步并保留其完整AGENTS/进度/本机部署文档；只解决两处页首追加冲突，业务与测试文件不受影响。按该记录，本机已部署0.22.1，本次0.22.2修复仍未部署。
- 修复提交5948ba5eea9219cb2c22a86a1721c163b1508c48已推送origin/dev；对应[快速CI37706104737](https://github.com/ChaceQC/elect/actions/runs/37706104737)于2026-10-08 08:15:01（Asia/Shanghai）完成必需check，backend / build、frontend / build与check全部success，完整business/compatibility/delivery三组及publish按quick规则skipped。

### 进行中

- 无实现进行中项；问题1修复、定向验证、dev提交推送与快速CI/check已完成，最终仅提交本Markdown验证记录。

### 阻塞与风险

- 无实现阻塞。隔离MySQL测试在WSL独立Docker执行，已确认一次性容器/网络清理完成；未读取真实配置/凭据，未调用学校、支付或邮件。
- 本次0.22.2未部署；问题2—6不在本轮范围。本轮未运行完整容器验收，快速CI不能替代main PR完整门禁。

### 下一步

- 本轮问题1修复交付完成。若后续要求合入main，针对最终候选创建dev→main PR并核对完整五组/check门禁；本次不自动合并、部署或发布。

### 主要文件或模块

- backend/services/identity/application/login.py、backend/services/identity/recovery.py、身份恢复定向测试及对应契约/运行文档；公共进程监督无需改动。

### 验证

- 修复前新增4项回归全部按预期失败，复现400×5→429遗留authenticating与暂存404不能终结；不把此轮失败计作验收通过。
- 一次性MySQL8.4.6、internal网络及生产2+1池：test_identity_recovery_health与test_login_resources共24 passed（36.18秒），含真实Saga/持久事务/命名锁、生产Authentication/SharedStore.rate和健康监督判定。Redis及学校为合成，可控时钟不等于真实等待60秒或容器退出。
- 本机uv/Python3.12.10：test_login_gate、test_health_progress、公开契约及内部协议共15 passed（5.21秒）；变更文件Ruff、uv lock --check、OpenAPI与内部协议/状态生成校验通过，git diff --check通过。
- WSL首次直接执行CRLF脚本在set处退出、未运行测试；改用内存去CR的stdin后测试完成，但PowerShell追加尾部回车导致外层sh返回1。已独立确认测试24 passed及EXIT清理后无elect-test-query容器/网络，未据外层返回码冒称整条命令成功，部署脚本未修改。
- 最终源码5948ba5的CI后端普通入口378 passed/115 skipped（119.97秒），一次性MySQL111 passed（144.92秒，包含本次登录恢复专项）；前端67 passed，浏览器52 passed（41.9秒）。跳过项不计通过；本次MySQL入口在CI正常退出成功。
- 提交前UTF-8/无冲突标记/差异检查通过；收尾fetch确认origin/dev仍为本次源码SHA。最终Markdown记录按当前workflow的paths-ignore不触发额外push CI，业务验证追溯5948ba5及上述运行。

## 2026-10-08 · 拉取最新dev并完成本机0.22.1重部署

### 已完成

- 从干净dev `3a64add` fast-forward拉取至`b51a897f4a73758daf9ac1d1c6d3c6905109b0eb`，前后端当前版本为0.22.1；核对本次新增消费趋势、自动查询及学校缴费读取的部署边界，无新增迁移或Secret。
- 独立核对最终候选df835d4的[完整CI37629390328](https://github.com/ChaceQC/elect/actions/runs/37629390328)：前端、后端、business、compatibility、delivery五组及check全部success，普通PR的publish按设计skipped；本次拉取源与该候选在backend/frontend/deploy中无差异，仅新增进度记录。
- 确认目标为既有elect-local、local源码镜像、core加SMTP定向通道，入口10.8.0.88:6874；保存原env/Secret受限副本与七域AES-GCM加密一致性快照，备份完整认证通过，目录为`/opt/elect-local/redeploy-0.22.1-20261008T003827/`，沿用独立backup-keys目录中的既有密钥。
- 构建`elect-backend:v0.22.1-b51a897`与`elect-frontend:v0.22.1-b51a897`并通过版本/源提交校验；候选配置及Nginx预检通过后，仅更新忽略配置的两项镜像引用，保留原绑定、支付、真实SMTP及后台开关。
- 00:41:13—00:41:59（Asia/Shanghai）完成停止本项目旧应用、七域重复迁移及Adapter→core→SMTP通道→邮件Worker→Nginx串行启动；8个长期容器全部healthy、RestartCount=0，原三个基础服务容器保持运行，旧0.20.3镜像保留。
- 入口、生产静态资源、内部TLS及后台角色均通过检查；29个Secret逐文件SHA-256、三个原卷及挂载与升级前一致。69次成功采集、7封sent与2个paid_confirmed订单保留，原监控仍关闭；新消费聚合只读覆盖69条现存样本、7个金额日期。

### 进行中

- 无部署进行中项；本机按原配置保持运行，部署记录通过独立Markdown提交推送dev，镜像来源仍为b51a897。

### 阻塞与风险

- 无部署阻塞；已完成短暂入口切换。本次为本机源码开发版部署，不创建发布标签或发布镜像；未读取auth.txt/email_auth.txt，未新增真实登录、学校写、付款、SMTP认证或邮件投递测试，学校缴费新接口本轮只检查路由及会话拒绝，不声明新的真实端到端学校验收。独立WSL环境未操作。

### 下一步

- 保持elect-local 0.22.1运行及本次备份；用户下一次登录后核对自动更新、消费日期完整性/估算提示和学校缴费列表。正式发布另按固定摘要及标签CI流程执行。

### 主要文件或模块

- deploy/.env.local（忽略配置，仅两项应用镜像引用）、既有compose.sh/迁移/备份/状态入口、PROJECT_PROGRESS.md、AGENTS.md及docs/runbooks/本机私网部署.md；根与前后端README已准确描述0.22.1和部署入口，无需修改，仓库无AGENT.md。

### 验证

- 拉取前后Git工作区干净，实际Docker/Compose可用，8个现有容器healthy；远端增量迁移文件只删除末尾空行，迁移内容和版本不变。
- Compose config、release check-config --allow-local、check-version、两张实际镜像check-images及Nginx语法检查全部通过；七域迁移成功，无新增DDL，迁移头仍为identity_0004、school_0008、room_0008、monitoring_0010、notification_0003、payment_0006、audit_0002。
- `/healthz`、首页、`/history`及`/api/v1/auth/agreement`均200；协议保持2026-10-04.1/no-store。无Cookie的`/auth/session`、新缴费明细与消费趋势路由均为预期401；未调用学校。
- 首页JS/CSS响应与Nginx内文件SHA-256一致，新产物含“缴费明细列表”“总缴费”“含余额变化估算”和既有电表止码/差值；已移除的来源质量列不在产物中。core六域及全部后台角色ready，Adapter两角色ready，内部证书链/主机名校验通过，邮件Worker健康探针通过。
- 新Monitoring聚合在现有本库只读运行，覆盖全部69条样本和7个金额日期；升级前后七域迁移/Outbox/未知操作/监控状态/采集/邮件/订单统计一致。MySQL max_connections=40、Connection_errors_max_connections=0，原数据与凭据未改写。
- 旧core/Adapter/mail-worker/Nginx正常退出0，SMTP定向通道按SIGTERM结束为143；新应用均无重启。验证报告、迁移日志和构建日志仅保存于上述受限备份目录，未纳入Git。
- deploy/status.sh完整入口通过；三份部署文档UTF-8、4个本地链接、4段Shell示例语法及git diff --check通过。提交前重新fetch确认dev未有新增远端提交，根/子目录README无需修改；仅提交三份Markdown，env、Secret、真实凭据、备份及构建产物均保持排除。

## 2026-10-07 · 消费趋势按日期覆盖判断完整性

### 已完成

- 继续用户在“为什么已经完整了，还显示部分数据”聊天中批准的修复：1/1、7/7、30/30按金额日期齐全判定完整，缺日期仍为部分、全未知显示暂无数据，0金额属于已知日期。
- Room与Gateway共用日期完整性和coverage规则，合并估算后重算普通数据状态，保留学校同步进行中/失败及Monitoring降级；桶、汇总和总览一致，估算来源独立可见。
- 前后端及锁文件版本同步0.22.1，更新DTO说明、根/前后端README、AGENTS、契约、架构与消费趋势决策；无AGENT.md，无数据库迁移或Secret变更。
- 业务提交0c3f12d2eda56a632068e3903b02615e34d7ee16已推送dev，本次[快速CI37627630009](https://github.com/ChaceQC/elect/actions/runs/37627630009)已success，前后端与check均通过；完整三组及publish按quick设计跳过，不替代main PR完整门禁。
- 用户追加按文档合入main：fetch后确认dev包含最新main（a235589），起始工作区干净，差异仅本次0.22.1修复及已交付缴费功能的文档收口；服务器严格GitHub Actions check、PR、管理员保护及禁止强推/删除均已核对。
- [PR #12](https://github.com/ChaceQC/elect/pull/12)候选df835d4810e41573cad5458572f86342dc7df800的[完整CI37629390328](https://github.com/ChaceQC/elect/actions/runs/37629390328)于2026-10-07 21:52:08（Asia/Shanghai）五组及check全部success，publish按普通PR设计跳过。
- 合并前重新fetch并核对最新候选、main祖先、CLEAN/MERGEABLE、全部检查所属运行及服务器保护；于21:55:46使用普通merge与match-head-commit合入main，合并提交fe4ea15a5783a50b87855faa6b8464675bcf9a2b。未使用admin或绕过保护，本地main/dev已快进到合并提交，最终Markdown记录在dev提交推送。

### 进行中

- 无进行中项，0.22.1消费完整性修复已通过完整门禁并交付main。

### 阻塞与风险

- 无实施阻塞；完整仅代表金额日期覆盖，不保证学校结算或估算精度。昨日完整消费字段不据此填值，现有部署未升级。

### 下一步

- 如需运行页面生效，依据后续指定环境部署要求升级至0.22.1并核对日期完整性和估算提示；本轮合并任务已完成，未部署、创建版本标签或发布镜像。

### 主要文件或模块

- backend/services/room/consumption.py、gateway/consumption.py、room/dto.py；frontend/src/features/history/三个趋势/总览组件；对应测试、公开契约与上述文档。

### 验证

- 后端合并/日期聚合34项及公开契约3项通过；Ruff、uv lock --check、OpenAPI生成校验通过，前端类型重新生成、TypeScript/ESLint通过。
- Edge桌面1440px/手机375px两项专项通过，构建随浏览器入口通过；覆盖1/1及14/14隐藏部分提示、估算独立保留、0/1暂无数据、缺日期提示与采集刷新/降级。与同宽参考截图核对了趋势卡片、控件和新增文案的适配，无横向溢出；合成夹具的其他未登记接口报错不代表真实服务状态。
- Windows后端定向检查临时通过uv --with tzdata补时区数据，未修改依赖；PowerShell的npm.ps1签名限制改用npm.cmd执行。git diff --check通过；本轮未执行真实学校、支付、SMTP或部署操作。
- 业务提交快速CI通过；最终收口仅更新本Markdown，按路径规则不触发push CI，验证追溯上述0c3f12d和对应运行。
- 本轮合并独立核对PR #12最新候选的完整五组/check、分支祖先与保护规则，不重复本地业务测试；最终文档收口追溯df835d4及完整运行37629390328，main push按规则不重复CI。

## 2026-10-07 · 学校缴费明细列表与总缴费

### 已完成

- 在监控采集下新增学校缴费列表，共用寝室及已应用日期，独立每页10条；全范围实缴总额不随分页改变，未知时间/渠道保留原义。
- 新增Gateway→Payment→Adapter只读接口，复用既有权限及Room本人active绑定验证；学校D04不限定支付渠道，校验分页/重复/金额，最多50页及45秒。完整空结果0，部分结果总额null，认证/429错误传播，失败保留旧数据。
- 用户明确要求真实核验后，使用auth.txt在内存认证，B02确认当前1间绑定；9月8日至10月7日真实17笔、312.40元、渠道1/2/3，微信筛选15笔；10月5日单日2笔且日期一致。无建单、付款、绑定写或邮件。
- 版本同步0.22.0，公开契约与前端类型同步；已检查并同步根README、AGENTS、前后端README、文档索引/前端计划/学校API文档及专项决策。无AGENT.md。
- 用户追加合入main要求后，修复核心路由计数与共用浏览器夹具遗漏。最终候选c199f28851f32ddb749dc547ed1cccd5c7e8deeb的[快速CI37617442820](https://github.com/ChaceQC/elect/actions/runs/37617442820)及[完整CI37617449301](https://github.com/ChaceQC/elect/actions/runs/37617449301)均success；完整五组及check于2026-10-07 20:18:57（Asia/Shanghai）全部通过，普通PR的publish按设计跳过。
- [PR #11](https://github.com/ChaceQC/elect/pull/11)在重新fetch并验证最新候选、main祖先、CLEAN/MERGEABLE与服务器严格保护后，于20:20:57使用普通merge及match-head-commit合入main；合并提交a235589b7845e3ba331311ebf3b0e18b840c16c0。未使用admin或绕过保护，本地main/dev已快进同步，最终Markdown记录在dev提交推送。

### 进行中

- 无进行中项，0.22.0缴费明细已通过完整门禁并交付main。

### 阻塞与风险

- 无实施阻塞；真实检查覆盖生产SchoolProtocol及新增解析/聚合，现有部署未升级，尚非运行环境新接口验收。学校跨创建日/支付日边界未遇到真实对照，不声称全部线下渠道均在学校返回范围内。

### 下一步

- 如需运行网页生效，按后续明确部署要求依据本机私网部署手册升级指定环境至0.22.0，并核对学校缴费列表与日期总额。本轮未创建标签、发布镜像或升级部署。

### 主要文件或模块

- frontend/src/features/history/PaymentRecordsPanel.jsx、HistoryPage；Gateway/Payment/Adapter缴费读取、records_dto及公开契约生成；payment_history_readonly.py与对应测试/分类证据。

### 验证

- 后端14项定向单元/公开契约检查通过、Ruff通过；Windows测试临时通过uv --with tzdata提供时区数据，未改变项目依赖。前端ESLint/TypeScript通过。
- Edge桌面1440px与手机375px的2项专项浏览器测试通过，覆盖位置、日期应用、分页总额、不完整和失败保留；生产构建随浏览器入口通过。已与同视口参考截图核对现有卡片/表格风格，横向溢出收在表格滚动区域。
- 真实分类证据：docs/acceptance/school/2026-10-07-payment-history.json；不保存账号、票据或原始明细。
- 首轮CI暴露核心路由55→56断言与浏览器夹具漏登记缴费GET，修复后核心分派9项、相关浏览器11项通过；最终完整CI五组全部success，旧失败/取消运行不作为通过证据。最终纯Markdown收口按路径规则不触发push CI，追溯上述已通过的业务候选。

## 2026-10-07 · 登录与页面重载自动更新余额及历史

### 已完成

- 确认原页面进入只读缓存，学校余额和历史必须手动触发；总览/明细现复用QueryAction自动受理查询，等待有效学校资料和凭据授权，完成后更新余额、消费趋势与总览。
- 增加会话内按寝室/请求类型去重，导航、粒度、资料及缓存刷新不重复提交；已有操作只恢复跟踪，受理未知或429沿用原键、原日期和退避时间，失败保留最近成功数据。
- 前后端及锁文件/公开OpenAPI版本同步0.21.2；同步根README、AGENTS、前端README、文档索引/前端计划及自动查询决策。无AGENT.md；后端README所述领域实现不变，无须新增后端行为记录。
- 用户追加要求按文档合入main；已fetch核对dev包含最新main（8412f58）、工作区干净，业务提交e2175f2已推送。服务器main严格GitHub Actions check（App ID 15368）、PR及管理员约束启用，禁止强推和删除。
- 业务提交e2175f2的[快速CI37604302663](https://github.com/ChaceQC/elect/actions/runs/37604302663)已success；[PR #10](https://github.com/ChaceQC/elect/pull/10)最新候选6c61663132b0a7d41c7134c28dc366a00fe4c87c的[完整CI37604596917](https://github.com/ChaceQC/elect/actions/runs/37604596917)于2026-10-07 18:23:31（Asia/Shanghai）完成五组及check全部success，publish按普通PR设计跳过。
- 合并前重新fetch并核对候选SHA、最新main祖先、CLEAN/MERGEABLE、全部检查所属运行及服务器保护，使用普通merge和match-head-commit于18:25:31合入main；合并提交375d5ace25e1e8803d45767d6685b56a9a6ee10d，未使用admin或绕过保护。本地main/dev已快进同步，最终纯Markdown进度收口在dev提交推送。

### 进行中

- 无进行中项，0.21.2自动查询已通过完整门禁并交付main。

### 阻塞与风险

- 无实施阻塞；现有部署未升级，无数据库迁移、Secret、真实学校/邮件/支付调用。频繁重载仍受后端既有预算约束，不自动绕过429。

### 下一步

- 如需运行页面生效，按后续明确部署要求依据本机私网部署手册升级指定环境到0.21.2，核对登录/重载后的余额与趋势更新；本轮合并任务已完成，未创建标签、发布镜像或部署。

### 主要文件或模块

- frontend/src/features/history/、AppShell、自动查询组件/浏览器测试及既有合成查询夹具；版本文件和上述说明文档。

### 验证

- WSL一次性Node 22.23.2容器运行自动查询5项及既有本地会话5项，共10项通过；ESLint和TypeScript通过。本机Node 24的MSW组件请求失败，原有本地会话5项同样失败，因此未将该环境结果判为实现验收，改用项目规定版本验证。
- 本机Edge运行自动查询、刷新反馈、429恢复及T4查询11项浏览器检查全部通过（1440/375px）；生产构建随浏览器入口通过。初次启动因本机未安装对应Playwright内置浏览器失败，改用已安装Edge后通过。
- OpenAPI生成校验通过；前端类型重新生成后以UTF-8、LF/CRLF归一化比对一致。原contract:check在Windows的npx子进程入口不可用；WSL挂载Windows检出时因换行差异拒绝，未改动生成类型或校验脚本。
- git diff --check通过；只做上述相关验证，未执行真实学校登录/查询、学校写、支付、邮件或运行部署调整。
- 本次合并依赖PR #10候选6c61663的完整CI五组/check全部成功，不复用快速或旧版本结果；main push按既有规则不重复CI，最终纯Markdown进度提交按路径规则不触发分支CI，不将该文档提交描述为CI成功。

## 2026-10-07 · 当天首次余额减少归入前一天

### 已完成

- 按用户修正规则，先更新消费趋势决策：每天第一笔有效余额减少归前一个上海自然日，此前的零变化、充值和无效基线不占用首次；后续减少仍归当天。
- 起始dev干净，HEAD为3faaa6b，0.21.0已通过PR #8合入main；本次为0.21.1增量修正，旧版本验证不替代本次检查。
- Monitoring在同用户/寝室内按上海采集日及captured_at/id排序，仅对有效正减少计数，将每日首笔减少归前一天；零变化、充值、无效基线不占首笔。先读取范围结束日的次日，再按消费归属日过滤，保留跨范围持久基线。
- 更新总览/明细共用图表提示、根/前后端README、AGENTS、实施/架构文档及内部契约说明；API字段不变，前后端、锁文件及OpenAPI版本同步至0.21.1，无新迁移或存量改写。
- 修正提交dd9ab6315c6c5e754cc4a1e7af771a49f17703cb已推送dev，[快速CI37595203283](https://github.com/ChaceQC/elect/actions/runs/37595203283)已success：前后端与check成功，三组完整验证按quick跳过。
- 用户追加要求通过后按文档合入main；已fetch确认dev包含最新main（6c4bf46），工作区干净、差异检查通过，main严格check/PR/管理员保护及禁止强推删除保持启用。
- [PR #9](https://github.com/ChaceQC/elect/pull/9)最新候选290d9b74fe5a7a392d3462e2d8092f67f5efbcf7的[完整CI37596137445](https://github.com/ChaceQC/elect/actions/runs/37596137445)于2026-10-07 17:06:32（Asia/Shanghai）完成success：前端、后端、business、compatibility、delivery五组与check全部成功，publish按普通PR设计跳过。
- 合并前再次核对最新main祖先、候选SHA、CLEAN/MERGEABLE和本次运行每项检查，使用普通merge及match-head-commit，于17:08:09合入main，提交8412f580804e0770dbbad488cfe608a0be686b71；未使用admin或绕过保护。本地main与dev已快进同步，最终纯Markdown记录在dev提交推送。

### 进行中

- 无进行中项，0.21.1日期归属修正已交付main。

### 阻塞与风险

- 无实施阻塞。读取需包含所选结束日的次日，再按消费归属日期过滤；仍是余额变化估算，不改写原样本或学校历史，不自动部署。

### 下一步

- 如需运行页面生效，按用户后续部署要求升级指定环境到0.21.1，保留原Secret/卷并核对趋势日期归属；本轮实现与合并任务已完成。

### 主要文件或模块

- backend/services/monitoring/consumption.py、相关定向测试、ConsumptionTrend图表提示与消费趋势决策/契约说明。

### 验证

- WSL已有测试镜像、一次性MySQL 8.4.6内运行4项日归属集成验证和8项合并规则验证，12项全部通过；涵盖上海午夜、区间首日排除/末日回补、分段与整段一致、零/充值后的首次减少、多日间隔、跨周/月、学校金额按归属日优先及账号/寝室隔离。只使用合成空库，结束后自动清理容器/网络。
- Ruff、ESLint和OpenAPI生成/同步检查通过；前端生产构建及1440/375px两项浏览器验证通过，确认总览/明细展示新的日期口径提示并保留刷新联动。
- git diff --check通过；未重复全量本地测试，未读取真实凭据或执行学校/邮件/支付及部署操作。
- 快速CI对应dd9ab63，最新完整CI对应PR #9候选290d9b7；本次修正已独立通过完整门禁，未复用旧PR #8结论。最终纯Markdown记录按路径规则未触发分支CI，不将文档提交描述为CI成功；main push按既有规则不重复运行。

## 2026-10-07 · 0.21.0合入main

### 已完成

- 按用户要求依照docs/GitHub协作与合并流程.md推进dev → main；起始工作区干净，业务提交为6b1577d9256cca7a6228b318fafa9694f6461dc6。
- fetch后确认dev已包含最新main（208cba97bc3da0e8474925528728f69b365939d5），待合并范围仅本次0.21.0消费趋势与对应契约/文档/验证，差异检查通过，无冲突。
- 核对main保护：严格GitHub Actions check（App ID 15368）、PR及管理员约束启用，禁止强推和删除；保留merge commit祖先关系。
- 业务提交的[快速CI37589816135](https://github.com/ChaceQC/elect/actions/runs/37589816135)已成功：前后端与check通过，完整三组按quick跳过。这不能替代本次PR完整验证。
- [PR #8](https://github.com/ChaceQC/elect/pull/8)最新候选a3bcb8ea667564df3d721589bd26624880e4bc42的[完整CI37590560833](https://github.com/ChaceQC/elect/actions/runs/37590560833)于2026-10-07 16:18:21（Asia/Shanghai）完成success：frontend、backend、business、compatibility、delivery五组及check全部成功；publish按普通PR设计跳过。
- 合并前重新fetch并核对head SHA、最新main祖先、CLEAN/MERGEABLE及每项检查所属运行，使用普通`--merge --match-head-commit`于16:19:14合并。main合并提交为6c4bf46d74171df01f7fb5bc4c25fce74203d8fb，未使用admin或绕过保护。
- 本地main与dev均已快进到该合并提交；最终进度收口仅修改本Markdown，并按开发分支流程提交推送dev。main push按既有规则不重跑CI。

### 进行中

- 无合并进行中项，0.21.0源码已交付main。

### 阻塞与风险

- 无合并阻塞；当前PR完整门禁已通过。本轮仅Git交付，现有部署仍为0.20.3，未创建版本标签、发布镜像或新增真实业务测试。

### 下一步

- 如需让运行页面使用新趋势，按用户后续部署要求，依据本机私网部署手册准备0.21.0镜像并升级指定环境；本轮合并任务已完成。

### 主要文件或模块

- PROJECT_PROGRESS.md、dev/main分支和GitHub PR；根README、AGENTS及前后端文档已经与0.21.0实现同步，无需重复修改。仓库无AGENT.md。

### 验证

- 本轮检查Git状态、差异、祖先、服务器分支保护、业务提交快速CI及最新PR完整CI；不额外重复本地测试。完整验证五组/check全部success且PR状态为MERGED。
- 最终收口仅修改Markdown，dev分支push按路径规则未触发CI，不能将该文档提交称为CI成功；验证证据追溯本次PR候选a3bcb8e及完整运行37590560833。

## 2026-10-07 · 消费趋势合并监控估算

### 已完成

- 确认消费趋势仅来自Room学校历史，现有Monitoring成功样本已保存余额及持久基线；用户要求使用余额变化补充消费趋势。
- 先在docs/decisions/消费趋势合并监控估算.md明确按日学校优先、余额减少估算、零/充值/首次/跨日与缺失语义，以及总览/明细共用口径；按用户补充，学校金额0且监控存在余额减少时也使用估算。
- 完成Monitoring内部只读日聚合：沿用用户/绑定/采集时间索引，关联持久基线，返回至多366个日期；不创建明细快照，不依赖分页，不增加数据库迁移、权限或采集写入。
- Gateway先核对本人绑定并取得日历史，按学校非零优先、缺失/零金额补估算后再聚合天/周/月；总览复用相同口径，Monitoring读取有5秒预算，失败时保留学校数据并提示降级。
- 前端图表、汇总及展开数据标明估算来源；可见时每60秒刷新，读取最新采集同时刷新趋势。公开DTO/类型及内部55条路由登记同步，前后端及锁文件版本升至0.21.0。
- 已检查并同步根README、AGENTS、前后端README、架构/实施计划、契约与决策；仓库没有AGENT.md。截图与临时测试产物由既有.gitignore排除。

### 进行中

- 实现与本地定向验证完成，业务提交6b1577d已推送dev，快速CI37589816135已成功；本次main交付进展见页首。

### 阻塞与风险

- 无实施阻塞。余额变化不能拆分同时发生的充值和消费，结果标为估算且保持不完整；不读取真实凭据，不变更当前部署或副作用开关。

### 下一步

- PR #8已按页首流程合入main；需要更新运行页面时，按用户后续部署要求将0.21.0部署到指定环境。

### 主要文件或模块

- backend/services/monitoring/consumption.py、gateway/consumption.py与query_api.py、room/dto.py、frontend/src/features/history/、公开/内部契约及相关定向测试。

### 验证

- 起始dev工作区干净，HEAD为208cba9；提交前再次fetch确认远端dev没有独有提交。
- 最终后端规则/公开内部契约26项、core路由/分派9项通过；WSL已有测试镜像挂载本次源码，网络禁用。Windows原虚拟环境缺tzdata，未为本次修改项目依赖。
- 一次性MySQL 8.4.6定向2项通过，覆盖跨日与筛选范围外基线、充值/零/首次采集、相同时间无效基线、用户和绑定隔离；仅随机空库与内部测试网络，结束后容器及网络已清理。新用例已接入既有查询资源CI入口。
- 前端TypeScript和修改文件ESLint通过，后端修改文件Ruff及OpenAPI同步检查通过。前端生产构建及1440/375px共8项浏览器验证通过，包括估算提示、学校数据替换、手动刷新联动和既有日期/分页流程；已检查两种视口截图，无横向溢出。截图位于本地frontend/test-results/consumption-merge/。
- git diff --check通过。未运行全量本地业务套件、真实学校/邮件/支付或部署验证；现有部署保持0.20.3，不将本次合成验证称为真实验收。

## 2026-10-07 · dev 合并 main 准备

### 已完成

- 按用户要求准备将当前开发成果通过 PR 合入 main；从干净 dev 同步远端部署记录至 3a64add，并无冲突合入目标分支 bca15ff，保留现有提交和祖先关系。
- 核对远端 main 保护：严格 GitHub Actions check、PR、管理员约束均启用，禁止强推和删除；按仓库规范使用 merge commit。
- 检查待合并差异、根与子目录 README、AGENTS.md 和既有验收记录；修正七份归档迁移文件末尾多余空行，清除差异检查告警，迁移内容与版本不变。仓库没有 AGENT.md。

### 进行中

- 推送同步提交并创建 dev → main PR，等待最新候选的前端、后端、business、compatibility、delivery 五组完整验证及 check。

### 阻塞与风险

- 无分支同步阻塞；PR 完整门禁尚待执行，既有快速或旧版本 full 结果不能替代。仅处理 Git 交付，当前部署和真实业务验收状态沿用既有记录。

### 下一步

- 最新 PR 完整门禁成功后，重新确认 head SHA、目标分支祖先及无冲突状态，再使用匹配 head 的普通 merge 合入 main，并同步本地分支。

### 主要文件或模块

- PROJECT_PROGRESS.md、七域归档迁移文件末尾格式、dev/main 分支与 GitHub PR；其余文档已有对应实现和验收说明，无需重复修改。

### 验证

- 起始工作区干净，远端新增内容仅为三份部署 Markdown；main 独有提交为此前 PR #6 的合并提交，合入 dev 无冲突。未新增或重跑本地业务测试，后续以本次 PR 的完整 CI 作为合并门禁。

## 2026-10-07 · 按用户要求拉取dev并重部署本机

### 已完成

- 从干净dev `1b72b52` fast-forward拉取远端至`01eab8e835aa91674de4c490a9ffaf5772b9ea32`（0.20.3）；核对最终业务提交a4453ac的快速CI37501417607，前后端和check均success，完整三组和publish按quick跳过。
- 确认实际目标为elect-local、local源码镜像、core组合加既有SMTP定向通道，入口10.8.0.88:6874，8个长期容器；保留原配置、29个Secret文件与三个数据卷。原WSL部署是独立环境。
- 七域一致性快照已流式AES-GCM加密并通过backup-crypto完整认证；保存原env/Secret受限副本，备份位于`/opt/elect-local/redeploy-0.20.3-20261007T090347/`，沿用独立backup-keys目录中的既有密钥，不输出Secret或明文SQL。
- 前后端镜像`elect-backend:v0.20.3-01eab8e`与`elect-frontend:v0.20.3-01eab8e`构建及版本/源提交校验通过；仅更新忽略配置中的两项镜像引用，原绑定、支付、真实SMTP和后台开关均保留。
- Compose/Nginx预检后停止本项目全部旧应用角色，基础服务保留运行；09:06:14—09:07:05（Asia/Shanghai）依次完成七域迁移与Adapter、core、SMTP通道、邮件Worker、入口启动，8个长期容器全部healthy且无重启。保留旧0.20.2镜像供兼容回退。
- 入口与内部TLS/领域后台检查通过，69条真实历史采集的只读DTO核对取得8.5000/0.0000差值，新前端产物含“电表止码 / 差值”且已移除“读数来源与质量”；原Secret和卷逐项比对一致。

### 进行中

- 无部署进行中项；本机按当前配置保持运行，部署记录以独立纯Markdown提交推送，不改变镜像来源。

### 阻塞与风险

- 无部署阻塞；已完成短暂切换并保持本机运行。最新快速CI不表示三组完整验证，既有完整证据不覆盖本次版本；本轮未读取auth.txt/email_auth.txt，未新增真实登录、学校写入、支付或邮件测试，独立WSL环境未操作。

### 下一步

- 后续正式交付前针对最终候选运行full五组/check门禁，再安排正式发布；本轮完成本机开发版部署，保留当前运行环境和本次加密备份。

### 主要文件或模块

- deploy/.env.local（忽略配置，仅更新应用镜像引用）、既有compose.sh/迁移/运维入口、docs/runbooks/本机私网部署.md、PROJECT_PROGRESS.md与AGENTS.md；README及子目录README版本/入口已正确，无需修改。

### 验证

- 拉取前后Git工作区干净；当前七域头为identity_0004、school_0008、room_0008、monitoring_0010、notification_0003、payment_0006、audit_0002，基线无待发Outbox/未知操作，监控关闭，历史69次成功采集、7封sent与2个paid_confirmed订单保留。
- Compose配置、release check-config --allow-local、两镜像check-images、Nginx语法、七域重复迁移全部通过；迁移头保持原值，无新DDL。旧core/Adapter/mail-worker/nginx正常退出0，SMTP定向通道由SIGTERM结束为143。
- `/healthz`、首页、`/history`及`/api/v1/auth/agreement`返回200，协议仍为2026-10-04.1/no-store；无Cookie的`/auth/session`返回预期401。生产JS/CSS两份资源与容器文件SHA-256相同，电表新字段/表头存在且已删除的列不在JS产物中。
- core六域及Adapter两角色全部ready；69条现存样本只读计算/DTO检查通过，不建立样本快照或调用学校。29个Secret逐文件SHA-256、三个原卷与实际挂载、两项镜像外的全部env配置均一致；8容器healthy/RestartCount=0。
- deploy/status.sh通过：七域迁移头保持不变，全部Outbox无待发，未知操作为0，监控关闭；69次成功采集、7封sent、2个paid_confirmed订单与升级前一致，MySQL连接上限40且无连接超额错误。
- 三份本次文档UTF-8、5个本地链接、4段Shell示例语法及git diff --check通过；检查README/子目录README和AGENT.md适用范围，仅提交本次三份Markdown，env/备份/Secret/构建产物保持排除。

## 2026-10-07 · 监控电表止码与采集差值修正

### 已完成

- 确认干净dev开始；按用户要求将电表列改为止码与相对上一条成功采集的差值，移除“读数来源与质量”整列及重复来源提示。
- 后端沿用previous_sample_id计算新字段meter_capture_delta；跨页/日期范围继续引用原基线，相同止码为0，首次/任一止码缺失为null，负差保留。保留学校原始起止码、日差与来源字段，已有样本可直接按新口径读取，无数据迁移或历史改写。
- 0.20.3源码、契约、版本与文档提交`a4453acc3e2d472df3237f8450dfcd8c6335c29a`已推送dev；[快速CI37501417607](https://github.com/ChaceQC/elect/actions/runs/37501417607)completed/success，前端、后端和check均成功。推送前保留远端新增的`1b72b52`凭据验收脚本调整，无冲突同步后推送，未强推。

### 进行中

- 无业务实施进行中项；本次修正与验证完成，最后同步CI记录的文档提交不新增业务验证。

### 阻塞与风险

- 无实现阻塞；学校止码仍来自非实时C02日记录，不能将差值解释为严格按采集时段发生的用量。现有部署未升级。

### 下一步

- 后续明确安排部署时先确认目标环境与版本，再升级0.20.3并核对实际历史样本的止码、8.5000/0.0000差值及已移除的来源列；本轮不自动部署。

### 主要文件或模块

- backend/services/monitoring/{samples,dto}.py、frontend/src/features/history/SamplesPanel.jsx、公开契约、定向测试及电表口径文档。

### 验证

- 6项原电表采集单元检查及2项MySQL8.4专项最终通过，覆盖跨页/筛选范围外前驱、相同止码、任一缺失、负差、基线清空及原日差兼容；公开契约3项、OpenAPI生成核对、改动Python的ruff通过。
- 前端lint/typecheck/build通过；类型生成后逐字比较一致。Windows原contract:check脚本的spawnSync('npx')无法执行.cmd，改用同一生成命令与UTF-8内容比较验证，未修改无关脚本。
- 使用Playwright CLI/Edge在1440×1000、375×1000下检查4列表头、8.5000/0.0000/空值/负差及无页面横向溢出，手机表格横向滚动可见电表列；与docs/acceptance/frontend/reference对应视口截图核对布局。截图位于忽略目录output/playwright/。旧后端缺少新差值字段时显示—，不误用学校日差。
- Windows单元初次收集因环境无tzdata失败，改用已有WSL一次性MySQL/后端检查镜像通过；新增日期筛选用例首轮误将UTC23:59当上海前一日，修正为UTC15:59后专项通过。临时容器/网络已清理。
- 快速CI37501417607在最终源码提交a4453ac上通过，business/compatibility/delivery及publish按quick跳过；跳过不计完整验收。本轮未读取真实凭据或调用学校、SMTP、支付，未运行全量本地测试；现有部署未升级。

## 2026-10-06 · Identity恢复健康缺口补修完成（AUD-14 / AUD-07）

### 已完成

- 确认输入为干净dev `03a99b1`；复核登录恢复吞掉ApiError、撤回恢复同类路径及5秒重试间隔可能清空失败预算的问题。原8928b51完整CI证据保留，但不能覆盖本次遗漏，R3/R7全部闭合结论需以补修验收修正。
- 0.20.2修复与11项恢复专项已交付；最终源码/测试提交`6a95627b4c1e99cc86ca8ef4bbac76eb3a9c6687`已push，[quick37485986038](https://github.com/ChaceQC/elect/actions/runs/37485986038)于23:22:11（Asia/Shanghai）completed/success，前后端/check成功，三组完整验证和publish按quick跳过。AUD-14/AUD-07本缺口关闭，R3/R7原全部闭合结论已按独立补修证据修正。

- 0.20.2补修源码与定向验证已完成：本地LoginBusy与下游429分开；既有error_code保留未恢复失败，5秒等待、其他任务成功及前台中间态不清空60秒预算；登录/撤回终态保留原规则。沿用公共健康和退出机制，无迁移或池扩容。

### 进行中

- 无业务实施进行中项；最终收尾仅将门禁结果同步到Markdown并提交推送，按当前workflow的paths-ignore不触发CI，不把文档提交或8928b51旧full视为本次新增验证。

### 阻塞与风险

- 无实施阻塞；现有部署不升级，真实凭据、学校、SMTP和支付不读取或调用。旧完整CI不能当作补修后的完整验证。

### 下一步

- 下一次完整交付先针对最终候选运行full，并核对部署目标的模式、七域迁移、同一备份集、维护窗口和兼容回退镜像；本轮修复完成，现有部署与真实目标验收不自动推进。

### 主要文件或模块

- backend/services/identity/、backend/tests/、后台健康运行手册及审计修复计划/验收。

### 验证

- WSL一次性MySQL8.4.6/生产2+1池首轮15 passed（23.62秒）：10项新增恢复健康专项+5项原R1登录资源；追加终态拒绝和已有失败时门忙检查后定向2 passed（3.54秒），共11项恢复专项覆盖。24项相邻单元检查通过（4.70秒），改动Python的ruff通过。
- 实际recover_tick/business_loop/Saga/数据库/Heartbeat/BackgroundSupervisor/ProcessControl判定下，持续503含5秒退避空扫描仍在60秒通知协调停止；暂时故障恢复、本地忙正常跳过、下游429/404失败和终态处理通过。时钟/依赖合成，不计容器重启验收。
- 首次stdin脚本调用工作目录不匹配，测试未执行；修正调用后通过，错误挂载生成的外层空目录已安全删除，临时容器/网络由脚本清理。无既有部署操作或真实凭据读取。
- 首个补修提交768586c已push；quick37483740551前端成功，后端344 passed/102 skipped/1 failed：OpenAPI生成脚本仍写死0.20.1而公开契约已是0.20.2。已补齐生成常量，定向复核契约后重新推送；不改变恢复源码，失败CI不作门禁证据。29文件UTF-8、464个本地链接、版本/锁文件、sh语法和Git差异检查通过。
- 版本常量修正后公开契约3 passed（2.35秒）；首次定向调用漏挂前端合成响应文件，2项通过、1项找不到夹具，补充只读挂载后全部通过。
- 最终quick：后端345 passed/102 skipped（119.79秒），一次性MySQL98 passed（136.95秒，含11项本次专项），前端62与浏览器46 passed（40.2秒）；规则/契约/构建及check成功，skip不计通过。本版本full未重跑，容器重启/生产部署不新增验收声明。

## 2026-10-06 · R7完成与最终完整门禁收口（历史记录，补修状态见上条）

### 已完成

- 0.20.1完成R7：逐项核对16项源码/契约/迁移与证据，补齐恢复跨库观测水位门禁、合成旧库升级、原提醒重放及六类混合场景；七域迁移头、Secret及业务池不变。
- 最终业务/测试提交`8928b5127bd905aef86f45f49c3b3616c9e8b946`已push；[full37464974149](https://github.com/ChaceQC/elect/actions/runs/37464974149)于21:01:37（Asia/Shanghai）五组及check全部success，publish按手动规则skipped；[quick37464972925](https://github.com/ChaceQC/elect/actions/runs/37464972925)亦success。
- 统一验证空库、0.19.2七域旧头升级/重复迁移、原Secret/卷13↔7及13↔30、三入口真实重启/旧epoch拒绝/正常停止0。独立目标七库AES-GCM恢复及重入通过，84表结构/行数一致；原提醒事件重复不产生新job、不连接SMTP，unknown/旧Outbox隔离保持。
- 已同步根与目录README、AGENTS、计划、16项台账、原审计旁修复状态、架构与恢复手册及R7验收；无AGENT.md。首轮失败及旧夹具修订保留在验收证据中，不沿用失败/取消门禁。

### 进行中

- 无R7业务实施进行中项；本次纯Markdown完成记录经内容/链接/Git检查后提交推送，按路径规则不触发CI，文档收口SHA在最终回复登记。

### 阻塞与风险

- 无R7实施阻塞。现有业务部署未升级，真实身份/学校/SMTP/支付、生产存量apply、main合并和发布未执行。生产异机/PITR、真实目标与2核2GB/50人24小时容量仍待验收；本次合成RPO/RTO不表示持续生产灾备。

### 下一步

- 按后续明确部署目标准备0.20.1版本、模式、七域迁移、同一备份集、独立维护窗口和兼容回退镜像清单，再推进现有部署升级及真实目标验收；本轮止于R7源码交付。

### 主要文件或模块

- deployment恢复水位门禁、R7迁移/混合/恢复专项与既有业务夹具、版本/生成契约、执行计划/台账/架构及恢复运行手册。

### 验证

- 最终full：后端345 passed/91 skipped（117.50秒），隔离MySQL87 passed（125.70秒），前端62与浏览器46 passed（39.2秒）；契约/类型/结构/迁移/镜像一致性、三完整组及check全部通过，skip不计通过。
- 固定混合场景15.364秒：10次登录、1140次页面读取、错误0、页面P95 62.83ms；领域连接峰值不超过3，10监控/10历史/10支付首次回查完成、快照清空、周期订单10、后台失败0，进程峰值RSS116732KiB。不是全栈同时峰值或长期容量。
- 加密恢复保留观测计数/缓存高水位、真实修复别名、冷原键、七域冷Inbox/归档及未知副作用；本次小样本RPO4.374秒、RTO42秒。三模式各真实自动重启一次且正常停止0。专用本地容器/卷/网络/合成凭据已清理，未重复运行无关本地套件。

- 本次收口12份Markdown严格UTF-8、385个本地链接、16项映射与9项完成判定检查通过；Git差异检查通过，纯文档不重跑业务测试。

## 2026-10-06 · R7集成、兼容与恢复（实施记录，最终门禁见上条）

### 已完成

- 核对输入HEAD `aa7caca`、干净dev与R6最终成功CI；读取执行计划第3.1、12、13、15节和16项台账，确认现有三种模式切换、加密恢复及专项入口。

### 进行中

- 补齐恢复跨库观测水位门禁；原因是现有恢复只校验归档/冷链接，未比较Adapter计数与Room已应用序号。影响限deployment恢复、隔离夹具及交付文档，不增加领域业务连接池。
- 小步`afc3b3a`、集成`44e7d54`已commit/push；后者快速CI/check成功，合成旧库及恢复apply本地8项14.77秒、远端MySQL87项通过。首轮full三组失败正在修订旧验收夹具，混合场景本身通过；失败详情见R7验收。

### 阻塞与风险

- 无实施阻塞。现有业务部署不升级；不读取真实凭据、不调用真实学校/SMTP/支付、不发布标签或镜像。恢复计数不一致必须拒绝，不能清零或隐式修正。

### 下一步

- 推送R7集成夹具提交并手动运行full；核对16项源码和证据，修复完整组发现的受影响问题后，以最终提交五组/check成功收口。

### 主要文件或模块

- deployment恢复门禁、R7迁移/混合/恢复夹具、deploy集成入口和审计修复验收/运行文档。

### 验证

- 水位门禁真实MySQL专项1项4.95秒通过，覆盖252个owner跨批、缺失/倒退及旧空序号；ruff/OpenAPI/协议生成与文档检查后提交推送。版本0.20.1，无新迁移/Secret/公开API。完整验收尚未开始。
- 44e7d54快速CI：后端345通过/91跳过、MySQL87通过、前端62/浏览器46通过。full首轮业务/兼容旧夹具与R7恢复初始化失败，不视为阶段完成；混合场景15.332秒/2280读取/错误0/3连接峰值已记录。
- 本地专用合成MySQL/Redis/MQ复核T3凭据专项通过（包含同上下文登录门拒绝、独立恢复、迟到认证、发送许可）；监控与恢复夹具继续复核。Windows检出挂载脚本换行/可执行属性差异已限定在本次空测试环境处理，未修改部署语义或触碰业务Secret。
- 修订后本地监控专项通过：2+1池、50并发读取0.6474秒期间续租、协调停止后重建恢复、旧epoch/取消/禁后台。恢复快照回放及apply/读取通过，实际原提醒事件重复消费为false、同slot仅1个job、SMTP连接0，观测/缓存/别名/七域冷索引保留。此本地同库回放只复核夹具；独立目标加密恢复仍以最新full为准。临时换行调整已还原。
- 36b3c48已push并启动第二轮full；继续静态核对发现T4未知余额夹具缺少R2序号、T4/T5多周期夹具在同分钟超过R4预算，已补正式observe及仅隔离可用的分钟推进。保留每日计数/原键/业务断言，不改变生产预算；ruff/diff检查后以新提交重新运行full。专用本地容器/卷/网络/合成凭据均已清理。

## 2026-10-06 · R6完成与最终门禁收口

### 已完成

- 0.20.0完成R6.1/R6.2（AUD-08）：Identity本库LocalSession、Gateway/core静态分派、前端本地身份与学校资料独立加载、404一次兼容、资料迟到/跨账号隔离、离线缓存与关闭监控。旧Me和登录响应保持兼容，无迁移/Secret/池扩容。
- 最终业务提交`f6ca9909afb8821a88a2057655380b48bf6c4194`已push，[Actions37457215860](https://github.com/ChaceQC/elect/actions/runs/37457215860)于19:40:56（Asia/Shanghai）completed/success：前后端/check成功，三组完整验证和publish按quick规则skipped。先前96cef45的固定接口数断言失败已由最终CI覆盖。
- 已同步版本/锁文件、公开35接口及内部54路由、契约/类型/MSW、README/AGENTS及前后端/部署README、计划/台账和运行/验收文档；无AGENT.md。

### 进行中

- 无R6业务实施进行中项；本次纯Markdown收口完成内容/路径检查后提交推送，按路径规则不触发CI，收口SHA在最终回复登记。

### 阻塞与风险

- 无R6实施阻塞。现有部署未升级、真实凭据/学校/SMTP/支付未调用。独立TCP资料进程是合成依赖，不能称为真实学校联调；R7完整集成和目标机长期容量仍待相应阶段验收。

### 下一步

- 按执行计划第13节R7先对照3.1核对16项源码、契约、迁移与证据，再执行独立空库/合成旧库升级、模式切换及恢复。本轮按要求停止于R6，R7未开始。

### 主要文件或模块

- Identity/Gateway会话API、前端SessionProvider/资料与能力入口、契约/MSW、MySQL/进程/浏览器专项及R6文档。

### 验证

- 本地真实MySQL+签名core/HTTP2项3.98秒、TCP子进程停止/恢复及Room缓存/归属/数据库故障1项5.28秒、Linux分派9项2.59秒通过；最终受影响前端组件19项6.02秒、双视口离线/旧后端浏览器5项19.4秒通过。
- 公开契约/MSW3项、规则/类型/生成契约/迁移头/结构目录通过；截图核对资料未知与恢复、缓存stale、学校能力限制和关闭监控，未改布局/CSS。55文件UTF-8与365本地文档链接检查通过；最终GitHub门禁成功，本次文档收口不重跑业务测试。
- 最终CI前端62项、浏览器46项（33.8秒）通过；后端及其隔离MySQL步骤成功。收口7份Markdown的UTF-8、198个本地链接与Git差异检查通过。

## 2026-10-06 · R6会话与学校资料解耦（实施记录，门禁见上条）

### 已完成

- 核对干净dev、输入HEAD bec3504及R5成功门禁，读取R6全部要求和当前Identity/Gateway/前端会话链路。
- R6.1提交96cef45已push；R6.2已完成本地user与profile分离、404一次兼容、资料故障能力限制、缓存/关闭监控保留与跨账号epoch。版本0.20.0，公开35接口与内部54路由；源/契约/锁文件、README/AGENTS、前后端/部署README、计划/台账及运行手册同步，无AGENT.md。

### 进行中

- R6.1新增Identity本库会话DTO/API及Gateway静态路由，保留Me与登录响应；R6.2分开本地身份和学校资料加载，避免Adapter故障阻断缓存页面。兼容新能力版本定为0.20.0，无数据库迁移。
- 重构原因：SessionProvider把完整Me当作登录前提；影响认证上下文、资料展示与学校操作能力判断。保留跨账号缓存清理、请求epoch、CSRF及服务端授权。

### 阻塞与风险

- 无实施阻塞；只在隔离合成环境验证，不升级现有部署、不调用真实学校/SMTP/支付、不处理真实数据。

### 下一步

- 提交推送R6.2最终改动，等待快速CI/check成功并补记实际SHA及门禁；下一业务工作包R7.1迁移/兼容/恢复集成，本轮不开始R7。

### 主要文件或模块

- Identity DTO/API、Gateway路由/契约、SessionProvider、AppShell/AccountContent、学校操作入口、MSW及R6验收文档。

### 验证

- R6.1一次性MySQL、生产2+1池、签名core/HTTP正式入口共2项通过（3.98秒），覆盖Adapter模拟连接失败与恢复、旧Me、禁用/版本/两个到期/撤销/实际退出。Gateway白名单遗漏已修复；OpenAPI/内部DTO/前端类型已生成，前端类型/规则检查通过。尚未视为R6阶段完成。
- Linux隔离容器分派9项通过（2.59秒）；Windows原生缺少Asia/Shanghai时区数据，不调整项目依赖。前端Node24组件失败由项目指定Node22.23.2复核：会话/协议11项通过；后续专项统一使用指定版本。提交前检查README/AGENTS/后端README及契约，无AGENT.md，前端/部署最终文档待R6.2同步。
- 新增前端专项5项通过（222ms）：先本地后profile、503/401分离、404一次兼容、忽略取消的迟到响应与错误用户资料。独立合成HTTP进程停止/恢复、真实Identity/Room缓存、错误归属和实际数据库表不可用503检查1项通过（5.28秒）。双视口1440/375px浏览器2项通过（13.7秒），验证缓存stale、学校能力限制、真实前端关闭监控与CSRF、恢复资料和撤销后登录；截图只含合成数据，未改布局/CSS。
- 首次CI Actions37455259343后端因旧契约固定34接口断言失败（344 passed/81 skipped/1 failed），前端成功；已更新为35并保留唯一名称/路径校验。修正后公开契约/MSW3项2.26秒通过，类型/规则/协议/迁移头检查通过；不沿用失败CI作为完成证据。
- 最后复核受影响会话/监控/支付/旧撤回组件19项通过（6.02秒），双视口离线及旧后端兼容浏览器5项通过（19.4秒）。截图发现的缴费等待文案已改为暂不可用；资料缺失时禁止启用/维持启用的保存，但关闭监控与已关闭设置可保存。55份改动文件UTF-8、365个本地文档链接与Git差异检查通过。

## 2026-10-06 · R5完成与最终门禁收口

### 已完成

- 续接R5中断聊天，0.19.7完成R5.1—R5.3：每请求权威会话验证/60秒条件续期、monitor无写一致性读、monitoring_0010电表key索引、Room三类读取和Payment回查各两个公平槽。原RC/2+1池、学校5/4/1、固定分页、租约/取消/停止边界保持。
- R5.2的ab69df4、R5.3的6e31071及支付测试修正f6bbc23均已commit/push。最终受测提交`f6bbc23a3decfe952eb53e8c9cfe787328068f54`的[Actions37452478328](https://github.com/ChaceQC/elect/actions/runs/37452478328)于18:57:17（Asia/Shanghai）completed/success：前后端/check成功，三组完整验证和publish按quick跳过。
- 已同步版本/锁文件、OpenAPI、迁移头/结构/保留引用清单、README/AGENTS及前后端/部署README、总计划/后端计划/执行计划、16项台账与R5运行/验收手册；无AGENT.md。

### 进行中

- 无R5业务实施进行中项；本次纯Markdown完成记录检查后提交推送，按路径规则不触发CI，收口提交SHA在最终回复登记。

### 阻塞与风险

- 无R5实施阻塞。现有部署和真实业务数据未升级/处理；monitoring_0010需维护窗口且DDL并非无阻塞，新旧领取协议不得混跑。R6/R7、真实学校/SMTP/支付与目标机长期容量仍待相应阶段验收。

### 下一步

- 下一业务工作包R6.1：新增仅依赖Identity本库的GET /api/v1/auth/session，保留旧/auth/me兼容，并验证Adapter故障与真实会话撤销；本轮停止于R5完成。

### 主要文件或模块

- Identity/Gateway鉴权、Monitoring读取/样本索引、公共双槽/心跳、Room与Payment领取/调度、专项MySQL/进程检查、契约/迁移/版本及R5文档。

### 验证

- 最终CI后端345 passed/79 skipped（123.84秒），隔离MySQL75 passed（118.31秒），前端57 passed、浏览器44 passed（32.7秒）；规则、契约、结构/迁移/保留清单、构建/check全部成功。普通入口skip不记通过，真实MySQL单独核验。
- 本地同条件证据：40次会话续期写40→1；monitor普通读取零写锁；20,000样本/100分页读取5,601,124→1,329、约2.02秒→6.5ms；50合成账号其他账号等待11.1秒→约0.03秒、读取P95为9.47ms，100次调用无重复/积压/循环失败。双槽仍为原2+1池，慢Room心跳与Payment续租成功；三模式真实子进程正常停止0。
- 两次早期CI失败分别为保留清单迁移头标题与旧支付测试替身参数，均已修正且由最终CI覆盖。此文档收口只核验UTF-8、路径和Git差异，不重复业务测试；详细数字与模型边界见R5验收。
- 收口同步支付自动更新、低资源执行效率与后台生命周期三份受影响决策，明确当前双槽/空闲周期；执行计划末尾“当前下一步”更新为R6.1。

## 2026-10-06 · R5读取与调度优化（实施记录，门禁见上条）

### 已完成

- 核对输入HEAD `5f2aae8`、干净dev与R4阶段门禁；读取执行计划R5.1—R5.3及当前会话、监控读取、样本、Payment与Room后台入口。
- R5.1小步`8bca533`已提交推送，Actions37447942974快速CI/check成功。R5.2已实现样本索引、空key短路与历史存在性读取，最终Alembic迁移/元数据锁及长期样本对照两项通过；接续中断聊天继续R5.3。

### 进行中

- R5.2小步ab69df4已push。0.19.7的R5.3两个读取槽、按owner及种类轮转、50合成账号一次对照和三种入口停止专项已完成；同步版本/文档，推送最终业务提交并等待快速CI/check。重构范围限读取/调度路径，保持权限、固定快照、租约与副作用边界。

### 阻塞与风险

- 无实施阻塞。保持原2+1业务池及学校5/4/1预算；只在独立合成环境验证，不升级现有部署或处理真实业务数据。新增索引须实际MySQL执行计划及DDL证据，阶段须最新业务提交快速CI/check成功。

### 下一步

- 最终业务提交快速CI/check成功后登记完整SHA与门禁并收口R5；下一业务工作包R6.1新增仅依赖Identity的本地会话API，本次不开始R6。

### 主要文件或模块

- Identity sessions/API、Gateway鉴权、Monitoring queries/samples/迁移、Payment reconciliation/process、Room worker/query_worker/领取仓储及定向验收文档。

### 验证

- R5.1隔离MySQL7项通过（6.22秒）：40次会话写40→1、耗时95.2→64.6ms；10次monitor写/排他锁10→0，读暂停时控制写3.7ms提交。退出/禁用/版本/两个到期竞态全部拒绝复活，首次初始化与快照自洽；Gateway单次会话检查1项通过。R5.1无迁移；README/AGENTS/契约/运行手册已检查，根README版本待整阶段对齐，无AGENT.md。
- R5.2最终两项22.16秒：20,000样本/100分页Handler计数5,601,124→1,329，2.0219→0.0065秒，新索引2.52MiB；实际CREATE INDEX等待读事务元数据锁，含等待0.2672秒，原时间索引保留。结构/迁移目录检查通过。
- R5.3隔离MySQL领取/停止/取消/接管及紧邻历史/支付边界12项21.18秒通过；混合对照与领域/解绑共19项36.78秒通过。50账号100任务无重复/积压/循环失败，其他账号等待11.1秒→约0.07秒，双槽期间读取P95为17.87ms，慢支付实际续租成功。三种入口双槽SIGTERM与drain共6个真实进程27.62秒通过。Windows缺少时区数据的原生失败已由Linux检查容器复核；无依赖扩展。
- R5.2的Actions37450592587前端成功、后端339 passed/74 skipped后在保留引用清单检查失败：Monitoring迁移头标题仍为0009，已同步为0010。该次失败不作阶段通过证据，最终业务提交重新等待全部快速门禁。
- 最后Payment跳过忙owner单项2.85秒通过；ruff、OpenAPI/内部协议/迁移头/结构目录/保留引用清单检查通过，41个改动文件UTF-8与302个本地文档链接检查通过。README/AGENTS及前后端/部署README已同步，无AGENT.md。
- 提交前补回Room同步/余额长等待的每10秒读库心跳；仅复核受影响混合场景与Room三种入口4项，43.01秒通过。最终同场景其他账号11.1秒→约0.03秒，读取P95为9.47ms；慢Room存活心跳与Payment实际续租均成功。既有2+1池与学校预算不变。
- 6e31071已push，Actions37451548564前端成功；后端344 passed/79 skipped/1 failed，旧Payment调度测试替身不接受新增stop参数。已修正替身并强化为两个独立回查槽都能在QR阻塞期间执行，保留停止后的drain；单文件1项2.15秒及ruff通过。本次仅测试/文档修正，重新等待最新提交快速CI/check，不重跑无关本地套件。

## 2026-10-06 · R4完成与最终门禁收口

### 已完成

- 0.19.6完成R4.1—R4.3（AUD-01/AUD-04/AUD-09）：三域受理预算、签名系统用途、601旧别名分批、公平快照回收、180天保留、临时敏感载荷清理、本库冷热归档/去重、原键及历史attempt读取、维护CLI与容量口径、七库加密恢复。
- 最终业务提交`d5faff6065272047e5d33cad3be4730b4b5f4c0b`已push，[Actions37441571064](https://github.com/ChaceQC/elect/actions/runs/37441571064)于17:19:39（Asia/Shanghai）completed/success：前端、后端、check成功；business/compatibility/delivery和publish按quick规则skipped。
- 先前d3e481e的测试长行失败已修正；53c4639的运行因新提交被并发规则取消，只以d5faff6成功门禁收口。同步计划/16项台账/版本/七域迁移/77表引用清单与运行手册；无AGENT.md。

### 进行中

- 无业务实施进行中项；本次仅纯Markdown验收收口，按路径规则不触发workflow，文档提交SHA在最终回复登记。

### 阻塞与风险

- 无R4实施阻塞。现有部署未升级，存量apply、真实身份/学校/SMTP/支付未执行；原始证据和冷标识仍增长，目标机长期容量和R7 full保持待验收。旧镜像若不识别冷标识不能直接回退。

### 下一步

- 下一业务工作包R5.1：应用会话续期节流与监控读取减写，保留实时撤销/一致性和原连接预算。本轮停止于R4完成。

### 主要文件或模块

- 三域受理/查询、Identity/Adapter临时清理、common归档/传输、七域迁移、deployment保留/容量/恢复、前端原键与429、R4验收和运行手册。

### 验证

- 最终CI：后端338 passed/65 skipped（111.59秒），一次性MySQL61 passed（68.03秒），前端57 passed、浏览器44 passed（33.8秒）；契约/类型/构建/结构清单/check成功。普通入口skip不算通过，真实MySQL另记。
- 本地15项R4新行为与紧邻检查通过；20,000快照成员4轮，最后一次含等待3.267秒，实际EXPLAIN选中ix_snapshot_owner_expiry；601别名分3批；旧token、原始样本和数据引用保留。
- 两个独立MySQL的七库dump→AES-GCM→新空库恢复通过，冷标识验证、原键重放及模拟旧消息不重发；D01/E02/E03/DATA unknown和旧Outbox隔离保留。最后逐行载荷修订后归档5项5.34秒通过，相关正式CI全部通过。
- 文档UTF-8、17份文档355个本地链接与Git差异检查通过；本次文档收口只检查文档，不重跑业务测试。

## 2026-10-06 · R4受理、清理与保留归档（实施记录，门禁见上条）

### 已完成

- 核对输入HEAD `736f172`、干净dev与R1—R3完成证据；读取R4全部要求及实际受理、快照、传输和备份入口。
- R4.1/R4.2小步d3e481e已commit/push。R4.3完成77表引用清单、安全会话/暂存清理、本域压缩归档/冷热去重/原键与attempt透明读取、默认dry-run断点CLI、容量采样告警及七库加密恢复。余额601别名改为250条独立事务推进，不阻塞主终态可读；版本0.19.6。
- 七域新head及schema/内部DTO/OpenAPI/前端类型/目录/运行手册已同步，无AGENT.md；保留原样本、历史、订单、同意、审计、unknown和轻量索引，现有部署不变。

### 进行中

- 核对最后差异、提交推送最终R4业务提交并等待快速CI/check；首轮Actions37436415805后端因测试长行E501失败、前端成功，已修正。core新增内部用途登记由52改53；不沿用失败门禁结论。
- 最后资源复核将传输归档/恢复校验改为仅批量选ID、逐行载入载荷，避免200个大行同时驻留128MiB维护进程；该修订单独提交推送并以其最新CI为阶段门禁。

### 阻塞与风险

- 无实施阻塞；仅隔离合成环境，不读取真实凭据、不处理现有业务数据或升级部署。原始样本/历史/订单/授权/审计与未知副作用证据保留，长期容量不能声明永久有界。

### 下一步

- 最终业务提交CI成功后以纯Markdown登记R4阶段完成；下一具体业务工作包为R5.1会话续期节流与监控读取减写，本轮不实施R5。

### 主要文件或模块

- Room balance/query_jobs、Monitoring scheduler/snapshot_cleanup、Payment qr、Identity临时记录、公共Outbox/Inbox、领域迁移、部署维护/备份恢复及R4验收。

### 验证

- R4.1生产2+1池隔离MySQL4项通过（5.57秒）；紧邻支付后余额终态4项通过。R4.2专项及原快照合计9项通过，其中旧共享锁夹具修正为真实分页完整父行后单项2.46秒通过；首轮20,000成员仅计SQL耗时0.257秒，原始20,001样本保留，完整调度计时见下一条。前端原键/429等10项、typecheck、eslint、后端ruff及生成清单通过。未运行真实学校/SMTP/支付。
- 后续完整计时：20,000成员4轮含调度等待3.276秒，6,104.5成员/秒；601别名3批独立提交。R4新增15项MySQL行为及紧邻检查按文件通过，最后预算/余额/归档13项16.67秒，旧QR/归档/快照7项22.97秒，Outbox新增边界与临时清理3项3.83秒。两个独立MySQL的真实七库dump→AES-GCM→新空库恢复再次通过，重复模拟副作用0、D01/E02/E03/DATA unknown保留、损坏密文拒绝。
- Edge新增429浏览器1项12.3秒通过，断点/预算单元3项0.80秒；相关core/缓存/传输/结构共22项通过，新增路由登记修正后单项2.38秒。前端lint/typecheck通过；Windows Node24 contract:check子进程入口限制交由正式Node22 CI核对，不修改无关工具链。

## 2026-10-06 · R3完成与验收收口

### 已完成

- 续接R3聊天，确认当前dev及origin/dev均为`5beeb0b437dd292376c4951fe2aa344aca0c7887`且工作区干净。该提交已修正旧解绑并发测试的心跳上下文，前次诊断/健康/进程恢复源码与定向证据沿用0.19.5，不新增业务改动。
- 核对[Actions37431544313](https://github.com/ChaceQC/elect/actions/runs/37431544313)：2026-10-06 15:48:59（Asia/Shanghai）completed/success，前后端/check成功，business/compatibility/delivery和publish按quick跳过。R3.1—R3.3及AUD-12原生线程退出联动完成。
- 同步执行计划、总计划、后端计划、16项台账与R3验收。前端README版本对齐现有package.json的0.19.5，部署README补记现有workflow的纯Markdown例外；根README、AGENTS和后端README已覆盖当前行为，无需追加流水，仓库无AGENT.md。

### 进行中

- 无业务实施进行中项；本次仅纯Markdown文档收口，检查后commit/push，按路径规则不触发CI，收口SHA在最终回复登记。

### 阻塞与风险

- 无R3实施阻塞。现有部署未升级，业务存量未apply，未读取真实凭据或调用学校/SMTP/支付。R7 full、完整组合升级/恢复和目标机长期容量保持未执行，T阶段未验收边界不变；R4—R7未开始。

### 下一步

- 下一业务工作包R4.1：Room余额刷新、Monitoring立即采集、Payment二维码三域受理预算，覆盖新幂等键限额、旧键重放免扣与拒绝无持久残留；本轮停止于R3完成。

### 主要文件或模块

- PROJECT_PROGRESS.md、docs/审计修复执行计划-2026-10-06.md、docs/总实施计划.md、docs/后端实施计划.md、docs/acceptance/审计修复/README.md及R3诊断健康与失败恢复.md、frontend/README.md、deploy/README.md。

### 验证

- 最新CI后端335 passed/50 skipped（99.55秒），一次性MySQL46 passed（38.95秒），前端56 passed（7.59秒），浏览器43 passed（31.1秒）；规则/契约/构建与check成功。普通入口skip不计入通过，隔离MySQL另记。
- 既有诊断9项、退出/健康36项、三模式容器恢复及MQ断连65秒专项证据保留。本次8份Markdown的UTF-8、147个本地链接、版本/阶段/CI引用一致性及Git差异检查通过，不重跑已通过的测试。

## 2026-10-06 · R3诊断、健康与失败恢复（实施记录，门禁已在上条收口）

### 已完成

- 输入HEAD `7f09761`、干净dev；0.19.5按R3完成AUD-16/AUD-14/AUD-07源码，并补齐AUD-12原生OCR退出保障。R3.1小步`f757a273bd30ab040ab894f128bc1c865be46972`已push，Actions37424601225前后端/check成功，三组完整验证与publish按quick跳过。
- 统一循环tick、持久成功、在途续租、连续失败/降级与双监控槽；统一三模式fatal、原预算drain、最终5秒退出及恢复false。同步standalone Compose宽限，完整compatibility增加三模式自动重启检查；无业务表迁移/连接池/学校并发扩容。
- 真实子进程退出与可控时钟36项通过；一次性MySQL三种入口容器各自动重启1次，旧epoch拒绝、接管完成，模拟D01/DATA各1次且unknown保留，正常停止0。实际MQ断开65秒仍HTTP200/degraded，恢复ready，重启0次。

### 进行中

- 最终健康边界修订后三模式容器再次通过，fatal原因为BUSINESS_FAILURE_BUDGET；静态/生成清单及文档检查通过。健康/退出源码已push，当前等待旧夹具修正后的最新快速CI/check成功。
- `f4ae58d`已push，Actions37430299068前端成功，后端334 passed/50 skipped/1 failed：旧解绑并发测试用普通Mock替代心跳，不支持新增的在途上下文，循环未进入而超时。改为真实独立Heartbeat，保留慢历史时控制继续推进与单次调用断言，并增加在途记录断言；重新等待修正提交CI，不沿用失败结果。
- 修正后的解绑文件在WSL断网容器中3 passed（1.88秒），ruff与Git差异检查通过；本次只修改夹具与验收记录，未重跑无关本地套件。
- 重构原因是普通SELECT 1掩盖业务失败及角色退出不驱动进程退出；只调整公共生命周期、领域后台入口和在途健康，不改变七域持久权威与副作用栅栏。

### 阻塞与风险

- 无实施阻塞。只使用隔离合成上下文/数据库/进程及MQ，未读取真实凭据，未升级现有部署；T阶段真实学校/SMTP/支付及目标机长期容量仍按既有状态待验收。无AGENT.md。

### 下一步

- 推送最终R3业务提交并确认快速CI/check成功，再用纯Markdown补记证据；下一业务工作包为R4.1三域受理预算，本轮止于R3。

### 主要文件或模块

- backend/services/common/、core/、领域后台/历史/支付/OCR，R3子进程与容器夹具，deploy/compose.yaml及定向入口，后台决策/运行手册与R3验收。

### 验证

- 诊断9项通过；最新退出/健康36项（29真实子进程＋7可控时钟）通过，109.75秒。此前相关生命周期/领域/core/监控/OCR回归及修正后的41项通过；实际三模式MySQL恢复和MQ故障结果见docs/acceptance/审计修复/R3诊断健康与失败恢复.md。最终业务CI尚待执行，不以f757a27代替最终门禁。

## 2026-10-06 · R2完成与验收收口

### 已完成

- 完成0.19.4的R2.1—R2.4：OCR真实单线程/有界排队；余额owner序号/三个写入口/成功与错误分离；历史90秒预算、45秒租约与10秒续租、批量原子提交；支付后失败余额任务结束跟踪及旧调度维护CLI。
- 同步school_0007/room_0006增量迁移及清单、内部DTO/契约、公开余额时间语义、前后端/锁文件版本、README/AGENTS/架构/计划/维护和验收文档。无AGENT.md，依赖未升级。
- 最终业务/测试提交`83a7edbc577117b6c2625725d7e06de7e727c986`已push，[Actions37422862798](https://github.com/ChaceQC/elect/actions/runs/37422862798)前后端/check成功，三组完整验证及publish按quick跳过。此前失败的旧夹具已同步并经定向21项验证，不沿用失败提交验收。

### 进行中

- 无业务实施进行中项；本条为纯Markdown验收收口，按路径规则不触发CI，收口SHA在最终回复登记。

### 阻塞与风险

- 无R2实施阻塞。AUD-12不可终止原生计算的实际进程退出联动依计划留R3；现有部署未升级，业务存量未apply，真实身份/学校/SMTP/支付未使用。R3—R7保持未开始。

### 下一步

- 下一业务工作包R3.1：core分派边界增加领域/请求关联的脱敏诊断，再统一健康语义和进程退出；本轮停止于R2完成。

### 主要文件或模块

- backend/services/school_adapter/、room/、payment/、common/、backend/tests/、deploy/test-query-resources.sh、版本/契约/迁移清单与docs/acceptance/审计修复/R2执行时间与终态边界.md。

### 验证

- 最终CI：后端297 passed/50 skipped、一次性MySQL46 passed；前端56 passed、浏览器43 passed，契约/构建/check成功。本地OCR9项/真实模型离线2项、R2 MySQL12项、预算/core/后台/支付调度24项通过；已完成13份文档265个本地链接及Git差异检查。
- 仅运行隔离合成环境；OCR真实模型用合成图、network=none，进程峰值169.7MiB。临时容器/网络已清理，WSL保留。Windows原生tzdata/Node限制已通过WSL/规定Node22 CI验证区分，未改无关环境；R7 full及部署验收未执行。

## 2026-10-06 · R2执行、时间与终态边界（实施记录）

### 已完成

- 核对输入HEAD 7f580bc和干净dev；完成0.19.4的R2四项源码、两项增量迁移、内部DTO/公开语义、维护CLI、版本/契约/设计/运行手册同步。无AGENT.md。
- OCR小步ac3166f已commit/push，Actions37420293600成功；其余改动准备commit/push并等待最终CI。
- b5691f5已push，Actions37422264625前端成功，后端因三个旧测试文件仍模拟旧read/无序号缓存而7项失败；已将夹具同步新内部契约，相关21项/ruff通过，并保留房间精确匹配、C02失败保留余额与缓存质量断言，补旧基线/同步失败不污染余额断言。实际入口12项MySQL专项已通过；修正后重新等待CI，不沿用失败提交退出阶段。

### 进行中

- R2专项已通过；正在核对最终差异与最新业务提交CI。四项源码、隔离验证、阶段CI及部署分别记录。
- 重构原因是调用方与真实执行生命周期、三个写入口的时间语义不一致；仅调整上述执行及仓储边界，不扩大线程、连接或学校预算。

### 阻塞与风险

- 无实施阻塞。OCR不可终止线程的进程退出联动依计划留R3；现有部署和业务数据不自动处理。

### 下一步

- 推送最终业务提交并确认快速CI/check成功，再以纯Markdown补记真实证据。下一业务工作包R3.1 core分派脱敏诊断，本轮不开始R3。

### 主要文件或模块

- backend/services/school_adapter/、room/、payment/、common/及对应定向测试、内部契约、迁移清单、审计验收文档。

### 验证

- OCR9项、断网真实模型2项通过（进程峰值169.7MiB）；一次性MySQL首轮45项，补充实际Adapter入口后的R2专项12项通过；预算/core分派/后台/支付调度24项通过。ruff、OpenAPI/内部DTO、schema catalog、迁移清单通过。具体结果及本机Windows tzdata/Node工具链限制见R2验收；前端和最终代码以CI门禁确认。现有部署/业务存量及真实学校/SMTP/支付未操作。

## 2026-10-06 · R1完成与验收收口

### 已完成

- 0.19.3修复AUD-10/AUD-11：历史直接根关系传播全部窗口终态，提供默认dry-run/分批apply/游标续扫；Identity上下文持锁执行门1+2/250ms、后台繁忙跳过、获取/释放异常连接失效。
- 同步前后端工程/锁文件、OpenAPI版本及生成器、README、AGENTS、架构/契约/执行计划、维护手册与R1验收台账。无新增迁移，未改依赖；不存在AGENT.md。
- 业务提交`f5d433fc00f26b6d3c011e0689703a6f741b7822`已push到origin/dev，[Actions37419320433](https://github.com/ChaceQC/elect/actions/runs/37419320433)成功：前后端两组和check成功，三组完整验证及publish按快速规则skipped。R1专项和阶段门禁已满足。

### 进行中

- 业务实施无进行中项；本条及完成状态为纯Markdown验收收口，按路径规则不触发CI，收口SHA与push状态在最终回复登记。

### 阻塞与风险

- 无实施阻塞；现有部署未升级、业务存量未apply，真实学校/SMTP/支付未调用。R2—R7未开始。

### 下一步

- 下一业务工作包为R2.1：为OCR建立真实计算执行槽，修复调用方超时后释放并发额度的问题；本轮停止于R1完成。

### 主要文件或模块

- backend/services/room/、backend/services/identity/、backend/tests/、deploy/test-query-resources.sh、版本/契约文件、docs/acceptance/审计修复/和docs/runbooks/历史合并修复与登录执行门.md。

### 验证

- 真实一次性MySQL8.4.6：34 passed（31.86秒），覆盖多窗口/失败/配额/存量、生产2+1池、慢调用时会话读取、取消/释放异常和双进程锁；无业务Secret/卷/学校请求。
- 执行门/维护CLI/后台定向单元20 passed，core生命周期4 passed；改动文件ruff、git diff --check通过，容器已清理。OpenAPI版本生成器已同步，OpenAPI/schema catalog/migration manifest复核通过；13份Markdown本地链接检查通过。最新业务SHA的远端CI/check已成功，R7 full和现有部署验收未执行。

## 2026-10-06 · R0完成与纯Markdown CI验收

### 已完成

- R0基线、七域源码迁移头、16项状态台账、隔离入口/生产2+1池参数、存量与证据边界已完成；本轮未修改业务代码，R1—R7均未开始。
- 最终CI配置提交`7d011432c7cb24cfdec9bb3389152d551cd36e6c`已push，[Actions37417297648](https://github.com/ChaceQC/elect/actions/runs/37417297648)成功：前后端两组及check成功，三组完整验证与publish按预期跳过。此前R0基线c9f527d也已通过，证据见docs/acceptance/审计修复/R0基线与验证边界.md。
- 按用户最终更正使用Actions跳过纯Markdown分支push，AGENTS恢复输入基线；文档可正常补记，不采用“CI后禁止更新文档”的方案。main PR、标签及手动完整门禁保留。

### 进行中

- 业务实施无进行中项；本条及完成状态为纯Markdown验收收口，最终push的SHA及无Actions运行观察在交付回复说明，不伪称又一次CI成功。

### 阻塞与风险

- R0无阻塞。WSL已按要求保持运行，容器总数0，无其他项目容器需要关闭；真实学校、SMTP、支付、存量业务数据及业务部署未操作。R1真实MySQL故障验证仍待实施。

### 下一步

- 下一工作包为R1.1：修复finish_sync历史合并终态传播并提供默认dry-run存量命令，再做R1.2生产2+1池登录执行门；本轮停止于R0。

### 主要文件或模块

- docs/acceptance/审计修复/、docs/审计修复执行计划-2026-10-06.md、docs/总实施计划.md、docs/README.md、PROJECT_PROGRESS.md；已通过CI的配置为.github/workflows/check.yaml。

### 验证

- 七域迁移图清单检查通过；actionlint和7项现有CI门禁检查通过；文档UTF-8、路径及Git差异检查通过。最后验收提交只包含.md，push后以Actions列表/check-runs核对未触发行为；源码/配置以7d01143的实际绿色结果为依据。

## 2026-10-06 · 更正为Actions跳过纯Markdown提交

### 已完成

- 按用户最终更正，撤回上一条新增的“CI通过后禁止回填文档”规则，AGENTS恢复本轮开始时内容；改在.github/workflows/check.yaml的push事件添加paths-ignore，仅所有变更均为.md时不触发workflow。
- 含代码、配置、锁文件、契约JSON/YAML或图片仍运行；不整目录跳过docs。main PR、版本标签和手动完整门禁不变，避免PR必需check因路径跳过挂起。
- 同步CI决策、GitHub流程、部署说明、审计修复计划和R0验收口径：纯文档收口记为未触发，保留最近业务/配置提交成功证据，不伪造success或掩盖失败。上一条文档冻结方案已被本条取代。

### 进行中

- R0专项已完成；本轮workflow配置变更需要定向静态检查及本次push快速CI，通过后用真实纯Markdown验收提交核对未触发行为并完成R0交付。

### 阻塞与风险

- 无实施阻塞；本次含workflow变更，不能按纯文档跳过自身CI。原16项业务修复仍未开始，版本和业务部署不变。

### 下一步

- 完成actionlint、现有CI门禁定向检查及本次配置提交的远端CI，再补记成功证据并核对纯Markdown提交无运行；随后下一业务工作包为R1.1，本轮不提前实施。

### 主要文件或模块

- .github/workflows/check.yaml、AGENTS.md（撤回本轮新增规则）、docs/decisions/CI并行验证.md、docs/GitHub协作与合并流程.md、docs/Docker部署配置说明.md、docs/审计修复执行计划-2026-10-06.md、docs/acceptance/审计修复/R0基线与验证边界.md、PROJECT_PROGRESS.md。

### 验证

- actionlint通过，现有CI门禁/镜像拒绝路径7项检查通过，git diff --check通过；AGENTS与98da28e基线无差异。不在本机重跑全量业务；当前WSL保持运行，启动后容器总数0，无其他项目容器需要关闭。

## 2026-10-06 · CI成功后停止文档回填

### 已完成

- 按用户“修正AGENTS，ci通过后，不要再更新文档了”的要求，明确本次交付文档和本地验证结果在提交前同步；CI成功后只在最终交付回复记录最新SHA、Actions链接和阶段完成结论，不再追加验收文档提交触发新CI。
- 同步GitHub流程、审计修复计划和R0证据的交付口径；保留此前c9f527d已经通过的历史证据。用户提出跳过纯文档CI作为替代方案，本轮采用前述文档冻结方案，Actions场景与必需check保持原规则。
- README产品/启动入口和其他子目录README不受影响；本次直接修改全仓AGENTS规范，无AGENT.md需要同步。

### 进行中

- R0专项与原基线CI已通过；本次用户新增规范修正随最终提交接受快速CI，最新结果以本轮交付回复及对应Actions为准。

### 阻塞与风险

- 无实现阻塞。最终提交的远端CI未提前宣称成功；失败时实际修复并重新提交，成功时不回填文档。

### 下一步

- 提交推送本次规范修正，等待最新SHA的快速CI/check通过后仅在交付回复确认R0完成；下一业务工作包仍为R1.1历史合并传播与存量命令，本轮不开始R1。

### 主要文件或模块

- AGENTS.md、docs/GitHub协作与合并流程.md、docs/审计修复执行计划-2026-10-06.md、docs/acceptance/审计修复/R0基线与验证边界.md、PROJECT_PROGRESS.md。

### 验证

- 本次只做规范文字、链接、UTF-8和Git差异检查，不新增业务测试；R0已执行的源码迁移头、16项映射和隔离边界检查见下条及验收记录。CI通过后不再补写本条。

## 2026-10-06 · 审计修复 R0 基线与验证边界

### 已完成

- 按用户本轮要求执行R0.1/R0.2：冻结输入HEAD `98da28e59e03c4e50049e7ee1181be1496e69d27`，起始dev工作区干净；对比审计基线只增加文档，业务源码、部署和CI实现未变化。
- 建立docs/acceptance/审计修复下的16项状态台账及R0基线记录，核对七域实际Alembic head与构建清单一致。16项业务修复均为未开始，不把R0准备工作计为整改。
- 核对一次性MySQL入口及生产建池入口：辅助测试池8+0、生产函数裸默认2+3、core/combined显式2+1；R1连接预算验证必须显式2+1并使用create_database。
- 明确脱敏摘要、Git忽略的原始产物目录、存量dry-run/apply与恢复边界；不新增迁移、不修改业务契约或产品版本。
- 同步执行计划、总计划、文档索引和审计报告的修复台账入口。README、AGENTS和子目录README无产品/启动/规范变化，无需调整；仓库没有AGENT.md。
- 按用户追加要求启动Ubuntu-24.04并以隐藏WSL会话保持运行（本次Windows PID6460）；Docker29.1.3/Compose2.40.3可用。已核对Docker容器总数为0，无其他项目容器需要关闭；后续本项目检查前再次核对非本项目容器。
- R0基线提交`c9f527d5eee1a9e9d79dd269adf99c17a0174f80`已push至origin/dev，[Actions37415699035](https://github.com/ChaceQC/elect/actions/runs/37415699035)成功：前后端两组success，business/compatibility/delivery按预期skipped，check成功，publish跳过。对应证据已登记，不把quick视为R1修复或真实学校验收。

### 进行中

- R0专项核对和基线提交门禁均已通过，本条为验收证据收口；收口提交自身仍按最新SHA核对CI后才最终退出R0。R1—R7未开始。

### 阻塞与风险

- R0文档交付无阻塞；最初WSL/Docker停止，现按用户要求启用WSL内Docker，Windows desktop-linux仍不是本轮检查入口。现有检查镜像未按当前SHA验证，R1须使用独立LF源码及对应test镜像；不将历史部署记录视为当前健康状态。
- 未读取现有业务数据或凭据；本轮仅启动WSL基础环境，未启动/升级业务部署，未运行学校、SMTP、支付及本地业务测试。基线远端快速CI已实际通过，最终收口提交不能沿用旧SHA结果。

### 下一步

- 下一业务工作包为R1.1历史合并终态传播与存量修复入口，再做R1.2登录有界执行门。本轮仅完成R0证据收口及该最新提交CI核对，不提前修改R1代码。

### 主要文件或模块

- docs/acceptance/审计修复/、docs/审计修复执行计划-2026-10-06.md、docs/总实施计划.md、docs/README.md、docs/security/架构性能与安全审计-2026-10-06.md、PROJECT_PROGRESS.md。

### 验证

- Python3.12.10下使用uv离线且不安装依赖运行迁移清单`--check`，七域源码head与清单一致；仅检查迁移图，未连接数据库或执行迁移。
- 已检查Git基线差异、隔离脚本挂载/网络/清理范围、公开生产池参数、CI场景以及原始产物/凭据忽略规则；7份文档UTF-8、203处本地链接、16项状态覆盖和git diff --check通过。提交/Actions结果登记在R0验收记录。

## 2026-10-06 · 审计修复计划交付门禁修正

### 已完成

- 按用户最新要求取消审计修复计划的旧“不push”限制，R0—R7统一要求每个可验证小步commit后push、阶段最新提交CI及check通过才可完成阶段；R7最终提交另须五组完整验证成功。
- 明确本地验证可使用用户提供的真实身份进行学校认证和本人只读查询，凭据仅在专用进程内存解析；其他操作沿用既有目标和范围授权，合成故障/压测/恢复保持隔离。
- 已核对README、AGENTS及文档索引：本次仅细化该计划的执行要求，既有全局Git/CI规则与文档导航不变，无需修改；无AGENT.md。此前条目中的不push记录为历史状态，以本条和修订计划为准。

### 进行中

- 本次文档修订准备提交、push并核对最新提交CI；R0—R7业务实施未开始。

### 阻塞与风险

- 文档修正无阻塞；远端CI结论以对应提交的实际Actions运行结果为准。

### 下一步

- 完成本次文档提交的push与CI检查；用户明确开始修复后执行R0基线核对，按阶段门禁推进R1历史合并传播和登录执行门。

### 主要文件或模块

- docs/审计修复执行计划-2026-10-06.md、PROJECT_PROGRESS.md。

### 验证

- 仅进行UTF-8文档读取、旧限制及阶段门禁一致性检查和Git差异检查；不运行本地业务测试，不读取真实凭据，不启动或调整部署。远端CI结果在交付回复中提供对应提交与运行链接。

## 2026-10-06 · 审计修复详细执行计划

### 已完成

- 按用户“再写一份详细的修复执行计划”要求，新建docs/审计修复执行计划-2026-10-06.md，将AUD-01至AUD-16映射到R0—R7及具体工作包，明确依赖、实现顺序、涉及模块、最小验收和建议提交单元。
- 写明历史合并存量修复、登录有界持锁执行、OCR真实计算槽、余额观测序号、历史续租、支付后失败终结、诊断/健康/协调退出、三域受理配额、快照清理、热冷归档去重、查询调度优化和兼容本地会话API方案。参数均标为拟实施基线，不冒充现有代码或实测结果。
- 对齐请求映射“代码七天到期”和“公开幂等至少180天”冲突，明确不能直接按七天清理；单列unknown、发送标记、原始样本、归档校验、备份恢复与存量命令的保护条件。
- 同步文档索引、总实施计划入口及审计报告的执行计划链接。当前仍只写文档，未修改业务代码、契约实现、版本、部署或数据，也未执行测试/迁移；沿用本对话不push要求，仅本地提交。
- 根README已有总文档入口，AGENTS开发规范和当前实现没有变化，二者无需改写；未发现AGENT.md。

### 进行中

- 修复执行计划已编写；R0—R7实施未开始，16项发现保持未整改。

### 阻塞与风险

- 计划编写无阻塞。真实整改、存量apply、现有环境升级和发布尚未执行；拟定配额、容量和故障参数需要按计划在隔离环境验证，不能直接称为生产验收结果。
- 归档必须维持至少180天幂等及热冷去重，当前不删除任何原始业务证据；现有学校/支付/SMTP和目标机长期容量的待验收边界不变。

### 下一步

- 用户明确开始修复后，先按R0核对当时HEAD和生产池参数，再执行R1.1历史合并终态传播与R1.2登录有界执行门，并准备相应隔离MySQL检查；不自动push或部署。

### 主要文件或模块

- docs/审计修复执行计划-2026-10-06.md、docs/README.md、docs/总实施计划.md、docs/security/架构性能与安全审计-2026-10-06.md、PROJECT_PROGRESS.md。

### 验证

- 本轮只检查计划内容、工作包覆盖、文件链接、UTF-8和Git差异，不运行计划中的命令、内存复现、业务测试或构建，不读取真实Secret。
- 5份文档UTF-8解码、16项AUD映射、R0—R7八阶段、17个建议提交单元、186处相对链接/源码行号范围及git diff --check检查通过；另核对OCR失败通知到R3的跨阶段验收和冷归档回退限制。仅做文档本地提交，不push。

## 2026-10-06 · 两轮架构、性能与安全审计合并文档

### 已完成

- 按用户“结合上次的，一起写入文档（不push）”要求，将源码基线 `2e92ec8947568559eb65973f21df6278eac87e71`、版本0.19.2上的第一轮9项与第二轮7项发现合并为独立审计报告，统一编号AUD-01至AUD-16，保留触发条件、影响、源码位置、建议和验证边界。
- 记录深入审计中已执行的3项纯内存复现：历史合并请求丢失终态、登录命名锁连接占满后嵌套取连接、OCR协程超时后底层线程重叠。注明原函数提取、模型条件和实际输出，不把它们描述为真实MySQL、真实OCR或生产故障验证。
- 同步docs/README.md索引与日期，在旧安全审计报告增加后续报告入口，保留SEC-01/02/04忽略、SEC-03/05修复的历史范围及支付退避更正。没有修改业务代码、配置、版本或运行环境。
- 检查根README、AGENTS及子目录文档的影响：根README已有文档总索引，产品、架构实现与开发规范没有变化，README/AGENTS无需改写；仓库无AGENT.md。本轮Git交付限制为仅本地提交，不执行push。

### 进行中

- 两轮审计结论已落入文档，暂无正在实施的业务修复；16项发现均尚未整改。

### 阻塞与风险

- 文档整理无阻塞。AUD-10历史合并请求卡住及AUD-11登录连接池互相等待建议优先修复，其余按报告证据和条件安排；尚未获得业务整改或部署授权。
- 三项复现的纯内存结果不代表真实MySQL并发、真实OCR峰值或现有部署状态；历史学校/邮件/支付与长期容量验收范围保持原状。用户明确要求不push，远端不会随本地文档提交更新。

### 下一步

- 以合并报告为依据确认AUD-10/AUD-11的整改范围，先确定历史卡住请求的存量处理要求和登录锁资源方案；获得实施授权后再修改代码并做隔离定向验证。

### 主要文件或模块

- docs/security/架构性能与安全审计-2026-10-06.md、docs/security/全量代码安全审计-2026-10-05.md、docs/README.md、PROJECT_PROGRESS.md。

### 验证

- 本轮仅整理审计文档，不重跑内存复现、业务测试、构建或压测，不连接真实学校/SMTP/支付，不读取实际Secret。
- 4份文档UTF-8解码、16项连续编号、3项复现记录及144处相对链接/源码行号范围检查通过，git diff --check通过；本地提交仅包含本轮4份文档，不执行push。

## 2026-10-05 · 企业微信MWEB源码分支实际试验

### 已完成

- 按用户明确“试试”的要求，使用项目auth.txt在进程内完成学校认证，唯一匹配原指定寝室；调用前后D04待支付列表均为空。
- 以1.00元、MWEB、同时含MicroMessenger和wxwork的安卓UA、学校Origin/Referer，向源码拼接的/api/api/wx/pay发送一次真实请求。已匹配wxZF的企业微信判断条件，30秒后ReadTimeout，没有HTTP状态、业务响应或mwebUrl；未付款、未自动重试。
- 本地独立work-wechat发送标记保留本次结果，与已有Native原单和此前未知MWEB尝试分开保存；不清除旧台账。同步源码排查和脱敏分类记录，正式页面/部署/版本未变，README/AGENTS/子目录README无需调整，无AGENT.md。

### 进行中

- 本次指定分支试验已完成；H5唤起仍未取得有效链接。

### 阻塞与风险

- 本次接口结果unknown；待支付空列表不证明未建单。企业微信UA只复现前端分支条件，项目CAS/SDGL身份不等同于企业微信OAuth身份，无法据此次超时确定学校后端原因。

### 下一步

- 取得学校实际企业微信电费入口或该MWEB接口的有效响应/错误证据后，再继续核对认证和参数要求；当前不自动重复建单，对已有尝试保留未知结果。

### 主要文件或模块

- docs/decisions/手机微信支付源码排查.md、docs/acceptance/school/2026-10-05-mobile-payment.json；Git忽略的本地企业微信分支诊断。

### 验证

- 项目真实身份认证和D04前后查询成功；一次企业微信MWEB请求30秒ReadTimeout，无付款。检查脱敏JSON、文档差异和git diff --check后提交推送dev，未运行全量测试或变更部署。

## 2026-10-05 · 全程手机请求头与学校支付源码排查

### 已完成

- 根据用户要求将同一原单E01–E04全程保持安卓UA、移动标识和对应页面/图片请求头；四步200，逐步核对真实发出的请求，E02/E03本轮各一次，未再调用phonePay。得到新Native码后更新临时页并核对编码，用户安卓重试仍为出现确认但未打开。
- 直接下载学校入口引用的主包、vendor及主包列出的55个页面分包，共57份JS、无下载失败；忽略大小写并排除base64噪声后，追踪接口声明、请求封装与按钮绑定。
- 唯一MWEB业务调用为中文详情页wxZF：企业微信传MWEB并读取mwebUrl，但确认按钮实际绑定quzhifu/phonePay；baseUrl加/api/wx/pay形成/api/api/wx/pay。未找到JSAPI业务请求，vendor的requestPayment仅为平台API名列表。另一支付展示页仅导航成功页，不作为真实实现证据。
- 新增docs/decisions/手机微信支付源码排查.md，同步学校API与脱敏分类记录。学校完整JS快照和私有票据均保留Git忽略目录，票据继续DPAPI加密；未修改正式前后端/部署/版本。README、AGENTS和子目录README无产品/架构/流程变更，无需同步；无AGENT.md。

### 进行中

- 本轮手机头与源码排查已完成；仍未取得可用H5/JSAPI或安卓收银台，正式产品不接入未经验证的按钮。

### 阻塞与风险

- 学校服务端源码不可见，公开前端只能确认调用和未调用分支，不能证明服务端没有其他接口。学校旧掌上财务说明针对学杂医保费，不直接当作宿舍电费入口。
- 本轮复用同一电费订单，但学校支付表单可能生成不同流水；保留每轮记录，不重放未知请求，不再自动建单或付款。

### 下一步

- 若继续，定位学校真实可用的微信公众号/企业微信电费页面入口，核对其实际下单和唤起链路；已有单仅进行明确范围内的核对，不根据SDK名称、普通手机UA或猜测路径扩展业务写入。

### 主要文件或模块

- docs/decisions/手机微信支付源码排查.md、docs/学校对接API文档.md、docs/acceptance/school/2026-10-05-mobile-payment.json；本地完整手机头和静态源码诊断。

### 验证

- E01–E04全程手机头的真实请求均200，二维码可解码，用户真机反馈仍失败；未自动付款。57份公开JS的接口、模块和模板调用链核对完成，未执行其代码。
- 检查文档、脱敏JSON、路径、Git忽略和git diff --check后提交推送dev；未运行全量测试、创建新电费订单或变更部署。

## 2026-10-05 · 手机支付继续尝试与真机入口

### 已完成

- 用户明确要求继续尝试后，再次用项目身份和指定寝室查询待支付列表；另一条 /api/wx/pay 的 MWEB 请求一次，返回 HTTP 404，前后列表均为空。保留首轮 /api/api/wx/pay 的未知结果。
- 对同一指定寝室、1.00 元调用一次学校在用的 phonePay，成功取得支付页；E02/E03 各一次后取得并解码原生微信付款码。没有自动付款、绑定或邮件操作，各阶段发送标记防止误重跑；成功票据、HTML、支付会话与二维码保存为本地 Windows 用户级 DPAPI 密文。
- 同一原单以安卓、iPhone、微信、企业微信 User-Agent 只读访问，均为扫码页，没有发现 H5/JSAPI 参数；学校 banknh.js 及内联脚本仍走扫码和显示二维码控件。
- 准备只绑定当前 WLAN 的临时页面，提供原生 scheme 与 Android Intent 两种按钮，均复用该原单。随机访问路径、no-store、无原始访问日志、1小时退出；本轮计划于23:04停止。页面只在内存生成，学校凭据不进入页面，未把临时票据/地址写入仓库。
- 用户在安卓系统浏览器/Chrome 实测付款按钮出现打开确认，但确认后未打开；新增同页 `weixin://` 无订单对照后，用户确认能打开微信。核对实际 href 与原生二维码完全一致、Intent 保留原 URI 且无额外空白/fragment；当前 IP 页的普通唤起可用，Native 付款 URI 未能打开收银台，不能归因为本次未使用的 H5 商户域名校验。
- 更新学校 API 与分类记录。正式前后端、版本、README/AGENTS/子目录 README 和部署均无行为变化；仓库无 AGENT.md。

### 进行中

- 本轮接口、原订单二维码及安卓真机对照已完成；付款唤起失败，正式产品暂不接入实验按钮。H5/JSAPI 能力仍待学校有效入口或参数支持。

### 阻塞与风险

- 官方 Native 通道不支持点击 code_url；临时按钮只作实机兼容性验证。H5 两条已知路径分别超时/404，尚无可用官方 H5 链接。最初未知尝试和后来成功的 phonePay 原单分别保留，不混同状态，不重复创建后续订单。

### 下一步

- 在学校提供可用 H5 链接及授权域名，或有效 JSAPI 参数后，继续使用明确关联的订单验证移动付款。当前保持二维码流程；后续如核对本轮原单，仅执行只读查单，不把未知 MWEB 结果清除或自动重新建单。

### 主要文件或模块

- docs/学校对接API文档.md、docs/acceptance/school/2026-10-05-mobile-payment.json；本地 test-results/mobile-payment-20261005/ 诊断与临时服务（Git 忽略）。

### 验证

- 真正的项目凭据认证、D04 查询、直接 MWEB 的404、D01/E01/E02/E03/E04 与二维码解码已完成；四组 UA 只读对照通过。
- 临时页面及二维码本机 HTTP 200，no-store 和按钮存在，页面不含学校 Bearer/prePayId。用户真机证实同页普通微信唤起成功、付款 URI 未打开；没有收银台/付款成功验证。未进行全量测试或部署调整。
- 提交前检查脱敏 JSON、文档差异和 git diff --check，开发分支只提交推送本轮三份文档。

## 2026-10-05 · 手机微信支付入口定向试验

### 已完成

- 按用户“先试试、使用项目身份”和指定寝室的要求，以 auth.txt 在进程内完成学校验证码/认证，B02 确认两条绑定后按用户选择唯一匹配目标。使用 uv 管理的 Python 3.12.10 和现有 SchoolProtocol，不输出账号、密码、token、学校用户/寝室标识或支付票据。
- 以 1.00 元、电费、微信、tradeType=MWEB，仅调用一次学校前端声明的 /api/api/wx/pay；请求前后 D04 待支付列表均为空。MWEB 等待 30 秒后 ReadTimeout，没有返回 HTTP 状态或 mwebUrl；保留学校结果 unknown，没有重试、切换路径或调用 D01/NATIVE，没有付款。
- 本地诊断脚本和发送前持久标记在 Git 忽略的 test-results/mobile-payment-20261005/；已发送标记阻止误重跑建单。首次目标未明确、一次本地时区前置错误均发生在发送之前，修正后只有上述一次 MWEB 请求。
- 核对学校公开脚本的 MWEB 遗留分支及实际 phonePay 按钮调用；同步学校 API 文档和脱敏分类记录。README、AGENTS、子目录 README 无产品、架构、启动或流程变化，无需改写；无 AGENT.md。正式页面、支付开关、版本及现有部署不变。

### 进行中

- 移动端直接唤起微信付款尚未接通；本轮仅交付真实接口试验结论。

### 阻塞与风险

- 学校 MWEB 接口未返回可用链接，无法开展手机唤起与支付域名验证。待支付空列表不证明本次未建单，原试验保留 unknown，禁止据空列表自动重复建单。

### 下一步

- 先只读核对本次 unknown 尝试的后续学校记录；取得学校可用 H5 入口及商户支付域名依据后，再验证一键唤起和返回自动查单。未确认前保留现有二维码流程。

### 主要文件或模块

- docs/学校对接API文档.md、docs/acceptance/school/2026-10-05-mobile-payment.json；本地临时诊断复用 backend/scripts/auth_file.py 和 school_adapter/infrastructure/。

### 验证

- 学校真实身份验证、B02 目标匹配、D04 前后查询成功；一次 MWEB 请求 30 秒 ReadTimeout。没有真机唤起、付款、绑定写入或 SMTP；未运行全量测试、启动 Docker 或升级部署。
- 提交前核对脱敏记录、文档差异、Git 忽略及 git diff --check；仅提交本轮三份文档，按开发分支规范推送。

## 2026-10-05 · CI 触发分层第二轮

### 已完成

- 基于第一轮已通过的五组并行结构，非main分支push改为前后端快速检查，main PR及vX.Y.Z标签保留完整；手动默认full、分支可选quick，手动标签保留完整但不发布。不引入路径分流。 main push按用户追加要求不触发CI，PR合并后不重复运行。
- 快速仍执行全部前后端检查/构建、查询配额数据库及浏览器验证，只跳过三组容器演练与镜像打包上传。完整场景镜像复用、空库隔离、缓存和生产逐容器启动规则保持。
- check根据事件/ref/手动选项独立判断范围，快速严格要求两组success及三组skipped，完整要求五组success；缺失、失败、取消和意外跳过拒绝。发布限定版本标签push且独享写权限。
- 同步AGENTS、CI决策、协作/开发/部署/固定镜像手册及deploy README。根README和前后端README无产品/业务入口变化，无需改写；无AGENT.md。应用版本保持0.19.2，现有部署不升级。

### 进行中

- 第二轮实现4bddd30已提交推送，push 37269750437快速检查及PR #6完整运行37269753792均success；本次补交验收文档，最新文档提交门禁以GitHub实际状态为准。

### 阻塞与风险

- 无已知实施阻塞；手动选项需工作流合入默认分支后在Actions界面可用。2～5分钟快速、12～18分钟完整仍是目标，实际取决于缓存和运行器并发。

### 下一步

- 准备合并时先等待本次验收文档提交的PR完整门禁成功；后续根据13/30兼容组12分1秒的步骤数据决定第三轮优化范围。本轮不合并main、不创建发布标签。

### 主要文件或模块

- .github/workflows/check.yaml、build-check.yaml、deploy/ci/gate.py与定向检查，以及CI/协作/部署文档。

### 验证

- 7项CI定向检查、actionlint及git diff --check通过。实现提交push实测4分8秒，前后端/check成功，三组完整验证及发布跳过，无images-*镜像产物；保留四份BuildKit默认构建记录。
- 同提交PR完整16分28秒，五组及check全部成功，发布跳过；业务消息6分58秒、13/30兼容12分1秒、七容器交付恢复8分45秒。镜像复核与清理通过，详见docs/acceptance/CI触发分层第二轮.md及JSON。
- main push排除通过静态/语法核对；未实际合并、手动调度或发布标签。不重复执行本机全套业务/容器验证，不读取真实凭据或调用学校/SMTP/支付。

## 2026-10-05 · CI 并行验证第一轮

### 已完成

- 在docs/decisions/CI并行验证.md先记录拆分原因、覆盖矩阵、前置状态与验收计划；旧PR完整作业30分55秒，13／30兼容步骤11分29秒。
- 拆分前后端检查/构建，三组完整容器验证分别从独立空库开始；恢复复用本次runtime/test，不再重建ops。保留本地check/test-stack入口及生产start.sh逐容器规则。
- 新增镜像版本/检出提交/镜像ID/SHA-256清单、BuildKit按端/目标缓存、打包/上传/下载/加载计时，以及只允许五组全部success的check；标签发布独立且仅其拥有写权限。
- 同步AGENTS、协作/开发/部署/固定镜像手册和deploy README；根README及前后端README无产品/业务入口变化，无需更新。无AGENT.md；应用版本保持0.19.2，现有部署不升级。
- 实现955eb9b已提交推送，草稿PR #6的完整Actions 37266567115及push 37266563648全部success；PR五组及清理通过，发布按预期跳过。完整工作流30分59秒→15分46秒（约减少49.1%），覆盖/镜像传输和逐组耗时见docs/acceptance/CI并行验证第一轮.md及JSON。

### 进行中

- 第一轮实现与完整验证已完成，本次补充验收记录；最新文档提交的正常PR门禁以PR #6实际状态为准。全部push/PR/标签仍完整验证，第二轮触发分层未实施。

### 阻塞与风险

- 无已知阻塞；15分46秒为本次托管运行器实测，不能保证所有并发/缓存情况下同样耗时。标签发布分支尚需实际标签验证，本轮不发布版本。

### 下一步

- 跟进验收记录提交后的PR #6完整门禁；第二轮按已确定方案切换push快速检查、PR/标签完整和手动默认完整可选。本轮不合并main。

### 主要文件或模块

- .github/workflows/、deploy/ci/、check与test-*脚本、docs/decisions/CI并行验证.md及协作部署文档。

### 验证

- 5项CI定向检查通过，覆盖五组结果失败/取消/跳过/缺失、错误提交/版本/镜像标记/ID和包损坏；actionlint、全部deploy Shell语法检查通过。
- 本次PR：后端288项/查询数据库16项、前端单元56项/浏览器43项通过；业务消息6分8秒、13/30兼容10分45秒、七容器交付恢复8分52秒。镜像包合计约1.40GB，三组下载9～43秒、校验加载36～52秒。
- 未重复执行本机全套容器测试，未读取或输出真实密钥，未调用学校/SMTP/支付；最终容器验收以本次PR Actions结果为准。

## 2026-10-05 · 0.19.2 主分支合并准备

### 已完成

- 按用户要求执行docs/GitHub协作与合并流程.md，核对dev/ac7b7a6、origin/dev一致，工作区干净，dev已包含最新origin/main/65ce8eb；待合并4个提交包含安全审计、SEC-03/SEC-05修复及登录协议交互，版本0.19.2。
- 已确认[0.19.1完整Actions](https://github.com/ChaceQC/elect/actions/runs/37259006403)与[0.19.2完整Actions](https://github.com/ChaceQC/elect/actions/runs/37260965336)均success。main实际保护为严格必需check/App15368、要求PR、管理员受约束、禁止强推/删除；dev无PR/状态检查要求并禁止强推/删除。
- 检查全量待合并差异、受影响文档和git diff --check；本次仅补进度，README/AGENTS/子目录README无新产品、架构、启动或流程规则变化，无需重复修改，仓库无AGENT.md。不重复运行本地业务/浏览器测试。

### 进行中

- 当前dev提交推送后创建dev→main PR，等待该PR最新提交全部Actions成功；合并时匹配head SHA并使用merge commit，不能用此前提交的绿色结果替代新检查。

### 阻塞与风险

- 无已知合并阻塞；PR检查运行中/失败/取消/跳过均不允许合并。SEC-01/SEC-02/SEC-04保持用户指定忽略，现有部署、真实学校/SMTP/支付及目标机长期容量不由源码合并视为完成。

### 下一步

- PR最新提交检查全部成功且包含最新main后合并，核对main push检查，再将合并提交同步回dev；本轮不打标签、不发布镜像、不升级elect-wsl。

### 主要文件或模块

- PROJECT_PROGRESS.md；实际合并范围为安全审计、Room/Monitoring受理与迁移、登录协议前端及0.19.2相关文档/版本。

### 验证

- Git状态/祖先关系、待合并差异、两次完整Actions和服务器分支保护已核对；最终PR与main检查结果以GitHub记录为准。

## 2026-10-05 · 登录协议提示与浏览器阅读记忆

### 已完成

- 按用户要求，未阅读当前协议时点击勾选框，在协议行下一行显示红色“请先阅读协议”，保持未勾选；阅读确认后提示消失。使用aria-disabled保留不可勾选语义，同时接收鼠标/键盘操作反馈。
- 成功学校登录并接入应用会话后，才将协议版本与正文摘要写入localStorage；同浏览器下次可以直接勾选同意，无需重新打开协议。协议版本/内容变化重新要求阅读；失败登录不写入，存储不可用不阻止本次登录，不保存账号、密码或会话材料。
- 9项登录/重新认证组件定向验证已在项目Node22.23.2容器通过，typecheck和改动文件ESLint通过。Windows Node24下原有模拟请求未取得会话，使用固定版本容器复核通过，未为该环境差异改变业务逻辑。
- Edge/Playwright CLI实测未阅读点击保持未选、下一行红字、确认阅读消除提示；成功登录前无已读记录、成功后写入、退出并刷新后无需打开协议即可勾选。1440×1000及375×1000截图与同视口参考并排核对，提示无遮挡，375px无横向溢出。
- 0.19.2版本、前后端锁文件项目版本、协议规则/前端计划/README/AGENTS及契约版本同步；新增忽略CLI与截图临时产物目录。仅前端交互变化，无后端业务/API字段/数据库变更；检查后端与部署README为既有版本实施记录，无需改写，无AGENT.md。

### 进行中

- 本轮实现、定向验证和文档同步已完成，按dev工作流提交推送；远端完整Actions以本次提交实际状态为准。

### 阻塞与风险

- 无实施阻塞；浏览器清理站点数据或禁止持久存储后需要重新阅读。已读记忆只影响客户端阅读步骤，每次仍需明确勾选同意，后端授权与协议校验保持。

### 下一步

- 推送后核对本次Actions；若后续要求更新现有部署，使用统一upgrade入口部署对应版本，再在用户浏览器确认首次与再次登录行为。

### 主要文件或模块

- frontend/src/features/auth/LoginForm.jsx、agreementStorage.js、styles/auth.css、登录组件测试、协议决策及版本入口。

### 验证

- 9项Node22容器组件验证、类型检查与定向ESLint通过；浏览器使用合成学校响应，不调用真实学校/SMTP/支付，不读取真实凭据。
- Node22容器生产构建、OpenAPI一致性和uv锁文件离线检查通过；git diff --check通过。浏览器本地截图保存在output/playwright/的1440-login-hint.png、375-login-hint.png、375-login-remembered.png，按.gitignore排除，不提交合成浏览器状态。未运行全量业务/浏览器测试，未更新现有部署。

## 2026-10-05 · SEC-03 / SEC-05 查询资源修复

### 已完成

- 确认 dev/30ce551 工作区干净，按用户要求忽略 SEC-02，沿用 SEC-01/SEC-04 忽略结论，只修复 SEC-03/SEC-05。已阅读开发计划、后端设计和真实受理/快照/后台调用链。
- 先记录[修复方案](docs/decisions/查询资源受理与快照清理.md)。拆分原因：快照创建与清理需集中配额规则，历史受理需与执行分开；影响 Monitoring 快照/恢复角色、Room 查询受理及两域增量迁移，保留外部 DTO、原分页与学校执行边界。
- 0.19.1完成快照有序成员摘要复用、同用户锁内6次/分钟与12快照/60,000成员配额、单集合20,000成员上限；HMAC用途隔离重建token，库内仍只存hash，旧token及密钥轮换保持兼容。recovery每60秒清理最多4快照/共1,000成员，分页共享锁防止清理竞态，原始样本不删除。
- 历史同步受理前检查每用户6个新operation/分钟、24个/24小时、8个非终态操作（含合并别名）、2个未完成sync和64个未完成窗口。幂等重放不扣额；完整覆盖范围合并，部分重叠按独立请求受配额约束；超限429且不留持久记录。
- 新增monitoring_0006、room_0005，更新迁移清单、表结构目录、前后端版本/锁文件、OpenAPI版本及受影响README/AGENTS/计划/部署文档。SEC-02更新为忽略，SEC-03/SEC-05标为源码已修复；依赖/CI权限/浏览器响应头等独立建议不扩大到本轮。
- 新增Docker-only定向验证入口并接入CI，使用internal网络/无发布端口/临时MySQL与随机新库，不读取业务Secret。检查仓库无AGENT.md；前端源码与布局无需调整。

### 进行中

- 修复、定向验证与文档同步已完成，按当前dev分支提交推送；完整远端Actions以该提交实际状态为准。

### 阻塞与风险

- 无源码实施阻塞。现有elect-wsl仍需单独升级才会应用修复，本轮不修改其镜像、配置、Secret或业务库；忽略项保留原风险，不写作已修复。未执行全量业务/浏览器回归、真实学校/SMTP/支付及长期容量验证。
- 首次隔离验证因WSL无持久会话而自动停止测试MySQL，恢复隐藏保持会话进程后重跑通过；沿用此前保持WSL的要求。未将连接失败当作业务测试结果。

### 下一步

- 本次提交推送后检查对应GitHub Actions；若后续要求部署，先通过统一upgrade应用两域迁移，再核对现有快照清理计数和正常历史同步，保持真实学校验收边界。

### 主要文件或模块

- backend/services/monitoring、backend/services/room、两域迁移、docs/contracts、docs/security 及版本入口。

### 验证

- 独立MySQL8.4.6/Python3.12.10的16项数据库定向验证通过，入口`deploy/test-query-resources.sh`实际运行通过：8并发相同首页仅1快照/3成员、不同范围预算、迟到样本/旧分页、旧token与轮换、过期/归属/共享锁/并行小批清理、历史幂等/合并/跨绑定预算/366天53窗口/释放待办/事务失败回滚。部分配额缩小以用小夹具覆盖边界，不将结果当作压力容量。
- 16项既有T4查询/调度及迁移清单测试通过；改动范围ruff、OpenAPI生成一致性、schema-catalog、迁移head清单和git diff --check通过。仅同步锁文件项目版本，依赖解析内容未升级。
- 首次测试辅助模块相对导入收集失败已修正；WSL会话终止造成的连接失败后，使用持续会话和独立环境通过上述验证。没有连接真实学校、支付或SMTP，也没有显形读取真实凭据/密钥。
- 定向脚本及手工隔离测试的容器/网络已清理；只读确认原elect-wsl仍为13个健康容器，继续保持WSL会话，未升级原环境。

## 2026-10-05 · 全量代码安全审计（修复前历史记录，最新结论见上）

### 已完成

- 基于dev/65ce8eb、0.19.0和干净工作区审计当前Git跟踪代码、公开配置、运维/CI及独立example；检查814个跟踪文件清单、371个Python文件与34个Gateway路由，结合全量规则扫描和关键调用链人工复核。
- 初始记录5项发现。按用户后续结论，SEC-01因学校上游限制无法解决而忽略；SEC-04属于正常账号限流行为，忽略并撤出问题清单。当前保留SEC-02匿名验证码nonce限流绕过、SEC-03采集快照持久写入放大及缺少清理、SEC-05历史同步受理配额不足，共3项。详见docs/security/全量代码安全审计-2026-10-05.md及同名JSON证据。
- 为SEC-03补充每页10条/范围1000条的例子，说明快照只保存记录ID和顺序、翻页复用、重新查询新建，以及30分钟到期不自动删除；同步两项忽略状态、整改清单与文档导航，不调整源码。
- 核对后端66个PyPI锁定包与前端/example依赖公告，区分cryptography/ECharts当前未触发的API用法、pytest/Vitest开发依赖风险，不将包版本命中直接当成生产漏洞。
- 只新增审计报告/证据和文档导航，业务代码、配置、版本、能力开关及现有运行环境未调整。已检查README、AGENTS及前后端/deploy README，无产品总览、架构、启动规则或开发规范变化，无需同步；仓库无AGENT.md。

### 进行中

- 本轮审计已完成，报告按当前dev分支提交推送；源码整改尚未开始。

### 阻塞与风险

- 无审计交付阻塞；当前保留2项P1、1项P2。SEC-01与SEC-04不再安排整改，原始复现证据保留，不将忽略写成修复完成。现存私网HTTP、部分内部HTTP及core共享进程Secret范围按已批准部署的信任边界列出，不冒充本轮新增回归。
- 未审计实际运行Secret、主机网络/证书状态、完整Git历史或容器OS漏洞，未证明现有环境已遭攻击或完成安全验收。

### 下一步

- 进入安全修复时，先处理SEC-02：为两种Nginx入口和服务端增加稳定来源的匿名预算，保留现有账号限流顺序和次数；随后处理SEC-03快照配额/复用/过期清理和SEC-05历史受理预算。本轮仅按用户要求解释SEC-03，不启动修复，不处理已忽略的SEC-01/SEC-04。

### 主要文件或模块

- docs/security/全量代码安全审计-2026-10-05.md、同名JSON、docs/README.md、PROJECT_PROGRESS.md；审查范围覆盖backend/services、backend/scripts/tests、frontend、example、deploy及.github/workflows。

### 验证

- Python AST解析无错误；Bandit全后端30823行有效代码，0 high/22 medium/1053 low，规则命中按上下文复核，测试断言和固定SQL片段不计为确认漏洞。services定向复核0 high/7 medium/7 low。
- OSV查询66个后端锁定包，2个包命中；frontend npm audit为3个moderate包节点、example为1个，均无high/critical。npm退出码1代表发现公告，未升级依赖。
- 4项小型合成复现完成：更换nonce的6次取图均受理、同nonce第6次429；5次无效challenge后目标账号第6次429；HTTPS支付地址降级到HTTP并接受合成PNG；3条样本/page_size=1的2次首页查询创建2快照及6成员。快照首次导入受Windows虚拟环境缺tzdata影响，改为验证进程使用系统已有tzdata目录后完成，未修改项目依赖。
- 未运行全量业务/浏览器测试或压力测试；未读取真实学校/邮件凭据或实际Secret，未连接真实学校、支付、SMTP、现有数据库及部署服务。提交前核对报告路径、JSON解析、git diff --check与仅文档差异。
- 用户结论同步仅复核快照源码与前端每60秒刷新规则、检查Markdown/JSON状态一致性和Git差异；不重复执行审计扫描或业务测试。总览/架构/开发规范未变，README、AGENTS及各工程README无需调整，无AGENT.md。

## 2026-10-05 · 七容器核心组合实施

### 已完成

- 核对dev/e881c93干净工作区、13容器combined运行状态、统一启停/恢复及CI入口；先落地docs/decisions/七容器核心组合.md。
- 重构原因：独立Python运行时与MySQL预留占用较高；影响公共运行上下文、内部调用、生命周期、邮件入口、迁移版本清单、Compose与运维/CI，保持数据库与外部API边界。
- 第一轮参数已落实：日志缓冲16MiB、key buffer 1MiB，保留Performance Schema并限制实例/摘要/历史容量；combined Nginx单worker，其他持久性与连接池预算不变。
- 0.19.0实现核心运行入口、52个现有内部接口直接分派、统一停止/独立心跳、无Web邮件上下文，以及构建迁移清单。保留原签名权限、DTO、数据库池/事务和外部TLS；同步版本/锁文件与受影响总览、架构、计划、开发和部署手册。
- 新增core Compose及local构建/restore覆盖，解析得到7个常驻服务与迁移/证书一次性作业。保留combined回退，CI增加原卷13→7→13和直接调用/故障检查。
- 定位任务开始前e881c93的CI收集失败为unit/integration的test_payment_polling同名，重命名单元文件；修正旧组合健康脚本漏列Room control和Payment reconciliation角色。

### 进行中

- 代码、定向验证、实际7容器运行与回退、内存和50合成监控交付已完成；源码提交8460c27的完整CI已成功。按用户要求准备dev→main PR，合并前仍须等待PR最新提交全部Actions成功。

### 阻塞与风险

- 无代码实施阻塞；700 MiB为目标，合并后故障和Secret访问范围扩大，真实学校/OCR/支付高峰不能由空闲数据推断。
- 现有elect-wsl正在运行，验证使用独立项目、合成凭据与数据，避免重复触发原监控/邮件/支付。

### 下一步

- 先按GitHub协作流程完成dev→main PR最新提交检查，以merge commit合入main并核对主分支push检查。后续在指定真实环境采用core时，按同一upgrade入口切换并实测完整Adapter首轮OCR、集中监控和支付/SMTP恢复峰值；原elect-wsl本轮继续保留13容器供用户使用。

### 主要文件或模块

- backend/services/common、core、notification、deployment；deploy及.github/workflows/check.yaml；相关部署/架构与验收文档。

### 验证

- 已只读核对13个elect-wsl容器健康；MySQL8.4.6无网络容器以全部公开参数执行validate-config通过，Nginx无网络配置检查通过，git diff --check通过。首次MySQL默认entrypoint要求初始化且Windows挂载文件被视为全局可写，因此最终改为直接mysqld参数验证；未将忽略配置的结果计为成功。未修改运行配置或加载真实凭据。
- Linux/Python3.12.10下34项定向验证通过，覆盖直接调用/HTTP的响应与拒绝一致性、身份和参数、迁移清单、独立心跳/退出；全后端ruff通过。Windows执行既有生命周期测试受到Linux绝对路径/时区前提限制，改用正式Linux容器验证，未为测试改变业务语义。
- 后端完整收集已恢复：277通过、4个数据库集成按环境跳过；6个运维Shell用例因Windows挂载CRLF失败，需在Linux LF检出重跑这6项。尚未将这一轮视为全绿或完成实际容器验收。
- Linux LF检出中12项运维选择/启动用例全部通过；CI后端已通过，继续发现旧账户组件测试仍点击已移除的查询按钮，改为验证自动更新。首次core入口预检暴露Nginx主进程无权读原应用UID的0400 CA，增加仅用于读取现有证书的DAC_READ_SEARCH，不修改Secret/私钥权限。
- 7容器实际启动全部健康，公开协议接口经Nginx/core返回200，内部TLS/身份/各领域角色检查通过；首次空闲快照约575MiB，持续采样中。3项核心部分启动失败/统一停止/任务失败健康检查通过。CI继续暴露旧T2手工夹具缺少side_effect_policy，补齐默认关闭策略，与正式上下文一致。
- 7次空闲采样平均577.39MiB（574.14–586.62），MySQL平均254.23MiB；保留128MiB Buffer Pool/40连接及事务刷盘。独立OCR合成图加载0.5328秒、峰值RSS118632KiB。实际7容器MQ降级/恢复禁用及原卷回退13健康容器通过。
- 50个合成监控集中到期，由真实领域后台的2个槽运行，伴随5并发150次页面读取；恰好50个成功run/样本，5.855秒，验证进程峰值RSS114484KiB。学校使用合成transport，独立进程峰值不当作完整7容器峰值。采样与验收范围已归档，CI新增此门禁并给新增有界步骤45分钟总预算。
- 追加退出异常检查：一个领域关闭失败仍等待其他领域结束后才释放资源，4项核心生命周期验证通过；11项Compose选择/恢复验证通过。CI此前已完成前后端、空库集成、无源码发布包、旧组合双向切换和资源参数，完整门禁仍以最终提交Actions为准。
- 本轮elect-test-core-local的所有profile容器与测试网络已清理，保留隔离Secret/命名卷供复查；没有删除原业务卷。原elect-wsl仍为13个健康容器，运行已持续6小时，本轮未停止或升级它。
- bcd2371的CI已通过全部前后端、数据库/消息、资源、备份恢复和新增7容器/50监控门禁；最后旧100计划容量用例失败，定位为新增回退步骤恢复13容器后，后台Worker与独立合成驱动争抢同一任务。修正CI串接：按本测试项目标签停尽应用/profile角色，再以统一compose入口和2+1池运行容量及隔离前端联调；不改业务领取/租约逻辑。
- 上述修复已用保留的隔离卷定向验证：100计划/8并发、100个签名唤醒与Inbox、每run唯一样本通过；真实生产前端/Nginx/领域容器8页面读取、无模拟路由、跨来源/CSRF/越权拒绝、跨标签退出和会话吊销均通过、页面错误0。再次清理全部测试容器/网络；原elect-wsl13容器仍健康、运行持续7小时。
- 2026-10-05核对[8460c27完整CI](https://github.com/ChaceQC/elect/actions/runs/37246348924)为success，check于北京时间08:35:21完成。合并准备时dev已包含origin/main（4ac0127），工作区干净，全部待合并差异git diff --check通过；main严格必需check/App15368、PR及管理员保护、禁止强推/删除均由GitHub API确认。本次仅补齐进度记录，README、AGENTS、前后端及deploy README无总览、规则或启动方式变化，无需修改，仓库无AGENT.md；不重复执行本地全量测试，合并结果以PR和main的实际Actions状态为准。

## 2026-10-05 · WSL 部署与内存采样（0.18.3）

### 已完成

- 在本机 Ubuntu-24.04/Docker29.1.3/Compose2.40.3 新建 elect-wsl，使用 aa7c5ad 源码构建前后端 runtime、combined 组合及独立 Secret/三个卷，13个长期容器健康；入口 http://172.23.107.48:6874。原10.8.0.88环境不在本机WSL，未改动它或其他项目容器。
- 按用户追加要求开启本地绑定、支付建单/表单/能力门槛及真实SMTP；专用无网络进程导入 email_auth.txt，未输出凭据。未登录学校、建单、付款或发送测试邮件。
- 补装缺失的Docker Buildx；Windows脚本CRLF不适用于sh，因此在/home/cloudhelm/elect-wsl检出同一提交的LF副本。本地deploy/.env.wsl被Git忽略，真实Secret只保存在WSL受限目录。
- 定位容器一起停止为WSL/systemd整体退出、Docker正常终止，非OOM；用户明确要求自行保持运行后，成功启动隐藏WSL保活进程（启动时Windows PID20488），未设置开机计划任务。
- 稳定运行后7次采样：全栈1332.31–1339.84MiB，平均1336.08MiB（约1.305GiB），不计WSL/Docker守护进程；逐项原始数据和启停方式已落文档。
- 同步AGENTS、文档导航和deploy README。根/前后端README无产品能力、目录或通用启动规则变化，无需修改；仓库无AGENT.md。

### 进行中

- 运行环境保留供用户使用；本轮部署记录按当前dev提交推送。

### 阻塞与风险

- SMTP开关和凭据已生效，但正式Worker直连以及既有DoH/eth0定向检查均在connect阶段ConnectionResetError，尚未通过TLS/认证；不描述为邮件可投递。
- 当前采样为空业务库/无活跃监控、订单和邮件任务的启动基线，未加载登录OCR或施加并发负载，不能替代2核2GB/50人/24小时容量验收。
- WSL保活仅适用于当前Windows会话；重启/主动关闭WSL后需恢复会话并核对可能变化的私网IP。

### 下一步

- 处理本机Windows/WSL至指定SMTP的出口连接重置，再从正式Worker验证TLS/认证；不关闭TLS验证、不自动扩大真实发送范围。后续开发仍按第五步页面稳定刷新与引用安全清理推进。

### 主要文件或模块

- docs/runbooks/WSL部署与内存.md、docs/acceptance/WSL内存2026-10-05.json、docs/README.md、deploy/README.md、AGENTS.md；本地忽略配置deploy/.env.wsl及WSL运行环境。

### 验证

- 前后端runtime构建、镜像版本/源提交一致性、Compose配置、Nginx预检、七域迁移通过；页面/healthz/登录协议接口均200；采样结束13/13健康，OOMKilled均false，保活后无容器重启。
- 7次docker stats、Linux free和Windows vmmemWSL分别记录；后者约3977.37MiB，包含系统/Docker/缓存，不计入项目总量。
- SMTP首次普通连接及保活后的普通/定向连接未通过，未发送正文。定向探针最初以去除DAC权限的root读取应用所属0400文件失败，改为文件所属UID后完成检查，未修改Secret权限。
- 未运行全量测试或压力测试；未读取学校凭据、未触发学校写或真实邮件发送。此前后台保活命令曾被自动审批拒绝，用户再次明确授权后执行成功。

## 2026-10-05 · 搜索焦点与采集明细更新修复（0.18.3）

### 已完成

- 定位搜索粗边框仅落在内部input的问题，改为整个搜索容器的focus-within，覆盖图标并保留键盘焦点反馈。
- 确认采集查询没有50条上限，total来自当前日期范围的固定快照；旧页面没有定时更新，重新查询仍带旧token。
- 第一页可见时每60秒重新获取最新快照、隐藏暂停、恢复可见时刷新过期查询；后续页沿用原快照，缓存加入token防止新旧分页混用。保留刷新回到第一页与错误恢复入口。
- 同步学生端README与快照契约说明；根README、AGENTS及后端README无总览/架构/启动规则变化，无需修改；无AGENT.md。

### 进行中

- 本轮源码与定向验证完成，按dev提交推送交付；现有运行环境尚未升级。

### 阻塞与风险

- 无实施阻塞；截图不能证明后台采集停止，本轮不读取真实凭据或修改现有运行环境。

### 下一步

- 后续升级前端后，核对真实账号首页的最新采集时间与总数是否随成功采集增长；若仍不增长，读取对应monitor/run状态与错误分类定位采集端，不修改历史数据。

### 主要文件或模块

- frontend/src/styles/rooms.css、features/history/SamplesPanel.jsx、tests/e2e/search-samples.spec.js、frontend/README.md、docs/contracts/README.md。

### 验证

- WSL隔离Node22.23.2容器执行lint/typecheck/生产构建通过；6项定向浏览器场景通过，覆盖1440/375px焦点、既有日期/寝室/深链接分页、50→51→52→53条增长、分页token隔离、隐藏暂停与恢复。首次隐藏恢复场景因合成visibilitychange没有冒泡而失败，按浏览器事件语义修正夹具后两项通过，未为测试更改业务实现。
- 桌面与手机焦点截图已与同视口参考核对，图标包含在粗边框内、移出焦点恢复且无横向溢出；证据见docs/acceptance/frontend/0.18.3搜索与明细.md。
- git diff --check通过。未运行全量测试，未读取真实凭据，未执行学校、SMTP、支付或运行环境部署操作；不以合成增长证明真实后台持续采集。

## 2026-10-05 · 解绑缺席确认间隔纠正（0.18.3）

### 已完成

- 修正此前只将回查改为2秒、却保留30秒缺席确认窗口的遗漏：School Adapter确认SQL改为两次有效B02缺席、数据库时间至少间隔2秒。重现/查询失败重置观察、unknown不重发与失败30秒退避保持。
- 同步真实台账证明脚本的最小间隔断言、合成烟测的回拨间隔，以及AGENTS、学校API文档、开发说明和两份决策文档；历史30秒真实验收记录保留。
- 已检查根/后端README，无总览、启动或目录变更，无需修改；仓库无AGENT.md。

### 进行中

- 当前dev源码交付；现有运行环境尚未升级。

### 阻塞与风险

- 无实施阻塞；实际完成仍受学校响应与账号排队影响，2秒窗口不代表整个解绑2秒完成。

### 下一步

- 后续升级运行环境时更新School Adapter及既有前端/Room改动，核对指定解绑操作的两次缺席确认与页面自动完成。

### 主要文件或模块

- backend/services/school_adapter/application/removal_writes.py、backend/scripts/t3_live_removal_proof.py、backend/scripts/t3_removal_smoke.py及相关规则文档。

### 验证

- WSL/Python3.12.10执行既有test_removal_polling.py，3项通过，覆盖控制独立调度及正常2秒/异常30秒回查；静态核对确认SQL和证明脚本阈值均为2秒；三个受影响Python文件ruff及git diff --check通过。
- 本轮未运行数据库集成/全量测试，未调用真实学校、未读取凭据、未部署；不将历史30秒真实验收作为新窗口验收。

## 2026-10-05 · 自动确认、后台认证与刷新反馈修复（0.18.3）

### 已完成

- 核对支付回查与建单/取码共用执行循环、回查完成后等待30秒及页面120秒停止轮询的延迟来源。

- 按用户要求拆分支付回查异步角色，保持同域上下文、独立心跳、持久租约和原学校并发限制；不增加常驻容器。
- 按用户最终指定间隔，正常支付/解绑后台回查与可见页面刷新统一为2秒，异常回查退避30秒。页面隐藏暂停，终态停止，余额待刷新继续读取。
- 重构原因：慢建单/取码阻塞支付确认；影响Payment调度/提交竞争、公共后台角色和支付页面轮询，不改变学校付款证据要求。
- 用户追加解绑卡住：Room控制任务从同步/余额/历史循环拆分为独立异步角色；仍要求两次成功B02缺席，按用户再次纠正将确认间隔由30秒改为至少2秒，解绑页面持续自动更新并在终态刷新绑定列表。
- 用户追加刷新反馈：共享余额/历史刷新入口用旋转图标代替重复受理/读取/完成与同步范围文字，绑定同步和采集明细刷新同样使用动画；错误、未知、取消和无障碍状态保留。
- 用户追加后台认证：每轮最多取5张验证码、最多提交2次登录；只有学校明确拒绝才换新验证码重试提交，OCR失败消耗取图预算，超时/不确定错误不重放，沿用总deadline与账号限流。拆出小型后台认证模块以保持sessions职责清晰。
- 同步前后端版本与锁文件、OpenAPI版本、公开镜像模板、根/前后端README、AGENTS、计划/决策和验收；无AGENT.md，未改真实配置。

### 进行中

- 本轮源码与定向验证已完成，按当前dev提交推送交付；运行环境尚未升级。

### 阻塞与风险

- 无实施阻塞；查询间隔不包含学校响应耗时和账号锁等待，不能承诺2秒内确认到账。
- 本轮仅源码与隔离合成验证，不自动升级当前运行环境或开放支付。

### 下一步

- 后续升级运行环境时同时更新前端、Payment、Room和School Adapter，核对现存支付/解绑操作的自动完成与5图/2次认证上限；项目下一开发项仍为第五步稳定页面刷新和引用安全清理。

### 主要文件或模块

- backend/services/payment、room、school_adapter/application/background_auth.py与公共后台生命周期；frontend支付/解绑轮询、QueryAction、绑定同步/采集明细刷新及样式。

### 验证

- WSL/Python3.12.10下39项后端定向单位验证通过（调度隔离/生命周期29项、认证预算及会话10项）；一次性MySQL8.4.6下3项并发验证通过，覆盖单回查租约、QR不推迟回查、确认与QR并发、迟到写入/取消及余额刷新。测试容器执行后删除，不触及已有卷。
- Node22.23.2隔离容器中16项前端规则/组件验证通过；最终2秒规则下7项支付/解绑/页面场景、6项查询场景和2项动画场景通过。1440×1000及375×1000截图已对照同视口参考核对，刷新图标无重复文字或横向溢出；动画停止、错误可见和减少动态效果均通过。
- 受影响Python ruff、前端lint/typecheck/生产构建、OpenAPI/内部协议与uv锁一致性、git diff --check通过。新动画测试最初把屏幕阅读器隐藏文字当成可见文字，修正为隐藏样式/按钮尺寸检查后通过；没有为测试改动业务行为。
- 未运行全量回归、未调用真实学校/SMTP/支付、未读取真实凭据、未部署现有环境；截图与范围见docs/acceptance/frontend/0.18.3自动更新.md。

## 2026-10-04 · 移除手动查询进度入口

### 已完成

- 移除寝室操作、余额/历史同步、旧凭据操作和支付订单的手动查询进度按钮，支付相关提示同步改为自动更新。
- 保留现有自动轮询、终态更新、错误提示和120秒暂停后的恢复入口；实际学校查询与未知受理的原请求恢复不变。
- 同步既有绑定/解绑/认证/支付验证，改为等待自动更新；同步前端README、AGENTS、前端计划与界面决策。根README无总览/启动/目录变化，无AGENT.md。

### 进行中

- 源码与定向验证已完成，按当前dev提交推送交付；部署待后续升级。

### 阻塞与风险

- 无实施阻塞；本轮为前端源码调整，尚未部署到现有环境。

### 下一步

- 后续部署升级时核对寝室、账户和支付弹窗中按钮移除及自动更新；本轮不扩展第五步稳定刷新/数据清理任务。

### 主要文件或模块

- frontend/src/features/rooms、history、auth、payments及对应既有测试；前端README、AGENTS、前端计划与界面决策。

### 验证

- Node22.23.2下6项绑定/解绑组件测试通过；14项浏览器场景通过，覆盖1440/375px绑定、解绑、认证、支付自动查询及两分钟暂停恢复。前端lint、typecheck、生产构建和git diff --check通过。
- 首次系统Node24.13.0下6项组件测试在会话初始化失败，改用项目指定Node22.23.2后原用例全部通过；未为运行环境修改业务代码。浏览器使用本机Edge与合成接口，未执行真实学校、SMTP或支付，未运行后端全量测试。

## 2026-10-04 · 电表采集与缴费订单回查修复（0.18.2）

### 已完成

- 根据用户截图定位：采集入口只读B02，样本写入固定balance_only，前端已有电表展示字段；支付取得prePayId后仅查D02，D02失败会跳过D04。
- C02辅助读数/加密缓存/原栅栏内持久字段已实现，新鲜余额失败不伪造、辅助失败保留balance_only；旧样本不回填。真实本人最新采集返回2026-10-03日读数、meter_not_realtime。
- 支付移除误用水费D02，接入D04精确标识，或唯一同学校用户/寝室/金额/建单后记录加原支付页完整已支付提示。原票据64位、学校订单号19位，没有强行伪造编号对应。
- 按用户追加授权，本轮只执行一次1元D01，应用订单01a1074f-fe9f-7bfd-ad03-eed901ad6144。用户于学校记录的22:38:13扫码付款；D04本人/寝室/金额匹配、余额增加1.00元；正式回查自动更新paid_confirmed，持久余额刷新succeeded，没有手工改状态。
- 付款码实际解码为weixin://wxpay/。原自动E02超时unknown保留；根据用户要求同原单显式恢复取码，用独立加密阶段日志防重，不再创建D01。生产表单对齐UTF-8与Connection close，默认不自动重放未知表单。
- 55项定向验证通过；同步版本/锁文件、契约说明、根与前后端README、AGENTS、架构/计划、学校文档和真实分类证据，无AGENT.md。

### 进行中

- 实现和指定真实验收已完成，交付提交e2e66fa已推送origin/dev；已保留远端6df7c05的0.18.1运行部署记录。尚未部署0.18.2到截图对应的既有环境。
- 重构原因/范围：将C02读数选择和学校订单确认拆到独立模块，保持原采集/支付持久栅栏，不扩展其他业务。

### 阻塞与风险

- 无实施阻塞。公共支付开关保持关闭；一笔真实付款不代表全部过期/关闭状态、生产容量或T8验收，原自动QR超时台账保留。
- 首次误交订单页面入口码已按用户纠正换成学校原生微信付款码；入口码生成分支已删除，不以入口码作为支付二维码验收。

### 下一步

- 交付dev后，在后续部署升级时复核新采样的电表展示与本次支付确认逻辑；本轮不自动发布镜像、合并main或升级截图环境。项目下一阶段仍为第五步页面稳定刷新与引用安全清理。

### 主要文件或模块

- backend/services/school_adapter/、monitoring/results.py/worker.py、payment/reconciliation.py；定向测试、专用验收脚本与docs/decisions/电表读数与缴费结果确认.md。

### 验证

- WSL Ubuntu-24.04/Python3.12.10：最终55项定向验证通过；真实最新B02/C02及指定1元D04/原票据/正式Payment状态与余额刷新均通过。分类证据见docs/acceptance/school/2026-10-04-meter-payment.json。
- 受影响源码ruff、公开/内部契约生成检查、uv锁一致性与git diff --check通过。前端源码/布局未改，本轮没有重跑全量前端构建或浏览器套件。
- 单笔验收使用宿主uv锁定解释器和Docker隔离MySQL/Redis、七域正式迁移；首次NTFS挂载初始化脚本被当作可执行文件，调整为直接挂载SQL后完成。仅移除本轮失败的空容器，旧初始化卷保留，新业务卷为elect-test-meter-orders-mysql-v2。
- WSL会话结束会停止本轮容器，验收入口已增加仅启动本轮MySQL/Redis并等待就绪；不重启其他项目。持久证据在WSL /home/cloudhelm/.local/state/elect-test-meter-orders，Secret与订单票据均不提交；需要回查时使用local_payment_acceptance的check阶段和上面的原订单ID，禁止再建新单。

## 2026-10-04 · 拉取最新dev并重新部署本机（0.18.1）

### 已完成

- 干净dev从cf7365a快进拉取origin/dev至7dfdadf80d6b0329482e66c5cbf45586b183728f；按用户本次要求恢复原elect-local部署。
- 从该源提交构建elect-backend:v0.18.1与elect-frontend:v0.18.1，两张OCI镜像版本v0.18.1/源提交一致并通过实际元数据校验；使用local源码模式，未将本次部署描述为0.18.1的CI镜像发布。
- 升级前保留受限原env/Secret副本，并完成七域MySQL一致快照加密和完整性校验；离线重复upgrade_controls补齐既有MQ权限，19项既有密码/密钥/证书/SMTP配置文件逐项保持。
- 保留三个elect-local命名卷及私网10.8.0.88:6874入口，显式选择combined与既有SMTP定向通道，按基础服务→迁移→八API→通道/发送Worker→Nginx串行等待。14个长期容器全部healthy，17个旧独立后台角色保持停止；原5个其他项目容器保持运行。
- 同步本机运行边界与部署手册，保留既有SMTP/页面确认绑定开关，支付建单/表单及验收开关仍false。部署恢复原1个启用监控，不新增监控、订单或测试邮件。

### 进行中

- 本次拉取和重部署已完成，原业务保持运行；本轮只同步部署记录，不扩展实施第五步页面请求/留存清理任务。

### 阻塞与风险

- 无重部署阻塞。服务健康与本机运行检查通过，不代表2核2GB/50人24小时容量、真实D02映射、生产异机/PITR或T8验收；域名/入口证书仍按既有范围跳过。
- 0.18.1为本机源码构建；本轮未创建版本标签、发布GHCR或合并main。自然恢复的后台监控仍可能按既有授权访问学校及满足条件时发送邮件，不能将恢复运行描述为完全无外发的隔离验证。

### 下一步

- 保持本机业务运行；下一具体开发任务仍为第五步稳定页面30–60秒刷新/隐藏暂停与50人共享出口登录防护，完成后实现样本12个月、尝试90天、台账至少180天的引用安全小批清理。

### 主要文件或模块

- 本机受限deploy/.env.local、/opt/elect-local/secrets及原MySQL/Redis/RabbitMQ卷；统一compose.sh与combined/local/SMTP覆盖。
- AGENTS.md、PROJECT_PROGRESS.md、docs/runbooks/本机私网部署.md；根与各子目录README的版本、结构及入口无需变更，无AGENT.md。
- 受限备份/运行证据：/opt/elect-local/redeploy-0.18.1-20261004T211934/；备份密钥单独保存于/opt/elect-local/backup-keys/，均未纳入Git。

### 验证

- 前后端Docker构建通过，前端Vite生产构建成功；两张运行镜像通过release check-images版本/源提交校验，Compose配置及Nginx预检通过。
- 七域迁移全部migration_completed，升级前后revision相同；加密快照verify通过，三个原数据卷保持，既有Secret不可变文件比较通过。
- 14/14运行容器healthy、0重启/0OOM；唯一发布端口为10.8.0.88:6874。健康入口/首页/实际协议API均200，协议版本2026-10-04.1、内容hash及no-store正确，首页JS/CSS与新Nginx镜像字节hash一致。
- status读取通过：七域未发布Outbox均0，原Room积压1条已消化；1个监控继续active、调度延迟0，成功run由40增至41，无待重新认证/学校写未知/绑定未知。通知台账仍为原5条sent（仅表示SMTP接受），支付订单仍为空；本轮未人工学校登录、绑定/解绑、建单/付款或测试投递。
- 4个文档本地链接及4段Shell示例语法通过；真实env/测试凭据忽略规则、受影响README/AGENT检查和git diff --check通过。部署记录按仓库规范在当前dev直接提交推送。

## 2026-10-04 · 界面问题修复与登录协议授权（0.18.1）

### 已完成

- 核对用户提供的13项静态问题、当前dev与干净工作区，确认登录/重新认证统一同意后台授权，移除单独授权和撤回按钮。
- 协议2026-10-04.1、登录请求true约束、Room绑定写能力字段及生成契约/类型完成，版本同步为0.18.1。后端9项、前端31项定向检查通过。
- 13项修复已完成，25项受影响浏览器场景分批通过；1440/375px截图及10张同视口并排对照完成，分页回退同步刷新旧缓存，支付能力关闭仍可恢复原订单。
- 协议/授权与绑定能力小步eee8015已推送origin/dev；根/子README、AGENTS、计划、契约与验收同步，无AGENT.md。真实凭据/依赖/构建产物均仍被忽略。
- 按用户追加要求删除登录页额外授权长说明及阅读提示，保留协议入口/同意勾选，授权条款只在协议正文中展示。

### 进行中

- 本轮实现与WSL验证已完成，按当前dev提交推送交付；原业务未启动，未部署新镜像。
- 调整原因及范围：公共轮询暂停状态需要在操作/采集/订单一致展示，抽取共用轮询计时；其余保持现有页面结构和持久操作语义。

### 阻塞与风险

- 无实施阻塞；仅使用合成接口验证，不读取真实凭据，不启动原业务或调用真实学校、SMTP、支付。第五步其余留存/容量任务不在本轮范围。

### 下一步

- 完成本轮dev交付后，下一具体项目任务仍为第五步稳定页面30–60秒刷新/隐藏暂停与50人共享出口登录防护，然后实现样本12个月、尝试90天、台账至少180天的引用安全小批清理。本轮不自动扩展实施范围。

### 主要文件或模块

- frontend/src/features/、frontend/src/hooks/、Identity协议与Room能力、docs/contracts/及相关测试/文档。

### 验证

- WSL后端协议/契约7项和绑定能力2项、前端31项定向验证通过；前端lint/typecheck/契约生成检查和生产构建通过。25项浏览器场景分批通过，截图/可见限制/键盘/无横向溢出已核对，未执行真实学校/SMTP/支付。
- 最后按用户反馈删去登录页长说明与阅读提示，追加复验仅覆盖登录/视觉6项并更新截图，全部通过；协议中的后台授权条款和登录true提交保持。
- 检查时WSL无运行容器，原Tianxin12个/CloudHelm2个保持停止；验证容器均--rm且不开放网络，保留原容器和卷。详细范围及截图见docs/acceptance/frontend/0.18.1界面问题修复.md。

## 2026-10-04 · Docker低资源优化第五步镜像批（0.18.0）

### 已完成

- 核对前四步交付、当前dev/干净工作区及最新Actions成功；原业务/历史elect项目保持停止。
- 完成基础运行/本地构建配置拆分、固定摘要与OCI版本/源提交校验、首次/原卷串行无构建入口和标签CI受测runtime发布/部署包/开发版资产。
- 本地231后端回归及18项相关验证通过，固定脚本后原卷13容器全部healthy，可靠事件smoke/仅deploy包原卷启动均通过；标签CI完整通过并已实际发布GHCR镜像及3项开发版资产，公开摘要证据保存在docs/acceptance/Docker低资源第五步镜像发布.json。

### 进行中

- 第五步镜像发布/启动批已完成；页面稳定刷新、校园共享出口登录防护与引用安全小批留存清理待实施，第五步整体仍未完成。
- 重构原因：基础Compose混入构建入口、升级同时启动全部应用；拆出仅本地构建覆盖，统一首次/升级的预检、摘要拉取、旧角色停止和按依赖启动。范围仅部署配置/脚本与发布元数据，不改变副作用授权。

### 阻塞与风险

- 镜像批无阻塞。第五步页面请求/留存及2核2GB/50人24小时、真实D02、生产异机/PITR和T8仍未验收；当前镜像仅linux/amd64。真实凭据和学校/SMTP/支付不参与本轮。

### 下一步

- 将稳定监控页面刷新改为30–60秒并保留操作后刷新/隐藏暂停，验证50人共享校园出口的登录防护；随后接样本12个月、尝试90天、台账至少180天的引用安全小批清理，完成第五步后再做第六步目标机24小时验收。

### 主要文件或模块

- deploy/compose.yaml、compose.build.yaml、compose.sh、settings.sh、start.sh、upgrade.sh及CI/镜像发布元数据。

### 验证

- 已确认Docker/Compose可用、最新既有Actions成功。后端ruff、231 passed / 1 skipped、OpenAPI及七域表目录检查通过；18项发布/选择器/启动边界测试通过。
- 新空库首轮13容器healthy，但运行中编辑脚本造成shell读取偏移，未计整轮通过；固定脚本后同原卷start/upgrade成功。仅deploy的Git归档无frontend/backend、published选择无构建启动13容器/七域角色ready、零OOMKilled/零重启通过；可靠事件smoke通过。
- 源码提交2e130f1已推送origin/dev，v0.18.0标签CI 37198320789为success：231后端/49前端/32浏览器、新空库合成T2–T6、无源码包、13→30→13、池/MQ/Redis、推送双槽/取消、加密隔离恢复及模拟容量/生产前端均通过。
- GHCR实际后端/前端摘要、源提交2e130f199691664dd004980f715aaebe6f934e52和check链接已核对；GitHub开发版3个资产已下载核验，51个归档成员只含部署/手册，所有默认副作用false、容量验收false。
- 本机仅down本轮测试项目，保留3个命名卷/受限Secret和证据；所有elect运行容器为0，其余原5个容器仍运行，未重启原业务。

## 2026-10-04 · Docker低资源优化第四步（0.17.0，2026-10-03开始）

### 已完成

- 完成DomainEngine成功COMMIT后Outbox提示、连接标记清除及1→2→5→10秒空闲退避/每批16条/故障抖动；发布租约、confirm后条件标记、持久重试和扫描保持。首小步2be809f已提交并推送origin/dev。
- 接通basic.consume/prefetch=1、有界本地缓冲、重连失效与未ACK重投；Monitoring两个TaskGroup槽共用上下文/独立channel，邮件独立单槽，学校5/4/1共享限制及原续租/取消/退出预算不变。
- 按角色保留控制/调度/恢复周期，执行/回报空闲退避；Adapter60秒、每批100清理，积压继续小批/10秒实际读库健康。
- 修复既有room.binding_confirmed缺MQ权限：补最小Topic写/读和既有运行队列路由，消费只记Inbox、不据提示建run；重复离线upgrade_controls保留密码/密钥/原卷。新增13项必要回归、第四步隔离入口及CI步骤，兼容已有容量脚本两类提示。
- 同步0.17.0版本、锁文件/公开模板/契约元数据、根/子README、AGENTS、架构/计划/部署及方案；新增执行效率决策/第四步验收，第四步已勾选，无AGENT.md。
- 验证后只down本轮来源/恢复项目，保留6个命名数据卷和加密/受限证据；所有elect运行容器为0，原业务/历史项目停机，原5个其他容器保持运行。

### 进行中

- 第四步实现与隔离验证已完成，在当前dev提交推送交付；第五至六步未交付，原业务部署保持停止。
- 重构原因及范围：降低Relay空闲扫描/basic.get/串行执行开销，涉及公共事务/消息、各域提示及Monitoring并发/Adapter清理；公共业务API、数据库结构与副作用开关不变。

### 阻塞与风险

- 第四步无实现阻塞。2核2GB/50人24小时、固定镜像发布/长期运行、真实D02、生产异机/PITR与T8仍未验收；既有证书跳过边界保持。未读取真实凭据或调用真实学校/SMTP/支付。
- 初始两轮同栈误重叠；顺序复测定位已登记Room事件缺权限，旧首小步Actions也失败于ready。补最小权限/路由和Inbox消费后，最终各轮按顺序通过，没有放宽健康检查。双槽使旧瞬时空闲连接数断言失效，改实际借满池容量及API/续租验证。
- 资源复测继承umask077，公开测试ACL600使独立Redis无法启动；显式设置该公开ACL644（受限目录/正式Secret规则不变），保留失败证据、新目录重跑通过。默认地址池耗尽仅为本轮使用10.247/10.248小网段，不清历史网络或改全局配置。

### 下一步

- 按第五步先为后端/前端镜像增加CI构建/测试/固定版本与摘要发布，提供目标机只拉取、无构建、基础服务→迁移→应用的分阶段启动及限制启动并行度；随后实现稳定页面请求和按既有留存政策的小批清理，再进行第六步2CPU/2GB长期验收。

### 主要文件或模块

- backend/services/common/database.py/outbox.py/scheduling.py/push_consumer.py/broker.py/job.py/business_worker.py；Monitoring/Notification/Room/Payment任务及deployment/query_queues.py/notification_queues.py。
- backend/scripts/outbox_efficiency_smoke.py/monitoring_parallel_smoke.py/monitoring_combined_smoke.py/domain_combined_smoke.py/t7_capacity.py、相关单位回归；deploy/test-execution-efficiency.sh/test-redis-budget.sh及CI。
- docs/decisions/Docker低资源执行效率.md、acceptance/Docker低资源第四步验收.md、方案、受影响文档与版本/锁文件。

### 验证

- 最终sh deploy/check.sh通过：后端ruff、220 passed / 1 skipped、公开/内部契约/表目录/七域离线DDL；前端规则/类型/契约/构建、49项单元组件、32项Playwright通过。
- 新空库test-stack combined通过七域权限/并发迁移、可靠事件、T2–T6合成学校/SMTP/支付、真实MySQL/Redis/MQ故障及TLS/Nginx。最终旧Secret修复/原卷13→30→13全部healthy、17旧角色退出，restore八API无后台、独立入口拒绝。
- 最终第四步专项通过：11秒空闲4次Relay扫描，约0.107秒提交到confirm；回滚无提示、另一engine无跨进程提示仍持久发布；实际MQ停机未ACK重投/Inbox回滚重投/提交后ACK、两次重复最终审计与Inbox各一条。
- 3个合成账号、两个学校请求/Redis后台槽、第三个pending，36个控制请求全200、两租约真实续期；取消/关闭阻断迟到样本，第三个单样本；同场景实际无MQ再次通过。50旧/重复提示、旧epoch拒绝、崩溃接管/重启、在途统一退出及合成SMTP/支付unknown不重发通过。
- 2+1池实际借满3条、50个同账号读取2.2105秒并真实续租；满池等待0.2013秒/超时3.0004秒/归还0/UTC。32个健康请求0.1226秒全ready，MySQL最高20连接/0上限错误；MQ流控期间已尝试的Outbox未published，解除后唯一完成，Redis写满/noeviction/AOF/重启零OOM通过。
- T7加密快照/封存binlog、62表计数/密文保留、快照后学校建单/邮件unknown与旧Outbox不重放、重复apply通过；本机合成RPO4.703秒/RTO69秒，不外推生产灾备。已有容量脚本100计划/8脚本执行器/30ms学校、100提示与样本唯一/共享学校峰值5通过，不能当双槽或目标机容量。

## 2026-10-03 · Docker低资源优化第三步（0.16.0）

### 已完成

- 在combined八个持库入口固定2+1，理论应用连接40→24，Gateway无库、发送Worker仍独立；3秒等待/回收、UTC、READ COMMITTED与原租约/控制语义保持。
- MySQL附加参数40连接/128MiB Buffer Pool、256/400 cache、32MiB TempTable与8MiB单表/640MiB限额，实际核对binlog/两项事务刷盘均为1；standalone保留原配置。
- Redis32MiB/noeviction/AOF与96MiB限额，实际写满拒绝而不淘汰、重写并发/重启保留合成会话/锁/槽；普通RabbitMQ固定摘要、核心定义导入/1调度2异步各1脏线程/128MiB绝对水位/256MiB限额，兼容旧Secret/账号/队列和原卷双向切换。
- 13容器Docker探针30秒/启动5秒、约60/120秒故障判定，原20/45秒后台心跳不变；OCR锁定已有ddddocr1.6.1/ONNX1.30，单会话各1线程/顺序执行/禁自旋、BLAS/OMP各1，保留冷加载/推理锁/人工验证码，Adapter384MiB限额。
- 增加满池/健康/MQ流控/Redis真实预算/OCR探针与9项必要单位用例，合并采集补单合成账号50次并发控制读取及实际续租；CI增加第三步入口。两段uv sync复用BuildKit锁定依赖缓存，生产镜像不包含缓存，固定镜像发布仍待第五步。
- 同步0.16.0版本/锁文件/契约元数据、根/子目录README、AGENTS/架构/总与后端计划/部署/恢复/容量/本机手册及优化方案；新增资源决策、第三步验收与逐项/cold/OCR/Redis/恢复资源JSON，无AGENT.md。

### 进行中

- 第三步实现和隔离验证已完成，交付在当前dev提交并推送；第四至六步尚未交付，原业务环境保持停机。

### 阻塞与风险

- 第三步无阻塞。2核2GB/50人/24小时、实际运行API加载OCR、多账号恢复、持续负载备份峰值及生产灾备仍未验收；真实D02、生产异机/PITR、T8和既有证书跳过边界保留，没有读取真实凭据/调用真实学校/SMTP/支付。
- 首次MySQL嵌套只读conf.d挂载失败，改目录外defaults-extra-file后生效值/原卷/空库通过；Redis/Nginx补Docker要求的start_period后30秒探针启动通过。
- 首次依赖下载过慢，停止该次构建，加BuildKit缓存并从旧测试镜像中相同锁定依赖播种，正式Dockerfile运行/测试/check/空库镜像通过。没有改变依赖实际锁定版本或将缓存放入运行镜像。
- Docker默认地址池耗尽，新测试项目仅使用10.243/10.244小网段；恢复首次失败后补10.245内部网段并从已存加密快照继续，未删历史网络/修改全局地址池。恢复RTO59秒只计成功重入，不含首次失败/排障。
- 本轮基线末次13容器1394.09MiB，最终另一空库首次healthy末次1237.68MiB（约降11.2%），2秒采样窗口峰值1257.93MiB/零OOM。各容器memory.peak与OCR RSS另列，不相加作全栈同一时刻峰值；不作为2GB可用结论。

### 下一步

- 按第四步先实现本域事务成功提交后Outbox唤醒和1→2→5→10秒空闲退避，保留可靠扫描、confirm后标记与发布租约；用MQ断线/重连、重复提示和取消/授权撤回验证，再接推送消费及有限业务并发。

### 主要文件或模块

- backend/services/common/database.py、school_adapter/infrastructure/ocr.py、deployment/provision.py/operations_status.py、Dockerfile与依赖锁。
- backend/scripts/database_pool_probe.py/resource_parameters_smoke.py/ocr_resource_probe.py/monitoring_combined_smoke.py、tests/unit/test_database_pool.py/test_ocr_resources.py/test_provision.py。
- deploy/compose.low-resource.yaml、mysql/low-resource.cnf、rabbitmq/low-resource.conf、公开模板、test-low-resource.sh/test-resource-parameters.sh/test-redis-budget.sh及CI。
- docs/decisions/Docker低资源资源参数.md、acceptance/Docker低资源第三步验收.md/资源.json、方案及受影响的计划/架构/部署/运维和根/子README/AGENTS。

### 验证

- sh deploy/check.sh通过：后端ruff、207 passed / 1 skipped、公开/内部契约/目录/七域离线DDL；前端规则/类型/契约/49项单元组件/构建、32项Playwright通过。资源压力脚本最后加强“Relay已尝试发布”断言后ruff与最终真实基础服务验收通过。
- 满池三条，第4条等待归还约0.20秒；饱和约3.00秒超时、归还后0借出/ready/UTC；32个真实HTTP健康请求约0.119秒全部ready。2+1下单合成账号50个并发监控读取约0.604秒全部200，学校等待期间实际续租/后台健康保持；不是50名账号容量。
- test-low-resource旧Secret/原卷MQ故障降级与持久扫描、恢复无后台、取消/单样本/旧epoch/接管/退出及七域合成unknown通过；13→30→13双向切换全部healthy，17旧角色全部exited。
- 最终新空库test-stack combined通过七域权限/并发迁移、签名/Inbox去重、T2–T6合成学校/SMTP/支付与实际MySQL/Redis/MQ中断、内部TLS/Nginx，13长期容器全部healthy。
- test-resource-parameters两次通过，最后一次是最终空库/镜像；MySQL生效值/持久性、最高19连接/0上限错误；MQ实际1/2线程/无management/128MiB水位，内存告警时已尝试Outbox未published，解除后Audit/Inbox与Outbox唯一完成。
- 无网络Redis实际OOM写入拒绝、0淘汰，AOF明确开始/并发更新/终态ok/重启保留会话锁槽，96MiB限额下实测内核峰值72.27MiB、0OOM。单独1CPU OCR同图10次结果摘要不变，线程17→2、P50约82.06→12.76ms、2秒空闲CPU0.3045→0秒；不是学校验证码识别率验收。
- T7加密快照/封存binlog与隔离恢复最终通过，62张表计数/密文保留、快照后合成邮件/建单unknown、旧Outbox无自动重放、重复apply通过；RPO4.548秒、成功重入RTO59秒，未外推生产。冻结应用后的备份/恢复基础服务0OOM。
- 最终104个受影响Markdown本地链接、版本/锁文件/资源JSON、Shell语法、公开standalone/combined/all-profile restore配置、真实凭据忽略与git diff --check通过。仅down本轮来源/恢复项目，保留9个命名数据卷和受限证据；所有elect运行容器0，其余原5个容器保持运行。

## 2026-10-03 · Docker低资源优化第二步（0.15.0）

### 已完成

- 将Monitoring试点推广到七域，共用本域engine、按需复用ServiceClient和一条AMQP连接；独立channel/角色心跳，统一退出。Gateway无库，Notification发送Worker独立，领域权限/TLS/持久屏障与副作用开关不变。
- 交付compose.low-resource.yaml：基础长期容器30→13，Python进程26→9；17个旧后台放入非默认profile并拒绝独立combined入口。Room/Identity逐项停止新领取，Payment唤醒后再次检查；保留120/90/170秒在途窗口，统一退出125/100/180秒及对应容器宽限。
- 新增严格解析公开字段的compose.sh，统一HTTP/SMTP/模式/test/ops/restore选择；status/backup/restore/upgrade与集成/前端恢复共用组合。已有卷升级先停止全部旧角色，恢复最后覆盖且不加载host SMTP通道，停机门禁检查全部profile。
- 修正实际MQ断线时Room/Payment的Robust channel.ready无限等待，完整唤醒8秒总预算；Notification取消息/建队列和Audit初始化有界。持久扫描、签名/提交后ACK/租约/幂等/unknown语义保留，新增挂起channel回归。
- 新增20项必要单位用例和实际容器/七域合成验收、CI第二步入口；修正前端恢复脚本的0.13.2过时标题定位器，保留原安全/退出断言，生产页面不改。
- 同步0.15.0版本/锁文件/契约元数据、根/前后端/deploy README、AGENTS、总/后端计划/架构/部署/恢复/容量及本机手册。方案第二步勾选，新增验收和两次CLI资源汇总；无AGENT.md。
- 第一小步源码提交3c64651已推送origin/dev；第二步交付在当前dev提交/推送，不创建或合并main PR。
- 交付提交737f406已推送；跟进GitHub Actions确认两个旧head均在Monitoring采集入口超时，定位到旧/重复MQ提示使本轮跳过SQL扫描。修正为处理提示后仍扫描、停止信号后不再领取；追加两项先失败后通过的回归，以及真实基础设施50条旧/重复签名消息的合并采集/取消/接管/重启/退出验收。
- 验证结束只down本轮新建的两个隔离项目，保留六个命名数据卷与受限证据；Docker中无elect项目运行，原业务/历史项目保持停机，其余五个容器仍运行。

### 进行中

- 第二步实现与验证已完成；第三至六步待推进，2核2GB/50人/24小时尚未验收。原业务部署保持停机。

### 阻塞与风险

- 第二步无阻塞。真实D02、生产异机/PITR和T8未完成边界保持；未读取auth.txt/email_auth.txt或访问真实学校/SMTP/支付。
- 首次MQ中断检查因Payment唤醒阻塞失败，健康正确503；修正后重跑通过。前端恢复首次因过时标题失败，更新定位器后通过。本机默认Docker地址池耗尽，仅为新测试项目创建显式未占用小网段，没有改全局配置/清理历史网络。
- 同一隔离项目两次启动后CLI快照：30容器2623.91MiB、13容器1376.16MiB，约减少47.6%；未加载OCR、无持续业务/备份/冷启动峰值、未含宿主机开销，不能作为2GB容量结论。

### 下一步

- 按方案第三步，以8个共享池为基础将2+3验证为2+1（理论40→24条应用连接），先验证控制/API/续租连接等待和峰值，再调整MySQL max_connections/Buffer Pool、Redis/AOF、RabbitMQ定义导入/线程、探针和OCR参数，逐项记录前后与冷启动峰值。

### 主要文件或模块

- backend/services/common/background_roles.py/background.py/business_worker.py/server.py/job.py、identity/recovery.py、room/worker.py/query_worker.py/wakeups.py、notification/job.py/consumer.py、payment/process.py/worker.py/wakeups.py、audit/app.py。
- backend/tests/unit/test_domain_background.py/test_compose_entry.py、scripts/combined_status.py/domain_combined_smoke.py；deploy/compose.low-resource.yaml/compose.sh/upgrade.sh及status/backup/restore/集成、CI和frontend/scripts/t7-stack-browser.mjs。
- docs/acceptance/Docker低资源第二步验收.md/资源.json、低资源方案/生命周期决策及受影响README/计划/运维；版本元数据及两端锁文件。

### 验证

- sh deploy/check.sh通过：前端49项单元组件、32项浏览器、规则/类型/契约和构建；后端单位/契约/目录/离线迁移通过。最后MQ积压修正后本机及实际测试容器ruff、198 passed / 1 skipped、公开/内部契约/数据库目录再次通过；前端验收脚本node语法通过。
- test-stack combined空库/七域权限/并发迁移、实际签名Relay/Audit去重及T2–T6合成回归通过，真实Redis/MySQL/MQ故障通过；13长期容器全部healthy，内部TLS预检通过。
- test-low-resource最终通过：实际七域健康/8条AMQP连接、MQ断线持续扫描/API degraded；restore组合八API无后台、独立入口拒绝；合成监控取消/租约接管/旧epoch/重启/在途退出、Room自动同步/默认Saga、Adapter清理、Notification DATA后unknown及Payment重复受理/未知回查仍一次D01；原卷13→30→13双向upgrade全部healthy，17旧角色全部exited。
- test-t7-recovery通过：MySQL加密快照/封存binlog、隔离恢复、62张表计数和密文保留，快照后合成邮件/订单保持unknown、旧Outbox不重放；本机合成RPO4.631秒/RTO77秒，不外推生产灾备。
- 统一前端恢复入口最终通过：1440/375px四页8次实际生产API读取、账户弹窗、同源/CSRF/对象归属/双标签退出，零浏览器错误，无mock路由，合成学校预置会话。
- 公开standalone/combined/完整restore配置、逐文件Shell语法、版本/锁文件、真实凭据忽略、244个受影响Markdown本地链接及git diff --check通过；实际前端脚本额外lint通过。测试清理已完成，六个数据卷保留，所有elect运行容器为0，其余五个容器状态保持。

## 2026-10-03 · Docker低资源优化第一步（0.14.0）

### 已完成

- 按用户要求开始优化方案，完成第一步公共后台生命周期和Monitoring试点：API/Relay/Scheduler/Worker/恢复/提醒回报共用本域engine、ServiceClient与一条AMQP连接，发布和两个消费者使用独立channel，保留confirm/ACK、持久租约及原代次屏障。
- 抽取可监督的异步角色，保留独立入口；心跳改为角色独立文件并在启动清零。API健康返回各角色状态，意外结束/异常/取消/停滞可见；Uvicorn统一信号先停止领取，再按100秒总预算等待或取消在途任务，最后释放资源。新增重复启动拒绝。
- 新增Monitoring试点覆盖，五个旧角色默认禁用且即使手动指定也拒绝独立启动，基础长期容器30→25、Python进程26→21。后台开关接入公开模板和基础编排；恢复覆盖强制false，API和所有独立入口均禁止自动后台。
- 新增生命周期单位用例、实际MySQL/Redis/MQ合成验收脚本及CI阶段。修正T4旧夹具的默认寝室假设：通过正式默认接口显式选择合成001并等待终态，生产0.13.1的学校顺序规则保留。
- 同步0.14.0版本/锁文件/公开契约元数据、根及前后端/deploy README、AGENTS、架构/实施/部署/运维说明、方案第一步完成状态与验收。无AGENT.md；业务接口字段、数据库迁移、真实副作用授权不变。
- 测试完成后仅down本轮新建的两个隔离项目，保留测试卷和受限证据；原elect-local及历史业务/测试环境保持停机，其他五个运行容器保留。

### 进行中

- 第一批实现与验证已完成；低资源方案第二至六步待推进，尚未交付13容器正式轻量组合。

### 阻塞与风险

- 第一批无阻塞。2核2GB/50人/24小时、OCR/冷启动/备份峰值尚未验收，不把进程数变化或本机合成RPO/RTO称为目标容量或生产灾备通过。
- 首次测试因宿主机默认Docker地址池耗尽失败，仅为新测试项目创建显式未占用网段后继续；没有删除历史网络或改动Docker全局配置。T4夹具首次失败已修正并复验。
- 真实D02终态映射、生产异机/PITR与T8仍未完成；未读取auth.txt/email_auth.txt或访问真实学校/SMTP/支付。

### 下一步

- 按方案第二步先将Identity/Room/School Adapter推广到共享生命周期，再合并Notification API/Relay/恢复、Payment和Audit；保持邮件发送Worker独立，形成13个长期容器的正式轻量组合，并统一升级/状态/备份/恢复配置与角色启停。完成共享池后再进入第三步重算连接数和基础服务参数。

### 主要文件或模块

- backend/services/common/background.py、app.py、broker.py、heartbeat.py、job.py、server.py及独立入口；services/monitoring/job.py、worker.py、alert_recovery.py。
- backend/tests/unit/test_background_lifecycle.py、scripts/monitoring_combined_smoke.py、room_test_setup.py、t4_monitor_smoke.py；deploy/compose.monitoring-combined.yaml、compose.yaml/compose.restore.yaml、test-monitoring-combined.sh、公开env与CI。
- docs/Docker低资源部署优化方案.md、decisions/Docker低资源后台生命周期.md、acceptance/Docker低资源第一步验收.md及受影响导航/架构/部署/运维文档；版本元数据与锁文件。

### 验证

- sh deploy/check.sh通过：后端ruff、176 passed / 1 skipped、公开/内部契约、数据库目录与七域离线迁移；前端规则/类型/契约、49项单元组件、32项浏览器及构建通过。最后重复启动保护后后端176项再验通过，源码最终镜像实际构建通过。
- 独立test-stack空库/权限/事件和T2–T6各阶段复验通过；T4首次夹具失败后修正复验并继续其余阶段，实际Redis/MySQL/MQ中断、未知SMTP/支付边界、取消/切换/凭据与消息去重均通过。最新镜像在原测试卷重建独立模式，30个长期服务全部healthy，迁移与内部TLS预检正常。
- sh deploy/test-monitoring-combined.sh最终通过：真实容器API/五角色健康、共享MQ断线后四角色继续数据库扫描/API degraded、恢复组合API可运行但无后台；合成学校验证调度单样本、在途取消、角色故障可见、恢复接管/旧epoch拒绝、停止领取后在途提交、统一退出与连接释放。
- sh deploy/test-t7-recovery.sh通过：加密快照/封存binlog、隔离空库导入、62张表计数和密文保留、快照后模拟写/邮件保持unknown、旧Outbox不自动重放；本机合成RPO 4.577秒、RTO 65秒，不能外推生产频率/异机/PITR。
- 公开基础/试点/恢复Compose解析通过：默认30个、试点25个长期服务，五个旧Monitoring角色不在默认profile；统一后台false传入26个API/独立角色，恢复组合八个API保持false。
- 15份受影响文档210个本地链接、末尾换行、版本/锁文件、脚本语法、真实凭据忽略及git diff --check通过。最终Docker仅原有五个非elect容器运行，原业务部署未启动；未进行2GB容量验收。

## 2026-10-03 · 记录50人、2核2GB的Docker优化方案

### 已完成

- 按用户先只读审查、后写入文档的要求，新增Docker低资源部署优化方案，覆盖历史基线、16项优化、26个Python进程向9个收敛、13个基础长期容器目标、连接与内存预算、实施顺序和目标机验收。
- 区分0.13.1历史35秒资源样本、0.13.2当前代码配置和未实施预算；2核2GB/50人尚未通过容量验收，未将30ms模拟吞吐外推为真实学校容量。
- 同步根README与docs/deploy文档入口、Docker部署说明和运行状态交叉引用；修正deploy README开头仍为22个长期服务的过时数量，当前基础编排为30个。
- 已检查AGENTS、前后端README及AGENT.md适用性：无AGENT.md，开发规范与应用使用方式未变化，无需修改AGENTS或前后端README。应用版本、源码、Compose、Secret及业务停机状态不变。

### 进行中

- 本次方案文档交付已完成；尚未开始优化实现、轻量编排、镜像发布或目标机验收。

### 阻塞与风险

- 本次文档交付无阻塞。历史运行约2.74GiB，现有编排不能直接视为满足2GB；进程合并须同时解决固定心跳路径、统一退出和恢复模式后台禁用，不能仅下调容器限额。
- 真实学校50人频率、2核2GB长期容量及原有D02/PITR/T8未验范围仍未确认；本轮不恢复部署或执行学校、支付、SMTP操作。

### 下一步

- 后续进入优化实施时，先抽取同域角色运行接口和共享上下文，为Monitoring实现独立角色心跳、统一退出及后台禁用模式，并验证取消/租约/恢复隔离，再推广至13容器编排。

### 主要文件或模块

- docs/Docker低资源部署优化方案.md、docs/README.md、docs/Docker部署配置说明.md、docs/runbooks/运行状态与容量.md。
- README.md、deploy/README.md、PROJECT_PROGRESS.md。

### 验证

- 前序只读审查已用公开.env.example解析基础Compose，确认32个配置服务、30个长期服务、7680MiB长期服务内存限额合计；26个Python进程、25个持库进程及125条理论应用连接与源码/运行文档一致。
- 本轮7份Markdown中的115个本地链接有效；16项优化、6个未完成实施步骤、容器/连接/内存预算和频率计算检查通过，公开Compose解析复核通过。
- Git差异、末尾换行及git diff --check通过；Docker查询确认本项目无运行容器。未执行启动、构建或业务测试，未进行2核2GB容量验收。

## 2026-10-03 · 按 example 重写正式前端（0.13.2）

### 已完成

- 按用户要求，以example/nature.html浅蓝主题重写侧栏/手机顶部导航、双栏登录、总览卡片、明细与日历、绑定弹窗和监控双列表单；组件与样式独立于example。
- 按追加要求删去装饰介绍、重复说明和常驻技术文案；运行详情默认折叠，错误/未知/过期状态、授权、操作结果与独立关闭监控仍可见。发生监控设置冲突时自动展开已保存值供核对。
- 修复手机明细缴费按钮换行导致的余额卡过高；校正日历字重、手机提示字号，补齐空绑定与键盘/布局检查，保存同视口全页和局部并排证据。
- 同步0.13.2版本、根/前后端README、AGENTS、前端计划/开发文档及验收；后端仅更新版本元数据，API字段及数据库未改动。

### 进行中

- 本次界面重写与最终验证已完成，无进行中的界面实现任务；原业务Docker部署继续停机。

### 阻塞与风险

- 本次无实施阻塞。未恢复真实部署，未访问学校或执行绑定、支付、SMTP；截图全部使用合成数据。Firefox/Safari、屏幕阅读器与真实后端联调不在本轮范围。

### 下一步

- 保持原Docker业务停机；用户要求恢复部署时，使用原.env.local与三份编排校验配置，将前端镜像更新至0.13.2并核对入口/服务健康。

### 主要文件或模块

- frontend/src/components、features、styles、tests；docs/acceptance/frontend/0.13.2界面还原.md、design-qa.md与ui-rewrite截图；版本元数据与受影响README/规范。

### 验证

- sh deploy/check.sh通过：后端ruff、166 passed / 1 skipped、公开/内部协议和表目录检查、七域离线迁移；前端规则/类型/契约、49项单元组件、32项浏览器及构建通过。
- 最后手机样式修正后，在无网络Docker中重新完整复验前端49项单元组件、32项浏览器、规则/类型/契约及构建；elect-frontend:v0.13.2生产镜像构建通过。
- 最终本机Chromium视觉场景3项通过，1440/375px共16张页面/弹窗截图与参考并排检查通过；跨月日历、未来日期、366天限制、设置冲突核对、空绑定、未知支付恢复、双标签退出和图表资源释放通过。
- 初次收尾回归发现旧支付文案断言、空绑定夹具缺少meta.request_id，修正后复验通过。原测试断言的业务范围保留。

## 2026-10-03 · 重写项目README与明确文档职责

### 已完成

- 按用户要求重写根README，面向使用者与初次接触项目的开发者介绍功能、技术栈、Docker部署、本地开发、独立界面演示、目录和文档入口。
- 移除README中的阶段流水、个人联调/付款细节、临时停机记录和逐项验收链接；相关证据仍由既有进度、验收及运行文档维护，功能范围保留默认开关与支付未开放说明。
- 在AGENTS明确README职责和维护方式，进度、日期操作记录与临时部署状态写入进度或对应专项文档；本次无代码、接口、版本或部署配置变更。

### 进行中

- 本次文档重写与职责规范已完成；Docker部署保持停机。

### 阻塞与风险

- 本次无阻塞。支付功能仍未对外开放，本次文档整理不改变既有功能与验收边界。

### 下一步

- 保持Docker停机状态；用户要求恢复部署时，先使用原.env.local与三份编排校验配置，再启动并核对服务健康，停机/恢复过程仅记录在专项文档。

### 主要文件或模块

- README.md、AGENTS.md、PROJECT_PROGRESS.md。

### 验证

- README的13个本地文档链接全部有效，项目版本与前后端配置/锁文件一致，Node/npm/Python运行环境及依赖锁、启动入口检查通过。
- 四段Shell示例经bash -n语法检查通过，Docker部署命令与现有部署说明逐行一致；未执行启动命令，未启动容器或新增业务测试。
- README已无阶段流水、日期记录和本机地址；审查Git差异、文档分工、末尾换行及git diff --check通过。已检查子目录README与文档索引，无需因根README整理修改其入口，无AGENT.md。

## 2026-10-03 · 停止当前Docker部署

### 已完成

- 按用户要求确认当前部署为elect-local，使用原.env.local、compose.yaml/compose.local.yaml/compose.smtp-direct.yaml和项目名正常停止全部31个长期服务。
- 保留32个容器（含已完成的migrate）及MySQL、Redis、RabbitMQ三个原数据卷；历史测试/恢复环境继续停止，所有elect项目运行容器数为0。
- 同步README与运行状态文档，明确当前网页入口和SMTP定向通道已关闭。此次仅记录运维状态，版本、业务规则、Secret与部署配置无变化；已检查AGENTS及前后端/deploy README，无需同步修改，无AGENT.md。

### 进行中

- 本次停机已完成；elect-local与本项目历史测试/恢复环境保持停止，等待用户安排下一项任务。

### 阻塞与风险

- 本次无阻塞。停机期间网页、后台采集和邮件处理不可用；配置、待处理任务及订单台账保留，停机不改变持久业务状态。

### 下一步

- 保持当前停机状态；用户要求恢复部署时，先对原env与三份编排执行config --quiet，再显式up --wait并核对31个长期服务及/healthz。

### 主要文件或模块

- Docker项目elect-local；README.md、PROJECT_PROGRESS.md、docs/runbooks/运行状态与容量.md。

### 验证

- `docker compose ... -p elect-local stop --timeout 30`返回码0；`docker ps -a`确认32个保留容器全部exited，`docker ps`确认所有elect项目运行数0。
- 停机前后数据卷名称逐项一致，三个原卷全部保留；其他五个运行中的非本项目容器ID逐项一致。
- `ss`确认6874/16874均无TCP监听；原入口/healthz连接失败，curl返回码7、HTTP 000，符合停机状态。

## 2026-10-02 · 部署资源检查与停止全部测试容器

### 已完成

- 按用户要求检查已部署elect-local v0.13.1的CPU、内存、网络、块设备I/O、容器限额、重启/OOM、数据卷、日志和宿主机磁盘。
- 根据用户追加指令，显式停止全部30个运行中的elect-test-t6测试容器；保留容器、三个数据卷和原真实验收/订单记录。结束时所有elect测试容器均未运行，elect-local的31个容器仍全部healthy，其他项目运行状态保留。
- 停止前后分别进行35秒cgroup采样：测试环境原平均占用2.59 GiB内存和整机13.11% CPU；停止后elect-local平均2.74 GiB、整机13.39% CPU（6核口径），整机平均CPU由34.25%降至18.89%，期末可用内存由5.23 GiB增至8.04 GiB。
- 将测量口径、采样时段、主要组件、磁盘内容和停止状态同步至运行状态与容量文档；此次为运维状态记录，未修改应用版本或业务规则。提交前检查README、AGENTS及子目录README，项目总览、架构、启动入口与开发规范无变化，无AGENT.md。

### 进行中

- 本次资源检查和测试容器停机已完成；真实D02自动终态、生产异机/PITR与T8发布继续按既有计划保留未验状态。

### 阻塞与风险

- 本次无阻塞。当前部署无容器重启、OOM kill或容器Swap占用，宿主机磁盘仍有约100 GiB余量。
- 35秒短时采样不能替代并发压测或全天容量评估；保留的测试卷/历史镜像仍占磁盘，停止测试容器没有删除验收证据，也未进行学校、支付或邮件外发测试。

### 下一步

- T8发布容量评估时，在独立目标机采集elect-local的24小时CPU/内存峰值及MySQL/binlog日增量，形成上线资源预算；当前测试环境保持停止，后续有验收需要时再显式启动。

### 主要文件或模块

- Docker项目elect-local/elect-test-t6；PROJECT_PROGRESS.md、docs/runbooks/运行状态与容量.md。

### 验证

- `docker stop --time 30`成功停止30个指定测试容器，返回码0；`docker ps`与Compose项目列表确认测试运行数0，elect-local运行数31/健康数31/重启计数0。
- `docker volume ls`确认elect-test-t6的MySQL、Redis、RabbitMQ三个原数据卷保留；入口与healthz均HTTP 200。
- cgroup v2停止前14:43:41–14:44:16及停止后14:46:51–14:47:26（Asia/Shanghai）采样完成；本机free/proc、df、Docker镜像/缓存、数据卷和日志用量检查完成，结果见运行文档。
- 用户询问口径后，原生`docker stats --no-stream`复核31个当前容器合计2.73 GiB；26个独立Python业务容器在35秒样本中平均合计2.01 GiB，memory.stat快照匿名驻留内存约2.67 GiB，主要开销为多进程常驻内存。文档分别记录平均值与快照值，扣除inactive_file，不把限额/测试/镜像磁盘量当作内存占用。
- 采样数值与文档各自记录精度、末尾换行、测试卷保留及`git diff --check`检查通过；仅更新两份相关运行记录文档，无业务代码改动。

## 2026-10-02 · 按学校快照覆盖绑定与默认回退（0.13.1）

### 已完成

- 本机部署与HTTP/绑定受理修复415d242已提交推送dev，最新Actions36936491533全部成功。
- 根据用户明确规则，成功且结构有效的学校B02列表完整覆盖当前绑定；缺席记录inactive且保留历史，默认仍在就保留，不在按学校返回的第一项回退，成功空列表清空默认及监控目标。
- 复用已有默认/监控Saga，支持null目标清空；持久保存成功快照第一项，在途默认失效补偿后按最近成功快照重新对齐，不直接绕过监控屏障修改默认。查询失败不覆盖，未知学校写台账不清除。
- 修复已部署v0.13.1。本机真实本人验证码登录/同步通过，当前列表与学校均1间、无旧rechecking条目，当前有效默认保留；手动余额刷新202及服务端succeeded、新鲜余额读取通过。桌面/手机四页、HTTP会话/CSRF、停止本地重试、双标签退出均通过，0页面异常/0测试学校绑定写。
- 同步当前规则、契约/架构/AGENTS、前后端版本/锁文件、部署模板和独立SQL回归；新t7_sync_smoke加入test-stack/CI。

### 进行中

- 本机部署与此次同步规则修复已交付；真实D02自动终态、生产异机/PITR和T8发布仍按原计划继续。

### 阻塞与风险

- 本机部署无阻塞。学校失败/异常响应仍保留最近数据，不能当成空列表；按用户明确规则，成功空列表会清空当前绑定/默认，历史与未知写入证据保留。
- 域名/入口证书暂不配置，唯一项目入口10.8.0.88:6874；指定SMTP启用并使用物理网卡定向出口，公共支付保持关闭。

### 下一步

- 只读取得本人1元订单D02/D04正确关联与真实终态证据，再补齐支付自动终态验收；T8前配置异机备份/PITR和发布回滚清单。

### 主要文件或模块

- Room mirror/repository/sync_defaults/defaults/default_saga；t2/t3回归、t7_sync_smoke、test-stack和真实浏览器脚本；版本/锁文件及相关架构/契约/部署文档。

### 验证

- 后端ruff/166项测试通过、1项专用MySQL跳过，公开/内部契约与七域目录通过；前端lint/typecheck/47项测试/契约类型/生产构建通过。锁文件最终审查恢复两处误改的第三方Node最低版本，逐包比对确认仅项目版本变化，第三方依赖元数据保持原值。
- 实际隔离MySQL/合成学校验证学校第一项不同于排序、已有默认不变、缺席默认回退、监控跟随/保留历史、失败不覆盖、成功空列表清空、空列表后恢复、在途失效默认补偿后重选；T2、T3默认恢复/租约、绑定、删除必要回归全部通过，没有真实学校写入。
- 真实HTTP浏览器本人同步与新鲜余额刷新通过；默认规则本次命中preserved，缺席/空列表/竞态由隔离SQL验证，分别记录。域名/入口TLS仍跳过，邮件未自动发送正文，不改变此前T5接受/收件记录。

## 2026-10-02 · 本机私网部署与HTTP登录修复（0.13.0）

### 已完成

- 按用户要求建立独立 elect-local 本机部署，入口仅为 http://10.8.0.88:6874；暂不配置域名或入口证书，内部TLS保留。生成新受限Secret、七域空库和独立持久卷，未导入合成业务数据。
- 增加显式私网HTTP模式、精确IPv4/端口Origin校验、独立HTTP会话/nonce Cookie及Nginx Host限制；HTTPS保留原Cookie和证书预检。小网段避免历史验收网络耗尽默认地址池。
- 用户指定使用email_auth.txt；由专用进程内存解析并导入SMTP Secret，本机明确开启SMTP。普通连接被透明代理重置，物理网卡直连/TLS通过；常驻认证通道只接受指定SMTP目标，监听Docker网桥，SMTP密码仅给Notification，不改变全局代理。
- 用户反馈登录页不可用，生产HTTP浏览器复现crypto.randomUUID缺失，修复请求/幂等意图/快照修订为安全getRandomValues UUID v4回退，重建并部署前端。真实学校验证码登录、本人绑定读取、四页×桌面/手机、刷新会话、Origin/CSRF和双标签页退出全部通过。
- 用户绑定页反馈后，本机Room/Adapter/Worker明确开启新增/解绑写开关，仍由用户在页面确认目标后执行。修复503 FEATURE_DISABLED明确未受理仍留恢复记录的问题，增加停止单条历史本地重试（不发学校请求/不撤销学校受理）；依赖503/网络未知继续保留原键。
- 停止已完成的T7合成源/隔离恢复长期容器释放本机资源，保留全部卷和原真实T6项目/订单记录。定向SMTP通道改用轻量标准库健康探针，避免低CPU限额下导入业务依赖导致探针超时。
- 同步README、AGENTS、前后端/部署README、公开Cookie契约/版本、架构、部署与邮件运行说明；本机凭据、env、Secret、验证码/OCR产物不提交。

### 进行中

- 本机部署交付与定向验证已完成；T6真实D02自动终态、生产异机/PITR和T8发布按原计划继续。

### 阻塞与风险

- 本机部署无阻塞。域名/入口证书按用户要求暂不配置，HTTP只用于指定私网入口；根据用户绑定页反馈，本机启用页面确认后的新增/解绑；支付写和支付验收标志仍关闭。
- 用户指出手动余额刷新SCHOOL_INVALID_RESPONSE并确认属于学校错误；该次余额读取未成功，保留未知/最近成功数据，不将页面和登录通过称为本次新鲜余额通过。学校返回有效数据后的余额复核另行记录。
- 本轮SMTP验证到连接/最终TLS/账号认证，没有自动发送正文，不替代T5服务器接受或最终收件证据。真实D02仍待验，不将此前1元到账当作自动终态证据。

### 下一步

- 只读核对本人1元原订单的D02/D04关联与真实终态映射，取得证据后补齐支付验收；T8前配置异机备份/PITR和发布回滚清单。

### 主要文件或模块

- deploy/compose.local.yaml、compose.smtp-direct.yaml、.env.local.example、nginx/local.conf.template；common/runtime、gateway/cookies/api/query_api、deployment/email_auth/configure_smtp/smtp_direct_proxy。
- frontend/lib/uuid、API客户端/意图/采集快照、local-browser专用脚本及HTTP回归；docs/runbooks/本机私网部署.md、docs/acceptance/local-deploy/及受影响契约/文档/锁文件。

### 验证

- 后端ruff、166项测试通过/1项专用MySQL测试跳过，17项新增覆盖HTTP授权/Origin、两种Cookie实际登录/CSRF/退出和SMTP目标/认证/Secret。协议/数据库目录/公开契约检查通过。
- 前端lint/typecheck/47项单元组件/契约类型通过；Docker生产构建成功，HTTP浏览器验证四页×1440/375px、真实学校验证码登录/绑定读取、会话恢复/双标签页退出、跨来源/缺CSRF403和0页面异常；最终复验含历史本地重试停止，实际学校绑定POST为0，无API mock或测试触发的真实学校写入。
- 首次浏览器检查定位HTTP随机ID故障后修复；下一次脚本能力检查遗漏必需binding_id，修正验收请求参数后最终整套通过，未放宽业务校验。
- 31个长期服务全部healthy，七域迁移成功；Nginx语法/入口/healthz/登录协议200。Compose唯一发布10.8.0.88:6874→80，Nginx无入口证书挂载；127.0.0.1及两个物理网卡IPv4的6874连接均被拒绝。
- 由真实Notification Worker配置连接指定SMTP，物理网卡定向通道、最终证书TLS和AUTH认证通过，QUIT结束，message_sent=false；没有关闭TLS验证或输出密码/完整邮件地址。

## 2026-10-02 · T7集中验证与恢复交付

### 已完成

- 0.12.0提供仅Docker的一致性AES-GCM快照/已关闭binlog封存、完整认证/空库/停应用门禁、默认无外发的隔离恢复和运行状态入口，运维与前端交付文档同步。
- 独立源/恢复项目实测62表行数一致、样本和凭据密文可读；快照后模拟D01一次/SMTP接受一封，旧快照恢复后保留unknown且零重发/零采集，重复门禁通过。RPO4.795秒、RTO62秒仅为本机小数据演练。
- 100模拟计划、2 Scheduler、8同进程并发，100唯一样本/签名唤醒，55.36样本/秒、学校峰值5；OCR冷加载107964KiB。连接池总预算125/200和磁盘/积压/未知/队列状态记录。
- 生产静态页面经Nginx/真正Gateway与SQL的无API mock回归通过：四页×两屏宽、跨站/CSRF403、已知他人Binding404、双标签页退出401。补齐44px触控、表格键盘区域、监控错误关联/修正和隐藏时钟暂停。
- 097997f的最新[Actions 36918846146](https://github.com/ChaceQC/elect/actions/runs/36918846146)全部成功，证明此前默认Saga准备不足失败已修复；T7新步骤加入CI，最终本批检查继续跟踪。

### 进行中

- 本批最后检查、提交推送和最新Actions核对，不再扩展本轮范围。

### 阻塞与风险

- 无独立实现阻塞。按用户要求跳过生产证书部署/更换，保留测试HTTPS/内部TLS。真实D02支付映射仍500，未设置验收标志；不将1元用户付款/B02增量混作状态枚举证据。
- 生产异机/PITR/持续15分钟备份频率及人工日历、实际200%缩放/屏幕阅读器尚未验证；本机恢复结果不等于持续生产灾备，T7/M3不提前全勾选。

### 下一步

- 只读核对本人已支付D04明细与1元原订单关联标识，取得D02准确参数/真实终态映射；实际部署前配置异机备份目标并演练PITR/持续频率，再推进T8发布清单。

### 主要文件或模块

- services/deployment备份/恢复/聚合状态、t7恢复/容量/OCR/会话驱动、deploy的ops/restore/t7覆盖与Shell入口、生产浏览器脚本、F7公共组件/样式、CI与docs/runbooks/acceptance/计划。

### 验证

- 后端149通过/1项显式MySQL测试跳过，ruff/契约/目录/DDL通过；新Crypto6项含大文件、错误密钥、截断、篡改/追加和权限。仅Docker全套149后端/41前端/29生产浏览器通过，随后新增监控错误关联定向及包含五屏宽登录的7项回归通过；前端总数42，最终CI再次核对。
- 全新独立test-stack七域与30长期服务健康；实际依赖/进程故障、取消/旧epoch/SMTP模拟边界全部通过。Docker仅需验证与无mock全栈浏览器、加密恢复、容量/OCR分类证据已保存docs/acceptance/t7。
- 首次恢复清点发现MySQL元数据字段大小写问题，改用显式AS name后新隔离演练完整通过；未覆盖失败产物。MySQL强制重建后所有62表结构/行数一致；原真实测试项目未用于合成恢复/压力，未新增真实学校绑定或邮件。

## 2026-10-02 · 支付取消、1元付款与CI失败修复

### 已完成

- 0.11.0新增本人支付取消按钮/API与payment_0004：独立取消意图、版本/归属/CSRF、立即阻断后续派发、在途租约安全结束后释放占位；保留原键和学校永久发送台账，不撤销学校订单、不退款。
- 按用户更新范围取消原10元本地意图，执行一次1元D01/E链路并提供仓库外私人二维码；用户确认成功支付，精确匹配同一寝室的新鲜B02较付款前增加1.00元。
- 查明两次失败Actions（36912271378/36914180079）均在T4依赖prepare的enable断言。T6合成账户仅等绑定就返回，留下默认Saga队列，后续固定推进5次不足。实际复现默认未确认/切换pending、启用422；新增等待本人默认终态的有界测试准备，保留业务拒绝。
- 修复后T6合成/实际MySQL取消通过，实际Redis/MySQL/MQ中断与恢复通过；生产浏览器回归改为build/preview，解决开发按需优化引发空白加载的验证缺口。

### 进行中

- 完整容器离线与29项生产浏览器回归已通过；全新独立项目正在完成健康收尾，提交推送后等待最新GitHub Actions成功。T7备份恢复、容量与运行状态入口随后继续。

### 阻塞与风险

- D02 HTTP200/业务500/data=null，自动支付终态映射未验证；用户付款与B02增量分别记录，T6-04/P7-06/M3不提前完成。公共支付验收标志保持false。
- 本地取消无法保证学校旧二维码失效；提示勿扫描旧码。第一次付款后人工验证码重新登录失败，随后复用既有加密授权只读核对成功，不新增订单。

### 下一步

- 取得本批完整Docker与最新Actions绿色结果，随后实现加密一致性备份及无外发隔离恢复，并测量RPO/RTO。

### 主要文件或模块

- Payment取消/DTO/迁移/恢复、Gateway/OpenAPI与前端取消/原订单恢复；T6真实专用脚本、合成默认准备与依赖故障脚本；锁文件、部署模板和相关契约/学校/验收文档。

### 验证

- 后端ruff与143测试通过，1项需要专用MySQL跳过；公开契约/数据库目录通过，前端取消5项组件及lint/typecheck通过。
- 两个Actions失败日志和本地同条件复现均指向默认Saga准备不足；修复后T6与真实Redis/MySQL/MQ依赖演练通过。完整29项开发服务器浏览器中2项空白加载失败，因此改用生产build/preview后重新验证，不靠重试掩盖。
- 原10元取消与1元建单/付款后只读分类记录已脱敏保存，无私人支付票据/二维码进入仓库。
- 取消后原引用跨组件内存残留已修复，新增独立断言；生产build/preview完整29浏览器、41前端单元组件、143后端通过（1项专用MySQL跳过），deploy/check.sh仅Docker全套通过。

## 2026-10-02 · T7集中验收开始

### 已完成

- 按用户要求开始 T7，阅读总计划、P8、F7/F8、架构与部署文档，核对 dev 工作区干净。
- 明确跳过部署证书/更换域名证书演练，保留测试 HTTPS、内部 TLS 与生产安全约定；T6 真实到账未确认，支付保持关闭。
- 已补齐跨标签页退出/登录通知、旧缓存/草稿清理与后台恢复时会话核对；修复401初始化通知互相触发的问题。五种屏宽四页/弹窗、长错误、日期错误关联、图表观察器释放定向通过。

### 进行中

- 用户追加1元支付与取消支付按钮：先实现本地取消/占位释放与在途栅栏，取消原10元后按新授权建1元订单。T7备份恢复和容量/运行状态入口随后继续。

### 阻塞与风险

- 无独立实施阻塞。T6-04/P7-06 真实状态映射与到账仍未验证，T7/M3 不提前标为全部完成；本轮不执行新的真实副作用。

### 下一步

- 实现支付取消接口、持久取消屏障与界面；验证跨用户404、重复取消、在途拒绝和已支付禁止取消，再执行指定1元验收。

### 主要文件或模块

- frontend 的会话、公共样式、日期选择器及浏览器回归；docs/decisions/T7集中验收与恢复.md；后续 deploy 与 backend/services/deployment。

### 验证

- 已确认 dev 跟踪 origin/dev、仅根 AGENTS.md 生效、无 AGENT.md；现有 elect-test-t6 的30个长期服务健康，后续使用独立项目。
- 前端lint/typecheck与39项单元组件通过；T7新增7项浏览器场景的五种屏宽/图表6项通过，双标签页修复401通知循环后定向通过。初次测试错误选择了无支付入口的明细页，已修正到寝室详情，不更改产品入口。
- 原10元订单真实只读回查仍awaiting_payment，未确认学校终态；未新建1元订单、未执行付款。

## 2026-10-02 · T6订单与二维码实现

### 已完成

- 0.10.0实现T6-01..03/P7-01..05与F6：D01永久单次台账、E01–E04独立会话、E02/E03未知屏障、本人图片、Payment Worker/恢复器/续租/迟到栅栏、签名Outbox/Inbox与安全D02/D04回查。
- 同订单QR并发合并、每原键持久引用和前端响应丢失/关闭重开恢复；不以二维码认定支付、不直接加余额。契约、迁移、部署权限与文档同步。
- 真实本人验证码登录/默认/B02只读通过；当前两个指定关系所需整数为10/11元，已按范围完成一次10元真实D01和E01–E04，二维码ready；原订单awaiting_payment，D02返回SCHOOL_INVALID_RESPONSE，未确认付款。用户要求本轮只交付代码，暂不扫码。

### 进行中

- 本轮代码交付完成：a657620、ff25ff2已推送origin/dev，工作区确认干净，未合入main。仅Docker检查与30个长期服务全部healthy复核通过。T6-04/P7-06等待用户后续付款验收；第二笔未执行，T6/M3不提前完成。

### 阻塞与风险

- 实现无阻塞。学校D02映射尚未验证，默认精确映射为空；同寝室一个未解决订单约束不能为第二笔绕过。公共写与验收标志仍false。

### 下一步

- 下次用户继续付款验收时，只读核对原10元订单的D02/D04及学校余额，取得真实状态映射；首笔确认终结后按最新余额选择较大整数，完成T6-04/P7-06。

### 主要文件或模块

- backend/services/payment与school_adapter支付模块、两个域迁移、gateway、内部DTO、部署权限/Compose、frontend/features/payments、T6烟测/真实专用脚本、docs/contracts/database/decisions/acceptance。

### 验证

- ruff、143项后端测试（1项需专用MySQL跳过）、39项前端测试、完整22项浏览器回归通过；开发服务器初次存在间歇加载失败，单项和完整回归重跑通过。实际MySQL/合成学校验证五并发幂等、跨用户404、二维码MIME/原键合并、响应丢失/阶段恢复、旧epoch拒绝以及不以加法造余额。新增DTO回应校验后的实际MySQL/合成学校回归通过；deploy/check.sh仅Docker执行143后端/39前端/22浏览器及契约/DDL全部通过。真实Redis/MySQL/MQ中断恢复验证通过；依赖故障期间与T6合成测试并发造成503，恢复后串行T6回归通过。

## 2026-10-02 · T6 能力与本地订单首批

### 已完成

- 开始T6：支付能力使用应用1–500元整数政策，标明金额来源；本人建单/订单读取、Payment事务幂等与未解决订单槽位、Outbox/审计、迁移和内部权限已实现。
- DTO/OpenAPI/前端生成类型及数据库目录同步；支付默认关闭，原键重放返回同一订单，不因二维码失败重新建单。

### 进行中

- Adapter D01单次dispatch、E01–E04独立会话与表单未知屏障、Worker/恢复器和F6前端；T6-01..04不提前勾选。

### 阻塞与风险

- 实现无阻塞。用户指定auth.txt本人默认寝室、各一个高于/低于最新余额的金额；学校状态映射仍未验证，同寝室只能保留一个未解决订单，第二笔需第一笔真实终态后执行。实际扫码付款由用户完成，默认能力不提前开放。

### 下一步

- 实现Adapter D01及E02/E03持久发送台账，验证响应丢失/重启只能回查，接通Payment Worker和二维码本人图片接口。

### 主要文件或模块

- backend/services/payment、school_adapter内部DTO、gateway/payment_api.py、部署权限/Compose、docs/contracts、docs/database、T6决策、frontend/src/api/generated.d.ts。

### 验证

- 后端ruff通过，pytest 130通过/1项需显式MySQL环境跳过；新增16项金额/验收开关测试。OpenAPI/内部DTO/数据库目录生成通过；实际MySQL竞态与外部学校尚待后续验证。

## 2026-10-02 · T5 主分支交付

### 已完成

- T5 实现提交 660b3cc 的完整 GitHub Actions 已成功：[容器验证 36893685280](https://github.com/ChaceQC/elect/actions/runs/36893685280)，包含规则/契约/构建/浏览器与隔离容器集成。
- 确认 main 的严格必需检查 check、PR 与管理员约束仍生效；当前 dev 尚未包含上次 PR #2 的 main 合并提交 f8ce023。
- 将 origin/main 合入当前 dev，无冲突、无业务源码差异；只补齐主分支祖先关系与本次交付进度。
- 同步提交 5cb00c7 的 [push Actions](https://github.com/ChaceQC/elect/actions/runs/36900430563) 与 [PR Actions](https://github.com/ChaceQC/elect/actions/runs/36900491814) 全部成功后，核对 head、严格检查与最新 main，再合并 [T5 PR #3](https://github.com/ChaceQC/elect/pull/3)。
- PR #3 于上海时间 2026-10-02 01:43 合入 main，merge commit 为 4ac0127；未使用 admin、自动合并或绕过保护。已将本地 main/dev 快进到该交付提交，保留 dev，并在 dev 更新本次完成记录。

### 进行中

- 无 T5 合并工作进行中；main 例行 push CI 由合并触发，分支同步和完成记录在 dev 正常推送。

### 阻塞与风险

- 无合并冲突或交付阻塞；合并前最新提交两套 Actions 均已成功，未用旧提交绿色结果代替。
- 真实 SMTP/学校写/支付开关保持默认关闭，本次不重新执行真实外发或学校操作。

### 下一步

- 实施 T6-01/P7-01 支付能力政策与幂等台账；真实支付开关保持关闭，后续合入 main 继续经过 PR 与最新 Actions 门禁。

### 主要文件或模块

- PROJECT_PROGRESS.md、dev/main 的 Git 祖先关系与 T5 交付 PR；T5 源码不变。

### 验证

- 工作区开始时干净，dev 跟踪 origin/dev；fetch 后确认 main=f8ce023、dev=660b3cc，原 dev 缺少 main 最新合并提交。
- GitHub API 确認 660b3cc 的 check 为 GitHub Actions/success；main 必需 check/app_id=15368、strict=true、审批数0、enforce_admins=true。
- git merge --no-commit origin/main 成功，无冲突；本次仅 Git 同步和进度文档，不新增或重跑本地业务测试。
- 合并前 PR head=5cb00c7、base=f8ce023、mergeStateStatus=CLEAN，push/PR check 均为 SUCCESS；合并后 GitHub main=4ac0127，本地 main/dev 快进成功。完成记录另在 dev 提交推送，不直接推 main。

## 2026-10-02 · T5 与 M2 完成

### 已完成

- T5-01..04、P6-01..05、F5 完整状态实现与必要验收完成，工程版本0.9.0；低余额次数/回差小步4b51314已提交推送。
- Notification独立邮箱密钥/AAD、持久job/租约/epoch、固定Message-ID、每次当前许可、DATA前发送边界、三次有限重试与unknown占名额、Outbox/Inbox进度/结果镜像接通。
- 前端展示SMTP接受/失败/重试时间/未知占次数、采集周期故障与取消在途；新增三个真实后台进程与最小队列/内部接口权限。
- 真实本人学校验证码登录、B02新鲜采集到指定SMTP一封发送成功，job/Monitoring均sent且只一次attempt；用户于2026-10-02确认测试邮箱收到。临时阈值为真实余额加5.00元，总次数1，验收后原配置恢复并关闭。
- 验证学校验证码：完全省略字段和有效uid留空答案均拒绝，正常验证码登录通过，保留原学校验证码链路。
- 定位SMTP连接重置为Clash TUN的Match/PROXY路径；物理网卡直连TLS成功。真实验收用限定单SMTP端点、随机认证、单连接的临时CONNECT通道完成，结束自动关闭，未改系统代理。
- email_auth.txt按五行格式仅由专用进程在内存解析；未直接查看、未进入Git/镜像。auth.txt权限保留600，凭据经匿名stdin进入验收容器，无明文副本或命令行凭据。

### 进行中

- T5实现与最终定向验证完成；本批提交推送dev，无业务实现待办。

### 阻塞与风险

- 无T5实施阻塞，真实SMTP与用户收件确认均通过。默认真实SMTP/学校写/支付仍关闭。
- 普通直连TCP仍受本机TUN路由影响，本次临时通道不是生产网络配置；正式部署须提供可达SMTP网络或明确代理。
- 本次真实内部联调为正式业务代码/实际MySQL与内部ASGI，未宣称公网完整部署/容量/集中故障演练；这些范围属T7。低余额通过临时提高阈值触发，不声称自然低余额周期。

### 下一步

- 按T6-01/P7-01实现支付capabilities与金额政策，再建立本地幂等订单/一次学校dispatch台账；真实支付开关继续保持false，未指定金额时不执行建单或付款。

### 主要文件或模块

- Monitoring alert_snapshot/delivery_reports/alert_recovery/permits，Notification connection/smtp/repository/worker/results/recovery/job/template，monitoring_0005、notification_0002。
- 公共邮箱加密实现移入common，两个领域保留独立密钥/AAD；重构仅复用加密基础，控制许可、结果镜像和恢复仍分责。
- Secret/队列/Compose、前端NotificationStatus/MonitorPage、T5验收/运行说明、学校验证码分类记录与所有受影响README/计划/契约/进度。

### 验证

- 事件增量实际MySQL、114项后端/空库及旧T1–T4故障回归已通过；遵循用户要求，此批未重复整套大型故障测试。
- 此批后端ruff、23项定向契约/事件/凭据/Secret检查、公开/内部协议/七域目录一致性通过；前端5项定向组件、类型和生产构建通过。
- t5_delivery_smoke验证SMTP接受/永久拒绝/临时重试、固定Message-ID、重复事件/job、双Worker、关闭零连接、DATA后断连/租约丢失unknown不重发，全部通过。
- 独立真实MySQL/Redis/迁移和正式代码链路通过；分类证据docs/acceptance/school/T5-live-delivery.json，用户收件已确认，未输出学校/邮件地址或凭据。
- 学校无验证码省略/空答案拒绝有分类证据；代理TUN路径失败、物理网卡TLS成功、临时通道真实单封SMTP接受均已验证。
- 重建后Monitoring/Room/Notification、三个新增后台进程、Notification Relay和RabbitMQ定向健康检查通过；SMTP默认关闭。286项本地文档链接、shell语法、锁文件同步和git diff --check通过。

## 2026-10-01 · T5 事件规则完成

### 已完成

- P6-01/02、T5-01：新鲜样本事务内的低余额 episode/slot、回差、含首封总次数、未知占名额、配置计数迁移、合法序号释放和跨事件冷却。
- 新增 monitoring_0005；四个完整失败采集周期建立独立故障事件，成功关闭，不使用低余额额度。
- 本地邮件凭据保护小步 fc6a9e0 已提交推送 dev；已按用户最新明确要求同步本轮真实投递范围，email_auth.txt 未直接读取。

### 进行中

- Notification 持久 job、发送前许可、DATA 边界/恢复、结果镜像与前端邮件状态。

### 阻塞与风险

- 无实施阻塞。真实邮件已获指定目标授权，先验证模拟故障边界再执行；SMTP 接受与邮箱实际收件分别记录。
- 本批合成 sent/unknown 直接写状态，只能证明事件计数规则，不能称为投递验收；M2 未完成。

### 下一步

- 实现 Notification Worker/恢复器及本域密钥、队列权限；完成 SMTP 接受/拒绝/正文后断连和进程故障验证，再执行真实本人采集到指定邮箱链路。

### 主要文件或模块

- monitoring/alerts/faults/results/repository/recovery、monitoring_0005、t5_alert_smoke、schema-catalog 与 T5 决策/验收和计划文档。

### 验证

- ruff 通过，pytest 114 passed / 1 skipped，七域目录/DDL 检查通过。
- 全新 elect-test-t5 Docker 空库与全部 T1–T4 脚本通过，实际 Redis/MySQL/MQ 中断、SIGKILL、多 Worker/重复消息恢复通过。
- t5_alert_smoke 的严格阈值/负余额/回差/防重、未知额度、上限降低/提高/计数迁移、跨事件冷却和四周期故障/成功关闭检查全部通过。
- git check-ignore 证实根和两端 email_auth.txt 排除且未跟踪，未读取文件内容；提交前检查差异与受影响 README/AGENTS/进度。

## 2026-10-01 · T5 实施开始

### 已完成

- 核对 T5/P6、F5 和 T3 发送许可；确认当前 dev 工作区干净。用户已将本轮范围调整为包含真实邮件投递，配置与指定收件人由本地 email_auth.txt 提供；先验证模拟故障边界，再执行真实验收。
- 固化 T5 事件、次数、恢复和模拟验收范围，见 docs/decisions/T5低余额与邮件.md。
- 按用户补充，为本地 email_auth.txt 增加 Git/两端 Docker 排除规则，文档记录五行格式、禁止直接读取及仅限后续专用本地测试进程内存解析的约束；尚未读取该文件；真实验收仅由专用进程在内存解析，不直接查看。

### 进行中

- P6-01/02：接入新鲜样本、episode/slot、回差、跨事件冷却与配置迁移；随后接入持久投递与前端状态。

### 阻塞与风险

- 无代码实施阻塞。真实投递已获用户明确授权；配置内容不直接读取，SMTP 接受与实际邮箱收件分别记录，验证前不标 M2 完成。
- 需要将原发送许可模块按授权检查、结果镜像和恢复职责拆分；仅影响 T5 发送流程，保留已有取消线性化语义。

### 下一步

- 完成事件规则与 MySQL 次数/配置/回差检查，提交推送该小步；再实现 Notification job、发送边界与模拟 SMTP 验收。

### 主要文件或模块

- Monitoring results/configuration/repository/permits、Notification、迁移与 T5 决策文档。

### 验证

- 已确认 dev 跟踪 origin/dev，初始工作区无未提交改动；AGENT.md 和子目录 AGENTS.md 不存在。
- 凭据规则已通过 git check-ignore、未跟踪检查和 git diff --check；新增事件代码验证单独记录。

## 2026-10-01 · Actions 修复与 main 合并门禁

### 已完成

- 定位最近四次 `dev`/`main` 容器 CI 失败：`test-t4-dependencies.sh` 将共享目录改为 UID 10001、0700，普通 Runner 无法写入 `hold.log` 或检查就绪文件；此前 root 本地验收掩盖该权限错误。
- 修复为保留宿主机属主、共享 GID 10001 和 0770 权限，正式 Secret 与生产服务权限不变。
- 同步 AGENTS、README、开发/实施/部署说明，并新增 GitHub 协作流程。按用户明确范围，当前开发分支直接 commit/push，无需 PR；仅合并到 main 时需要 PR，合并前确保最新提交的 Actions 全部成功。
- CI 对所有分支 push 和目标为 main 的 PR 执行，保持必需作业名 `check`，同一 PR 新提交取消旧运行。
- 已在 GitHub 为 main 启用并核对 PR、严格必需检查 `check`（App ID 15368）、管理员约束、禁止强推/删除；dev 已取消 PR/推送前检查要求，允许直接提交推送，保留禁止强推/删除。
- 初始权限修复 PR #1 的最新提交 28c6b61 已在 Actions 全部成功后合入 dev（601cb9c）；当前开发流程文档修正在 dev 直接提交推送，更新既有 main 交付 PR #2，不再创建 dev PR。

### 进行中

- main 交付 PR #2 等待最终文档/CI配置提交的完整 Actions；最新提交全部成功后才合并。

### 阻塞与风险

- 无已确认实施阻塞；修复完整 CI 已通过，main 保护已生效。流程文档/触发配置更新后仍需重新验证最新提交，成功前不得合并。
- 学校/SMTP/支付验收范围不变，本次只修复合成故障验收与开发流程。

### 下一步

- 将流程文档直接提交推送 dev，等待 PR #2 最新提交的 push/PR Actions 全部成功后合入 main。
- 完成修复交付后按 T5-01/P6-01 实现低余额 episode/slot、总次数含首封、冷却/回差与取消边界。

### 主要文件或模块

- deploy/test-t4-dependencies.sh、.github/workflows/check.yaml、AGENTS.md、README.md、docs/GitHub协作与合并流程.md 及相关开发/实施/部署文档。

### 验证

- 已读取 Actions 运行 36875792322 的失败日志，确认离线/浏览器步骤通过、故障共享目录的 `Permission denied` 导致容器集成失败。
- 开始时工作区干净，dev/main 均在 9d8c8cd，未启用分支保护；已从 origin/dev 创建 codex/fix-actions-pr-gate，未直接改动受保护目标分支。
- 本地以宿主机 UID 1000 复现原目录的写入失败；修复后宿主机日志写入/追加、容器 UID 10001 状态/就绪写入、宿主机状态读取均通过，属主保留1000、组10001、权限0770。
- [Actions 36877986899](https://github.com/ChaceQC/elect/actions/runs/36877986899) 完整通过：后端107 passed/1 skipped，前端33项、Playwright20项、空库/迁移/权限/可靠事件/T2-T4脚本、实际Redis/MySQL/MQ故障恢复；普通GitHub Runner验证原权限错误已消失。未调用真实学校、SMTP或支付。
- main/dev 最终分支保护 API 核对：main 严格检查+PR+管理员约束；dev 的 PR/推送前检查均为 null。shell语法、受影响文档链接与 `git diff --check` 通过；最终提交的 Actions 结果以 [PR #2](https://github.com/ChaceQC/elect/pull/2) 最新检查为准。

## 2026-10-01 · T4 完成

### 已完成

- T4-01..04、P4/P5b、F4/F5-05实现与验收完成，版本0.8.0。查询263e736、采集引擎9007a6b、界面/故障交付1c798ac均已提交推送；已从dev快进合并并推送origin/main。
- 余额按本人Binding/学校roomId精确匹配，合并请求不混用房间；缺席/未知值保留该房间成功缓存。C02七天窗口/修订快照、Decimal聚合与保守覆盖度接通。
- 持久Scheduler/Worker/恢复器、短租约/续租/三次重试/栅栏、Outbox/Inbox、唯一样本、完成槽防重、运行取消与固定成员分页接通。
- 正式总览、范围草稿/URL恢复、日周月图表、采集分页与立即采集/取消、桌面和375px接通。图表按需加载，修复ARIA未知值/弹窗空白误关闭等回归问题。
- 生产前端真实学校只读通过：本人B02余额刷新、最近7天C02、6个已知记录日/partial、持久Scheduler/Worker采集1条balance_only、快照读取、原配置恢复与退出。

### 进行中

- 无T4实现进行中；M2仍等待T5邮件闭环。

### 阻塞与风险

- 无T4实施阻塞。当前只采余额，电表未知保持null，不执行SMTP/支付。
- 学校完整覆盖/稳定来源ID/频率上限未确认；真实账号仅1个绑定，双房间隔离为合成学校+实际数据库证据。
- 故障脚本人为推进持久租约/重试与已退出合成账号的Redis锁以缩短等待，不宣称完整自然小时周期或公网部署已验收。

### 下一步

- 按T5-01/P6-01实现新鲜有效样本驱动的低余额episode/slot、总次数含首封、冷却/回差、配置修改与取消边界，再接通Notification持久发送job。

### 主要文件或模块

- Room/Adapter/Gateway/Monitoring、monitoring_0004、25进程Compose和依赖故障入口；frontend/features/history、RunControls、URL日期/快照、图表、Modal。
- docs/acceptance/T4验收记录.md、前端四张合成截图、学校分类结果与所有相关计划/架构/部署/README。

### 验证

- 完整Docker检查通过：后端ruff/107 passed/1 skipped、33接口/内部schema/七域目录与DDL；前端contract/lint/typecheck/33项单元组件/build/20项Playwright。
- 全新Docker空库/权限/重复迁移/TLS/可靠事件及全部T2/T3/T4脚本通过；最终镜像重建后25个长期进程healthy。验收环境已停止，保留命名卷，不影响原有服务。
- 253项本地文档链接、git diff --check与auth.txt/依赖/构建产物忽略检查通过；代码已推送dev/main，GitHub CI由推送触发。
- 真实SIGKILL、实际Redis/MySQL/RabbitMQ中断、重复签名消息、多Scheduler/Worker、取消/切换/迟到提交、三次重试、固定分页均通过。
- 空余额缓存保持、同步修订/重复/空响应、完成逻辑槽重扫补充验证通过；真实只读分类记录passed，无认证材料/学校IDs/金额输出、无真实截图/trace。

## 2026-10-01 · T4 持久采集引擎

### 已完成

- 查询小步263e736已提交推送origin/dev。
- P5b持久调度/运行领取/45秒租约与10秒续租、90秒预算、三次重试/恢复器、Outbox/Inbox、公开运行/取消及固定成员快照接通。
- 同账号不同房间仍按roomId匹配；切换后首次样本独立基线。采集观察以Adapter受限身份写对应房间缓存，样本与缓存保持不同职责。
- 新增monitoring_0004保存采集间隔与内部持久指标；Compose新增三个真实后台进程。

### 进行中

- F4真实总览/日期范围/图表/快照明细和F5-05立即采集/取消界面；全阶段容器与依赖故障回归。

### 阻塞与风险

- 无当前实施阻塞；尚未真实C02/采集联调，当前balance_only，不生成或发送邮件。
- Secret原子替换后旧容器仍挂载旧文件；升级后必须重建RabbitMQ/应用以加载新ACL/内部权限，已复验该流程。

### 下一步

- 完成F4/F5-05桌面与375px浏览器检查，再进行全新空库与MySQL/Redis/MQ故障回归及生产前端只读学校验证。

### 主要文件或模块

- Monitoring scheduler/execution/results/recovery/worker/job/run_api/samples与0004；Adapter/Room观察命令、长任务心跳、消息权限与Compose。
- docs/acceptance/T4采集引擎验收记录.md与受影响的契约、数据库、部署和开发说明。

### 验证

- 后端ruff、107 passed/1 skipped；schema/protocol导出和实际七域在线迁移通过。
- 实际MySQL/Redis+合成学校：多副本/重复受理、唯一样本、退避耗尽、取消/切换/旧epoch、缓存目标与固定快照通过。
- 真实SIGKILL领取进程（人为推进数据库租约到期以缩短测试）、RabbitMQ重复消息只一条样本/Inbox通过。
- 新生产后端镜像成功，三个新增长期进程与相关API健康；全部合成监控已关闭后才启动真实进程。

## 2026-10-01 · T4 查询与持久采集启动

### 已完成

- 核对总/前后端计划、学校 C02 与现有控制栅栏；开始时 dev 与 origin/dev 同步，工作区干净。
- P4-01..04与总览后端完成，记录T4决策与查询增量验收。用户强调同账号不同房间不得混用余额，已落实roomId精确匹配及目标缺席拒绝。

### 进行中

- P4 余额受理/刷新、C02 持久窗口与聚合、总览；随后接通 P5b 和 F4/F5-05。
- 新查询职责拆成独立模块，既有修改限于路由、权限、Worker 编排和必要文档同步，避免把学校访问放入数据库事务。

### 阻塞与风险

- 无当前实施阻塞。C02 边界与稳定来源 ID 未确认，成功响应不证明全日完整，缺失数据保留 unknown。

### 下一步

- 实现余额刷新幂等合并/冷却、C02 窗口恢复/内容快照修订，并验证跨周/月、同日多条、空响应与学校失败保留缓存。

### 主要文件或模块

- Room、School Adapter、Gateway、Monitoring、frontend/features/history、deploy 与 T4 决策/验收。

### 验证

- 后端105 passed/1 skipped及ruff通过；独立Docker空库与全部T2/T3脚本通过。T4查询脚本实际MySQL/Redis/合成学校通过逐房间余额、合并请求、目标缺席、租约/窗口接管、重复/修订/空响应、范围和权限。
- 无真实C02或采集验收；总阶段T4保持进行中。

# 项目进度

日期按 `Asia/Shanghai` 记录；完成、验证、阻塞与下一步随任务更新。

## 2026-10-01 · T3 与 M1 完成交付

### 已完成

- 0.7.0 完成 T3-01..05、P3b/F3、F5 控制范围：持久绑定/默认/删除、凭据与许可、三级筛选/列表内搜索、确认/unknown/刷新恢复、独立查看与监控草稿/冲突/独立关闭。
- 按用户指定，枫苑5号-402 先真实新增（1→2）再真实删除（2→1）；生产前端与正式后端/B02/台账均通过，原默认保留、各上游一次 dispatch。删除缺席观察使用正常时间，间隔30秒。
- 更新33个公开接口/内部命令与权限、room_0004/school_0005、B05–B08学校协议、总/前后端/部署/根规范与验收；普通写开关已恢复 false，实际采集/SMTP/支付未开放。
- 功能提交073582e已推送origin/dev并快进合并推送origin/main，工作区回到dev；所有本轮独立验收项目已down并保留命名卷，不改动其他服务。

### 进行中

- 本阶段无未完成实现任务；接下来按 T4 推进真实查询与持久采集。

### 阻塞与风险

- 无T3/M1实现阻塞。真实默认删除/竞态使用合成学校和MySQL验证，真实学校新增/删除仅覆盖指定账号与目标；其他权限/限额/错误码仍不扩大解释。

### 下一步

- 按 T4-01/P4-01/05 实现本人余额/总览缓存读取接口和 F4 页面，再接入 C02 的7天持久历史窗口与覆盖度；随后 P5b 接通 Scheduler/Worker/租约/采集样本，F5-05 不提前勾选。

### 主要文件或模块

- Room/Adapter/Gateway/Monitoring/common、两域迁移/Secret权限、前端rooms/monitoring、33个契约、T3删除决策与验收、两份真实记录。

### 验证

- 完整容器 ruff/93 passed、1个需显式临时root入口跳过、全部契约/七域head与DDL；前端31项单元/组件、14项Playwright桌面/375px回归通过。
- 全新Docker空库/权限/重复迁移/TLS/可靠事件、T2及全部T3控制/凭据/默认/新增/删除故障脚本通过，22个长期服务healthy。
- 真实新增/删除记录passed：一次dispatch、B02确认/两次缺席、原默认/监控一致、删除档案和缓存保留、刷新/404/手机/退出/存储检查；无认证材料/学校IDs输出、无真实截图/trace。
- 新增基线0035cce的GitHub CI已success；删除交付073582e的[GitHub CI](https://github.com/ChaceQC/elect/actions/runs/36852315195)已启动，记录时in_progress，本地完整检查已通过。
- 204项本地文档链接、git diff --check、auth.txt/Secret/依赖/构建产物忽略检查通过。

## 2026-10-01 · T3 删除绑定验证进行中

### 已完成

- 新增基线 0035cce 已提交推送；真实枫苑5号-402 仍保持绑定，用户已明确授权同一目标删除。
- 删除 API/持久撤除槽、学校方法覆盖单次写入、两次30秒缺席观察、默认 retarget-to-null/补偿、迟到租约证明、inactive 历史保留与前端确认/恢复已实现。
- Schema/契约扩展至 33 个方法/路径、room_0004/school_0005；B08 学校协议、内部命令与权限升级同步。

### 进行中

- 版本 0.7.0，完成全部回归/容器/迁移与确认界面，然后对枫苑5号-402 做生产前端真实删除及台账证明。
- 三份真实验收脚本共用 schoolLogin/readApp，避免复制认证处理和独立 Node DNS 读取；无 trace/真实截图。

### 阻塞与风险

- 无实现阻塞。真实删除尚未执行；普通写开关关闭，采集/SMTP/付款保持未开放。

### 下一步

- 完整容器检查和临时升级后执行指定目标删除，确认 B02 缺席与列表/404/默认保持，恢复写开关，再同步完成状态、提交推送与主分支交付。

### 主要文件或模块

- Room removal、Adapter removal、Monitoring nullable retarget/证明 API、两域迁移/权限、前端删除确认/操作恢复和真实验收脚本。

### 验证

- 实际 MySQL 与合成学校通过：同键/换键/归属、一次POST方法覆盖、响应丢失/30秒缺席、短暂空列表/重现、unknown、关闭/清默认、明确拒绝补偿、迟到租约、偏好提交后确认丢失、Outbox 回滚；未调用真实学校删除。
- 后端现有93项通过，前端31项单元/组件与14项Playwright通过；33个契约和新迁移继续核对。

## 2026-10-01 · T3 新增绑定基线完成，删除增量接续

### 已完成

- 0.6.0 的绑定台账、默认子操作、三级筛选/列表内搜索、F3 异步恢复/独立查看和 F5 草稿/冲突/关闭已完成验证。
- 全新 Docker 空库与全部基础/控制/凭据/默认/绑定故障脚本通过，22 个长期服务 healthy。
- 生产前端实际新增枫苑5号-402 成功，B02/台账 confirmed、一次 dispatch，绑定数 1 → 2、原默认保留；桌面刷新/独立查看与手机监控只读、退出/存储检查通过。临时写开关已恢复 false。
- 同步 32 个公开接口/内部协议、两域迁移、学校 B05–B07、阶段/升级/前后端说明，保存不含认证材料的真实记录与六张合成截图。

### 进行中

- 用户追加删除绑定，并明确使用枫苑5号-402 进行真实删除验收。核对学校页面 roomUserremove 为 POST /base/roomUser/{bruId} + X-HTTP-Method-Override: DELETE；不使用其他写接口作为自动兜底。
- 删除增量先占本人 Room 撤除槽；默认目标先建立 Monitoring retarget-to-null 屏障，学校连续两次成功缺席（间隔至少 30 秒）后才标 inactive/清空默认，保留历史与关闭意图。unknown 不自动重发。
- 为复用凭据/学校账号锁和发送前检查，将 SchoolSessions 单次绑定扩为共同 write_once 入口；台账按 bind/unbind 类型复用基本事务，删除单独实现缺席观察与租约证明，避免复制敏感认证处理。

### 阻塞与风险

- 无实现阻塞。删除尚未执行；真实采集/SMTP/支付仍未开放。其他学校限制仍保持未确认，不将单目标成功推广为全部写入验收。

### 下一步

- 增加解绑持久受理/一次 dispatch/连续 B02 缺席确认、默认清空与监控屏障、前端确认/刷新恢复；通过合成竞态与容器后对同一目标执行真实删除，再恢复开关并提交推送。

### 主要文件或模块

- Room/Adapter/Gateway/common、两域迁移、控制 Worker、前端 rooms/monitoring、学校与公开/内部契约、T3 决策和验收。

### 验证

- 完整容器检查：后端初轮 90 项；末次缓存质量与证明脚本重建后 93 passed/1 skipped，ruff/全部契约/七域离线 DDL；前端 28 项、Playwright 12 项通过。
- 实际 MySQL/合成学校的一次写入、unknown/缓存丢失/强杀/默认失败分态/Outbox 回滚通过；真实新增的分类记录与台账证明 passed，未输出真实密码、Cookie/token 或学校 IDs。
- 一次宿主机截图补采初始化 monitor 超时，针对失败页面复验通过；初次真实脚本 Node DNS 读取失败未发绑定，改为浏览器同源读取后通过。
- git diff --check、本地 187 项文档链接和 Secret/构建忽略检查通过；无 AGENT.md。

## 2026-10-01 · T3 绑定与异步界面验收进行中

### 已完成

- 默认 Saga 小步 3544b38 已提交并推送 origin/dev。
- 实现 Adapter prepared/dispatched 加密台账、唯一未解决目标、B02 回查/unknown；Room 幂等受理、确认与 Outbox、默认子操作及分态恢复。
- 新增三级筛选与本人绑定读取四个 API，公开契约增至 32；前端使用筛选配合当前列表内搜索、冻结目标/操作恢复、独立查看与监控草稿/冲突/独立关闭。
- 按学校 B05/B06/B07 实测唯一定位枫苑5号-402；用户已明确授权该目标真实新增。学校 API、契约、表目录与升级文档已同步。

### 进行中

- 用户追加删除绑定能力，并指定删除验收同样使用枫苑5号-402；在新增验收小步提交后接入学校页面 roomUserremove（POST + X-HTTP-Method-Override: DELETE），验证默认/监控屏障、一次发送与连续 B02 缺席确认。
- 版本同步 0.6.0，执行完整容器规则/浏览器/空库恢复回归，随后执行指定目标的生产前端真实绑定验收。
- 真实验收共享 auth/OCR 读取抽为 live-school-helpers，避免两个显式脚本复制敏感材料处理；T2 脚本改用新的筛选只读入口，T3 脚本要求显式目标且不截图/trace。

### 阻塞与风险

- 无实现阻塞。真实 batchAdd 尚未执行；普通部署绑定/邮件/支付开关保持 false。采集与 SMTP 属于 T4/T5，页面明确说明未运行。

### 下一步

- 完成全新 Docker/MySQL/Redis/MQ 和生产镜像回归，再对枫苑5号-402 执行一次真实新增、B02 确认和前端刷新/手机只读验收；恢复写开关后更新阶段状态、提交推送。

### 主要文件或模块

- backend/services/{room,school_adapter,gateway,common,deployment}、两域迁移、scripts/t3_binding*、deploy/test-stack.sh。
- frontend/features/{rooms,monitoring}、组件/浏览器/显式真实脚本，公开/内部契约、学校 API 与 T3 决策/验收。

### 验证

- 后端 ruff、90 passed/1 skipped、OpenAPI/内部协议/七域目录检查通过；新增两域在线迁移通过。
- 实际 MySQL/合成学校绑定/故障脚本通过：响应丢失/缓存丢失只一次 POST、10分钟 unknown/空列表/换键屏障、已绑定零 POST、dispatch后HTTP前崩溃、明确拒绝、默认失败分态和 Outbox 回滚恢复。
- 前端 contract/lint/typecheck、28 项单元/组件和 12 项 Playwright 通过；1440/375px 的筛选/搜索、刷新、独立查看、默认终态、无效草稿关闭/冲突/路由保留均覆盖，无横向溢出。合成截图已检查。

## 2026-10-01 · T3 默认与绑定继续实施

### 已完成

- 接通 Room 默认公开 API、后台控制租约/恢复、首次成功同步稳定默认、偏好提交证明与明确补偿；版本同步为 0.5.0。
- RoomRepository 镜像职责拆分，统一 preference → operation → sync_state/绑定锁顺序，保留 sync_tick。
- 用户指定真实新增寝室枫苑5号-402；检查学校已发布筛选页面，三级列表只读实测唯一定位、B03 roomId 返回精确匹配，当前账号尚未绑定。

### 进行中

- 接通默认受理/恢复/补偿、成功同步后的稳定默认初始化，再实现绑定一次 dispatch 台账和 F3/F5 控制界面。
- 将 RoomRepository 中 B02 镜像写入抽到既有 mirror 草稿，统一写入锁顺序为 preference → operation → sync_state/绑定；恢复 Worker 的领取只锁操作，短事务释放后才推进 Saga。

### 阻塞与风险

- 无实现阻塞。用户已授权枫苑5号-402 的真实新增；实现与合成验证完成后对该目标验收，普通部署的绑定写开关继续默认关闭。

### 下一步

- 实现 Adapter 加密候选/一次 dispatch/B02 回查台账、Room 同键与目标屏障和默认子操作；前端改为楼栋/楼层/房间筛选，搜索只过滤当前列表，接通绑定/默认恢复及监控设置。

### 主要文件或模块

- backend/services/room、gateway、common/business_worker，默认 Saga 合成集成脚本与阶段文档。

### 验证

- 后端 ruff、90 passed/1 skipped、OpenAPI/内部协议/七域目录检查通过。全新隔离 Docker/MySQL/Redis/MQ 环境的基础、T2、T3 控制和凭据检查通过。
- 实际 MySQL 默认脚本通过：prepare/commit 响应丢失、偏好提交后恢复、迟到租约拒绝、失效目标补偿、版本/归属/并发请求、切换中关闭后仍 disabled。初次发现 Gateway 占位路由遮挡默认入口，已修复并复验。
- 新增目标三级筛选的真实只读检查成功，未执行 batchAdd、邮件或付款。

## 2026-10-01 · T3 默认切换与绑定流程暂停交接

### 已完成

- 凭据协调/撤回、发送许可和 F2-06 已验证，提交 dfff247 并推送 origin/dev。
- 核对 P3b、默认切换 Saga、B04 一次 dispatch/B02 回查与 F3 异步界面的契约和现有表结构。

### 进行中

- 用户明确要求暂停并换对话接续；此后不继续实现或执行业务验证。
- 已在工作区新增 Room 的 preference_store.py、mirror.py、defaults.py、control_jobs.py、default_saga.py 草稿：偏好锁、B02 镜像抽取、默认受理/提交、控制任务租约与恢复/补偿编排。尚未接入现有 repository/worker/API，未格式化、未测试、未提交，不应作为已交付功能使用。
- 学校绑定候选校验、Adapter 一次 dispatch/unknown 回查、绑定操作受理和前端 F3/F5 尚未实现。本轮用户明确要求默认切换和绑定流程也必须完成，新对话须保留这个完整范围。

### 阻塞与风险

- 无实现阻塞；当前为用户主动暂停。真实 batchAdd 未指定新增目标，不执行真实绑定写入；用合成学校和实际 MySQL 验证后保持真实写开关关闭。

### 下一步

- 先复查/格式化上述五份默认草稿，将镜像和偏好锁接入 RoomRepository，增加 Room 默认 API、首次成功同步后的稳定默认初始化与后台控制任务入口；注意统一 preference → operation → sync_state/绑定的锁顺序，并保留只读 sync_tick 供 T2 夹具使用。
- 随后实现绑定：Room 保存 candidate_id/目标/凭据版本/上游操作 ID 和默认子操作，Adapter 保存 prepared/dispatched 台账、加密候选及脱敏 B02 结果；同用户/目标未解决操作阻断换键，POST 后只回查，不因重启或空列表再次 dispatch。
- 接通 F3 绑定/默认/独立查看与刷新恢复、F5 配置草稿/冲突/独立关闭；完成真实 MySQL 竞态、合成学校一次 POST/unknown/各阶段故障及前后端容器验收后，再同步契约/文档、提交推送。不能仅交付凭据一批就结束默认/绑定范围。

### 主要文件或模块

- backend/services/room、school_adapter、gateway、common，Room/Adapter 迁移、部署权限、前端 rooms/monitoring 和合成验收脚本。

### 验证

- 前一批 90 项后端、23 项前端、8 项浏览器及实际 MySQL/Redis 故障与权限检查通过，提交 dfff247 已推送 origin/dev；本批五份草稿未验证。
- 最近验收环境是 `/tmp/elect-t3-credentials-proof/stack.env`、Compose 项目 `elect-test-t3-credentials-proof`；暂停时停止该独立测试项目并保留命名卷。未改动其他服务或真实学校绑定。

## 2026-10-01 · T3 凭据协调与发送许可完成

### 已完成

- 第一批控制基础已提交并推送 origin/dev：5411fb4；本轮独立测试容器已停止并保留命名卷。
- P5a-04：完成 Identity 每用户凭据操作槽、三域登录激活屏障、撤回持久受理/查询/恢复；Adapter 自行读取屏障后激活/撤销，未确认不签发会话或报告撤回成功。
- 撤回保留应用会话、删除密码/DEK/学校身份和全部历史密码暂存，清理旧版本/暂存 token；人工认证前观察版本/撤销时间，token 写入前后复核持久授权，旧登录/旧撤回与迟到认证不能恢复授权。
- P5a-05：完成 job/epoch 唯一持久发送许可、30 秒到期、当前代次/邮箱/序号/最后新鲜低余额样本/冷却检查，与关闭按同一 monitor 锁串行；在途事实保留，尚未运行 SMTP。
- F2-06：账户撤回确认、去重、202 进度、刷新/响应丢失恢复、终态刷新 me/monitor；同账户刷新保留弹窗且丢弃较早的并发响应。
- 新增 identity_0003/school_0003/monitoring_0003，更新 Secret/服务/MQ 升级、内部协议与表目录；项目/契约/前后端和锁文件统一为 0.4.0。同步 README/AGENTS、子目录说明、计划、架构、部署、决策和验收；无 AGENT.md。

### 进行中

- T3 整体继续进行；T3-01/P5a/F2 已完成，Room 默认/绑定 Saga 和 F3/F5 控制界面尚未交付，M1 保持未完成。

### 阻塞与风险

- 本批无实现阻塞。未使用 auth.txt，学校上游为合成夹具，不能将本批描述为新的真实学校联调。
- 真实 batchAdd 尚无指定目标寝室，绑定写开关继续关闭；真实采集、SMTP/投递恢复和支付依赖 T4/T5/T6。

### 下一步

- 按 P3b-04 实现 Room 持久默认切换 Saga 与首次同步默认初始化，补齐 prepare/偏好提交/monitor commit 的崩溃恢复、补偿和切换中关闭竞态；随后推进 P3b-01..03 的绑定一次 dispatch 台账与 F3/F5 界面。

### 主要文件或模块

- backend/services/identity/{application/credential_activation,revocation,sessions,recovery}、school_adapter/{credential_control,application/token_cache,infrastructure/credentials}、monitoring/{credentials,credential_api,permits,permit_api}、Gateway/common 与三域迁移。
- scripts/t3_credential_smoke、t3_credential_faults、t3_permit_smoke，T2/T3 合成公共夹具，deploy/test-stack.sh、provision/upgrade_controls。
- frontend/features/auth 的账户撤回与 SessionProvider、三项组件/两项浏览器检查；docs/decisions/T3凭据协调与发送许可.md、acceptance/T3凭据与许可验收记录.md 和受影响契约/计划/说明。

### 验证

- 将 CredentialActivation 从 LoginSaga 拆出，避免登录文件混合三域控制；新增 token_cache 统一两条认证路径的迟到缓存复核。普通源码均低于 400 行；凭据仓储 338 行、单一仓储职责，保持本批范围。
- `sh deploy/check.sh` 容器检查通过：后端 90 passed / 1 skipped、ruff、OpenAPI/内部协议/七域 head 与离线 DDL；前端 contract/lint/typecheck、23 项单元/组件、build，Playwright 8 项（含 1440/375px 撤回/刷新/会话保留）。
- 末轮增加人工认证观察值后，重新构建后端检查镜像，90 passed / 1 skipped、ruff/契约/DDL 全部通过；前端源码未继续修改。
- 全新 `/tmp/elect-t3-credentials-proof` Docker/MySQL/Redis/MQ 空库、权限、重复/并发迁移、可靠事件、T2 合成隔离/恢复、九组控制基础及凭据/许可故障检查通过；22 个长期服务 healthy，migrate/tls-check 退出 0。
- 实际数据库验证屏障/激活/确认响应丢失恢复、暂存过期补偿、旧执行拒绝、当前及历史密码暂存清除、迟到 Redis token 与迟到人工认证拒绝、旧登录/旧撤回重放、发送许可幂等/过期/取消并发及输入检查。
- 最新脚本在上述容器只读挂载复验：撤回缺版本 428、错误 CSRF 403、旧版本 409、匿名操作查询 401、跨用户操作查询 404；凭据槽与可访问学校的合成同步任务均终结后才恢复真实 Worker。
- 两端版本/锁文件仅同步项目版本；真实凭据、依赖和构建产物忽略/未跟踪检查、219 项本地文档链接、shell 语法与 git diff --check 通过。独立测试项目最终用 down 停止并保留命名卷，不更改其他服务。

## 2026-10-01 · T3 第一批监控控制基础

### 已完成

- P5a-01/02/03：持久 disabled monitor、GET/PATCH、参数与版本校验、generation/epoch、统一提交栅栏、prepare/commit/compensate-retarget；默认提交回查 Room 操作与实际偏好，不接受自报成功。
- 单次取消及凭据更新/撤回的本域原语；关闭、配置/凭据改代阻断旧样本，切换中关闭意图被保留；待认证可保存参数但不会恢复执行。
- 配置/取消/提醒失效/审计 Outbox 同事务；已授权在途提醒保留且摘要显示 sending，间隔变更保留事件已发送计数。
- 独立邮箱 AES-GCM 密钥、owner/email_version 绑定、T2 → T3 Secret/权限保留升级及 monitoring_0002；生成内部协议/数据目录并同步根规范、开发/部署/阶段/验收文档。
- 隔离容器与实际 MySQL 控制检查接入 deploy/test-stack.sh；未使用 auth.txt 或执行真实学校、邮件、支付写入。

### 进行中

- T3-01 整体仍在进行；P5a-04 的 Identity/Adapter 协调和 P5a-05 尚未完成。本批不提前勾选 T3、P5a 整体或 M1。

### 阻塞与风险

- 无控制基础实现阻塞。真实 batchAdd 尚无指定新增寝室，绑定写开关继续关闭。
- 原语验证不等于端到端撤回/默认切换已完成；当前公开默认/绑定/撤回入口和监控页面继续关闭，Scheduler/采集/租约恢复属于 T4。

### 下一步

- 按 P5a-04 将 Identity 凭据更新/撤回接入 Monitoring 屏障和 Adapter 版本确认/密文-token 撤销，补齐持久阶段、崩溃恢复和并发登录/撤回测试；随后接入发送许可、Room 默认 Saga 与绑定台账。

### 主要文件或模块

- backend/services/monitoring/{configuration,repository,queries,fences,runs,barriers,credentials,email_crypto,api} 及 0002 迁移。
- Gateway monitor_api、Room control_api、common 内部 DTO/版本错误、deployment/upgrade_controls、scripts/t3_control_*、后端单元测试与 deploy/Compose。
- docs/decisions/T3监控控制基础.md、acceptance/T3控制基础验收记录.md、契约/表目录、总/后端计划及根/子目录说明。无 AGENT.md；前端源码/依赖无变更。

### 验证

- 后端 ruff、89 passed / 1 skipped（显式临时 root 测试默认跳过）、OpenAPI/内部 DTO/七域 head 与离线 DDL 检查通过；实际数据库由容器独立验证。
- 容器前端 contract/lint/typecheck、20 项单元/组件、build 和 6 项 Playwright 回归通过。
- 全新 `/tmp/elect-t3-controls-final` Docker 空库初始化、七域权限、TLS/JWT/Redis ACL、Outbox/Inbox/Audit 与 T2 合成隔离/恢复回归通过；新 Monitoring/Room 镜像已构建。
- 最新 API/恢复进程重建后 22 个长期服务全部 healthy，migrate/tls-check 均退出 0。
- 最新 T3 镜像的真实 MySQL 验证九组通过：失效样本拒绝、并发 prepare/配置、关闭意图、实际 Room 偏好证明/对象归属、结果与关闭串行、凭据原语、补偿终态、Outbox 回滚、未授权/在途提醒边界。
- 初次新增 Room 偏好证明夹具遗漏 rooms 必填楼栋/门牌，已修正并复验通过；未将失败运行记录为成功。核对后补充实际偏好一致性和在途发送优先显示。
- 182 项本地文档链接、git diff --check 与真实凭据/依赖/构建产物忽略检查通过。

## 2026-10-01 · T3 开始实施

### 已完成

- 核对总计划、P5a/P3b、F2/F3/F5 和监控/绑定架构；dev 与 origin/dev 同步，工作区无既有改动。
- 确认先实现 MySQL 控制屏障，再接入默认切换、凭据协调与绑定写台账；真实采集引擎仍属于 T4。

### 进行中

- T3-01：disabled monitor、版本检查、generation/epoch、取消和持久 retarget 屏障。

### 阻塞与风险

- 无控制屏障实现阻塞。真实 batchAdd 验收尚无指定新增寝室，保持学校绑定写开关关闭；合成学校验证不能替代真实写入验收。

### 下一步

- 完成监控控制事务与真实 MySQL 竞态验证，再接入 Room 默认切换 Saga 和 Identity 凭据撤回。

### 主要文件或模块

- backend/services/monitoring、common、gateway，监控迁移及定向集成检查。

### 验证

- 已检查 Git 状态、阶段依赖和现有迁移/路由；本批代码尚未验收。

## 2026-10-01 · T2 交付与验收完成

### 已完成

- T2-01..04、P2-01..06、P3a-01..04 完成；F2 登录/协议/会话/账户/学校重认证、F3 本人列表与候选只读范围完成，版本统一为 0.3.0。
- 生产前端验证码、协议阅读/版本重置、独立授权、重复提交保护与密码清理；手机/桌面账户、退出失败处理、学校修复；列表 empty/failed/stale/loading 和候选防抖/限频/乱序/过期处理。
- 补齐登录/验证码全链路预算、人工保留资源、安全 GET 两次上限、持续学校失效状态与广播；生产镜像只保留服务/必要迁移，合成与烟测脚本使用独立 test 镜像。
- 全新 Docker 22 长期服务/两项一次性作业与实际 MySQL/Redis 隔离/故障验证完成；合成校务验收期间暂停真实 Worker，完成后恢复健康，不让 CI 合成任务访问学校。
- 正式后端、生产前端浏览器和本人授权密文后台恢复均完成真实学校复验：1 条本人绑定、候选第一页 10 条、刷新/手机账户/退出正常，浏览器存储未保存认证材料。
- 同步计划完成范围、README/AGENTS、版本/契约/锁文件、部署与升级说明；保存 T2 验收、三份真实分类记录与四张合成界面截图。

### 进行中

- 暂无本阶段实现任务进行中；T2 本地/真实学校/云端容器验证和主分支交付均完成。

### 阻塞与风险

- 无 T2 实施阻塞。B03 筛选精度、学校真实 TTL/完整错误码未确认，保持 unverified/应用 TTL；仅一个真实账号，双用户故障验证采用合成学校与真实基础服务。
- F2-06 撤回、默认初始化/绑定写依赖 T3；监控/历史/提醒/支付仍未开放，四项真实副作用开关 false。

### 下一步

- 按 T3-01/P5a-01 建立每用户 disabled monitor、配置版本/generation/execution_epoch、取消与 prepare/commit-retarget 屏障，再实现凭据撤回协调和绑定台账。

### 主要文件或模块

- frontend/src/features/{auth,rooms}、hooks/useNow、lib/abortableDelay、组件/浏览器测试与 scripts/t2-live-browser.mjs。
- backend/services/school_adapter、三域服务/迁移、common 认证/工作设施、scripts/t2_*、两端镜像/依赖锁与 deploy/Compose。
- docs/acceptance/T2验收记录.md、school/2026-10-01-T2-*.json、frontend/t2、T2 决策与总/前后端计划、根/子目录文档。

### 验证

- 容器后端 ruff、82 passed / 1 skipped、三类契约/当前 head 检查及七域离线 DDL 通过。
- 容器前端 contract/lint/typecheck、20 passed、build 通过；容器 Playwright 6 passed，1440/375px 截图已查看，无横向溢出。
- 全新 `/tmp/elect-t2-release-proof` 仅 Docker 构建/初始化与内部 TLS/JWT/域权限、Outbox/Inbox/Audit、共享限流/Redis 失败、登录恢复/同步租约等检查全部通过；22 长期 healthy，migrate/tls-check 退出 0。
- 最新生产前端真实浏览器与后台恢复记录均 passed，不存原始页面/trace 或输出真实认证材料；源码/文档的本地凭据扫描通过。
- 三批实现 50bc0ec、bcd7f16、713a000 已推送 origin/dev；已快进合并并推送 origin/main。工作区回到 dev；本轮测试容器停止，保留命名卷，不影响原有服务。
- [GitHub CI](https://github.com/ChaceQC/elect/actions/runs/36805828351) 对交付代码 713a000 实际 success，离线/浏览器与全新隔离容器检查均通过。

## 2026-10-01 · T2 后端真实学校闭环

### 已完成

- 正式学校 Adapter、Redis 原子验证码/单飞/共享限流、AES-GCM 暂存/激活、持久登录恢复、应用会话/CSRF/退出与本人寝室读取接口。
- Room 持久同步/租约接管、失败 stale/空列表复核、本人操作权限、候选分页与脱敏加密缓存；不提前初始化默认或开放学校写入。
- 内部认证 TLS、独立认证 Secret、三个恢复/同步进程与 T1 → T2 保留既有凭据的离线升级入口。
- 使用 auth.txt 完成正式 Gateway 到学校的真实登录、密文激活、应用恢复、1 条本人绑定、10 条候选第一页和退出；清除 token 后，已授权密文后台恢复与本人读取也通过。
- 修复真实联调发现的压缩内容二次解压、CAS text/plain JSON、透明代理 DNS 解析；修复并发首次登录 gap lock 冲突，运行事务使用 READ COMMITTED。

### 进行中

- 前端登录/协议/授权、账户修复、本人列表/候选页面已接入，组件检查通过，正在完成浏览器与完整容器验收。

### 阻塞与风险

- 无实施阻塞。B03 筛选精度、学校真实 TTL/完整错误码仍未确认，返回 unverified 并采用应用 TTL。
- 本次只有一个真实指定账号；双账号/故障竞态使用合成学校与真实 MySQL/Redis 验证，未将其描述为两真实账号联调。

### 下一步

- 完成桌面/375px 浏览器登录、协议阅读、刷新恢复、学校认证修复与退出失败验证，再通过生产前端进行真实学校登录/本人读取。
- 随后执行全新 Docker 验收与安全/故障检查，形成 T2 验收记录并核对任务完成范围。

### 主要文件或模块

- backend/services/{gateway,identity,school_adapter,room,common,deployment}，三域 0002 迁移、锁文件与 scripts/t2_*。
- deploy/Compose/Secret；docs/decisions/T2认证与读取.md、契约、数据结构及两份真实分类记录。

### 验证

- 后端 ruff、75 passed / 1 skipped，OpenAPI/内部协议/当前七域迁移 head 目录检查通过。
- 全新实际 MySQL/Redis、内部 TLS/JWT/领域 ACL、T1 Outbox/Inbox/Audit 基础通过；T2 合成学校实际数据库烟测六组隔离/恢复/幂等/权限/空/stale/租约检查通过。
- 正式链路真实学校与后台恢复记录均 passed，不包含原始账号、密码、token 或寝室标识。
- 前端 lint/typecheck/build 与 18 项单元/组件测试通过；完整阶段容器/浏览器检查尚在进行。

## 2026-10-01 · T2 开始实施

### 已完成

- 阅读总实施计划、P2/P3a、F2/F3、学校 A01–A04/B01–B03 与现有 T1 运行基础；确认 dev 工作区干净。
- 确认本阶段只开放认证与本人读取，默认初始化、绑定写入及撤回屏障继续由 T3 交付。

### 进行中

- T2-01 第一批协议/加密模块已实现：A01–A04/B01，学校兼容 RSA、逐跳白名单/公网 DNS 校验、响应上限、分阶段超时与总预算。
- Redis 原子 challenge/共享账号锁/全局 5 并发与 AES-GCM 信封已建立，实际 Redis 竞态与 API 接入在下一批验证；尚未开放登录。
- 为避免寝室仓储混合查询组装与同步事务，将读取/DTO 组装与任务领取/镜像提交拆到独立模块；影响仅为新增 T2 模块职责，不改变公开契约。

### 阻塞与风险

- 无实施阻塞；学校真实 TTL、完整错误码和 B03 搜索精度仍未确认，按应用上限和 unverified 处理。
- 现有 Redis ACL 需补充原子脚本权限；认证服务需独立 Secret 与内部 TLS，不能用 T1 骨架的关闭接口代替验收。

### 下一步

- 接入受限 Secret、内部 TLS 与正式验证码 API，在实际 Redis 验证刷新/单次消费/浏览器归属；随后实现加密暂存/激活与持久登录 Saga。

### 主要文件或模块

- backend/services/school_adapter、identity、room、gateway；frontend/src/features/auth、rooms；deploy 与相关契约/验收文档。

### 验证

- 新增 13 项协议/密码/图片/信封定向测试通过，覆盖独立 CAS/SDGL Cookie、回调参数、多块与 Latin-1、跨用户/版本 AAD、旧密钥读取和恶意跳转拒绝。
- 新模块 ruff check/format 通过；以上为离线合成验证，尚未进行正式 Adapter 学校联调。

## 2026-10-01 · T1/M0 完成

### 已完成

- T1-01..04、P1-01..08、F1-01..06 交付与验证完成；版本统一为 0.2.0，28 个公开 API 结构保持契约，学校业务仍明确关闭。
- 前端四页路由/AppShell、初始化/认证守卫、同源客户端、Query/会话隔离、幂等恢复、202/unknown 轮询与草稿冲突保护；公共 Modal/状态/Toast/金额/上海日期工具与显式开发 MSW。
- Docker 规则/契约/构建/Playwright 入口与 GitHub Actions；测试可挂载 docs/合成夹具，生产构建只使用各自源码/锁文件，排除递归 Python 缓存。
- 新的独立项目仅用 Docker 构建两端、生成 Secret、自签证书、启动 19 个长期服务和两项一次性作业，实际空库/事件/权限检查通过。
- 实际 MQ 中断/恢复、数据库拒绝 ready、三种基础服务重建后保留审计/Inbox、新证书预检/替换和错误 SAN 拒绝通过。
- 同步根/子目录 README、AGENTS、总/前后端计划、架构/部署/开发/运行文档；保存 T1 验收与生产关闭状态的桌面/手机截图。
- 四批实现提交 9d07793、405b7a0、4eaad25、743a98e 均已推送 origin/dev；实现已从 dev 快进合并并推送 origin/main。

### 进行中

- 暂无本阶段实现任务进行中；T1 本地与 GitHub CI 已通过，实现已快进合并到 main，T2 待执行。

### 阻塞与风险

- 无 T1 实现阻塞。测试仅使用 elect.test.local 自签证书，公网域名、受信任证书及完整运维演练留待 T7/T8。
- T2 学校会话/登录、T3–T6 绑定/监控/邮件/支付及业务 Worker 未实现；四种副作用开关仍默认关闭。

### 下一步

- 按 T2-01/P2-01 抽取学校 RSA/CAS/SDGL 到正式 httpx Adapter，落实验证码会话隔离、重定向白名单、分阶段超时/总 deadline、每账号单飞和全局限流。
- 随后推进 P2-02 验证码代理与 P2-03 加密凭据暂存/激活，不提前开放学校写入或邮件。

### 主要文件或模块

- frontend/src/app、api、features/auth、hooks、lib、components、mocks/browser 与 unit/component/e2e 测试。
- deploy/check.sh、test-stack.sh、compose*.yaml；.github/workflows/check.yaml；两端 Dockerfile/锁文件与版本。
- docs/acceptance/T1验收记录.md、frontend/T1公共层验收.md、t1 截图及根/子目录说明/计划。

### 验证

- `sh deploy/check.sh` 在容器实际通过：后端 ruff/60 passed/1 skipped、三类契约目录检查、七域离线 DDL；前端 contract/lint/typecheck/15 passed/build，Playwright 3 passed。
- `sh deploy/test-stack.sh /tmp/elect-t1-docker-proof elect-test-proof` 全新空卷/Secret 实际通过；19 长期 healthy，migrate/tls-check 退出 0。
- 实际 HTTPS 生产前端/Nginx/Gateway：直达/刷新、持久 FEATURE_DISABLED、跨站 ORIGIN_REJECTED、无注册 MSW；两种宽度截图已检查。
- MQ 停止期间持久事件未标 published，恢复后自动投递且审计一条；MySQL 停止时 ready 503；重建 MySQL/Redis/MQ 后唯一审计与 Inbox 保留。
- 新证书经 tls-check/nginx -t 后重建入口，实际 DER 与新证书一致；错误 SAN 在无网络一次性容器退出 1。
- 最终 v0.2.0 两端镜像实际构建/启动通过，后端 UID/GID 10001，前端无 node_modules/worker 资源；迁移重复与审计持久状态保持。
- [GitHub 容器 CI](https://github.com/ChaceQC/elect/actions/runs/36790577543) 实际 success（代码 743a98e），离线/浏览器和全新空库集成两步均通过。
- 140 个文档本地链接、shell 语法、Git/镜像忽略与 git diff --check 通过；测试容器已停止，保留命名卷，不影响已有无关服务。
- 修复并复验浏览器发现的弹窗反向 Tab 焦点循环；修复 Docker 检查缺失前端合成夹具只读挂载后完整通过。

## 2026-10-01 · T1 容器与可靠事件基础

### 已完成

- deploy/compose.yaml：MySQL 8.4.8、Redis 7.4.7、RabbitMQ 4.1.4、八个 API、六域 Relay、Audit Worker、migrate 与 tls-check；基础镜像固定摘要，只有 Nginx 发布正式 80/443。
- 无网络 Secret 生成器、空卷 probe/七域 app/ddl provisioning、本库 GET_LOCK 同连接迁移、UTC 和最小账号；文件 0400/目录 0700，已有 Secret 拒绝覆盖。
- 本域事务 Outbox、30 秒发布租约/到期接管、确认后标记、退避；签名持久消息、事务 Inbox 与提交后 ACK，Audit 只保存脱敏登记字段。
- 域名渲染、只读 TLS、Nginx 静态缓存/SPA 回退、HTTPS 跳转、健康依赖与资源上限；API 缓存/队列降级、数据库/迁移失效拒绝 ready。
- 同步运行决策、Secret 清单、事件 actor 字段/签名协议与架构/部署文档。P1-01..05/07/08 基础范围已完成，P1-06 CI 待下一批。

### 进行中

- 前端 F1 公共数据层、路由/初始化守卫和容器 CI；T1 尚未整体完成。

### 阻塞与风险

- 无实现阻塞。验收使用 elect.test.local 两天自签证书和本机 18080/18443；未配置正式公网域名/证书，不声称公网或学校业务验收。
- 监控、支付、邮件业务 Worker 及业务恢复器未实现，未用空循环冒充健康。

### 下一步

- 实现前端 API 客户端、Query/会话隔离、四页路由、202 操作恢复与版本冲突草稿保护，然后加入 Docker CI 和浏览器验收。

### 主要文件或模块

- deploy/compose*.yaml、nginx、mysql、redis、公开配置；backend/services/common、audit/receiver、deployment/provision、migrate_all_mysql、scripts/deployment_smoke.py。
- backend/tests、docs/contracts/internal/schemas.json、events/registry.yaml、运行/部署/架构说明及各 README。

### 验证

- 全量后端 ruff、内部协议生成校验和 pytest：60 passed / 1 skipped。
- 独立 Compose 首次空库实际启动，migrate/tls-check 均退出 0，所有 API/Relay/Audit 与基础服务 healthy。
- 容器 smoke：七域空业务、UTC、跨库/DDL 拒绝；每库两次并发持锁迁移；并发领取/租约接管/迟到写回拒绝/退避、Inbox 事务回滚与并发去重；实际 JWT 用户上下文、Redis 前缀 ACL 均通过。
- 同一合成签名事件两次直接发布并由真实 Relay 再发布：Audit 和 Inbox 各一条，Outbox 已确认发布；无外部副作用。
- nginx -t、/details 直达 200/no-cache、HTTP 308 固定配置域名和 query 保留均通过；初始 Nginx tmpfs 权限缺少 CHOWN 已修复并重启验证。

## 2026-10-01 · T1 服务认证

### 已完成

- 每服务独立 Ed25519/EdDSA 短期 JWT，校验签名、算法、key_id、iss/sub/aud/iat/exp/jti、命令权限与用户会话版本；启动检查签名公私钥一致。
- 内部诊断只返回验证后的上下文；任意 X-User-Id 不参与身份，对象归属不符返回 404。
- HTTPS Origin/会话 CSRF 公共校验与内部身份拒绝信封；新增 PyJWT 锁定依赖及运行决策文档。

### 进行中

- Outbox/Inbox、Audit 消费者、正式 Secret/provisioning 与 Compose。

### 阻塞与风险

- 无阻塞；应用会话 introspection 和真实业务 CSRF 接入留待 T2，当前业务关闭。

### 下一步

- 实现本域事务 Outbox、发布租约/退避、RabbitMQ confirm/手动 ACK 与签名事件，并在空库 Compose 验证重复事件只落一条审计。

### 主要文件或模块

- backend/services/common/security.py、browser_security.py、app.py、http.py、pyproject.toml/uv.lock、tests/unit。
- docs/decisions/T1运行基础.md。

### 验证

- ruff 通过；服务身份/应用基础定向测试 15 passed，覆盖伪造头、错误算法、过期、错误 audience/issuer/scope、超长 TTL、非法 jti/用户版本与 Origin/CSRF。
- 上一批完整 pytest 实际为 46 passed / 1 skipped；提交 9d07793 已推送 origin/dev。

## 2026-10-01 · T1 第一批：镜像与服务入口

### 已完成

- 两端独立多阶段 Dockerfile；Node 22.23.2 编译后仅输出 Nginx 静态站点，Python 3.12.10/uv 锁定安装后以 UID/GID 10001 运行。
- 八个 FastAPI 骨架、运行 Secret 的身份/领域连接校验、上限连接池与 UTC 会话、请求 UUID、白名单 JSON 日志和脱敏错误；公开业务暂返回 FEATURE_DISABLED。
- 无网络 TLS 预检入口，检查域名、整条链有效期、SAN（含单层通配符）与公私钥匹配。
- 为当前开发环境补齐 Docker Compose 2.39.4 与 uv 0.8.22；正式交付仍仅需 Docker Engine/Compose。

### 进行中

- T1-02/04：正式 provisioning、持锁迁移、Compose、服务认证、Outbox/Inbox/审计和前端路由/数据层。

### 阻塞与风险

- 无实现阻塞。宿主机 80 端口已有无关服务，验收使用独立项目与临时端口，不停止现有服务。
- 尚未进行 Compose 空库启动与真实域名证书验收，不将独立构建视为 M0 已完成；学校业务仍未开放。

### 下一步

- 创建 Ed25519 短期 JWT 与可信用户上下文、租约 Outbox/事务 Inbox 和 Audit 幂等消费者，然后以 Compose 验证重复事件与 MQ 故障恢复。

### 主要文件或模块

- backend/Dockerfile、services/common、services/deployment/check_tls.py、各域 app/__main__、tests/unit；frontend/Dockerfile。
- 根与子工程 README、AGENTS、docs/开发说明.md。

### 验证

- 两端 `docker build` 实际成功；后端 ruff 通过，新增 TLS/运行入口测试 8 passed。
- 新增应用入口测试前的全量 pytest 为 43 passed / 1 skipped；完整 Compose 验收留待下一批。

## 2026-10-01 · T0 完成

### 已完成

- T0-01..04、后端 P0-01..05、前端 F0-01..05 的交付与验证完成，计划清单已勾选；项目/契约版本为 0.1.0。
- 独立 Python/uv 与 React/Vite/npm 工程；正式源码/构建不引用 example，两端锁文件和镜像忽略规则已提交基线。
- 冻结 28 个公开 API、后端 DTO、前端 generated.d.ts；补齐 preference_version、credential_version、run.version、待完成摘要、邮件状态、未解决订单和快照失效。
- 定义内部命令、9 类事件及 8 类状态模型；版本、幂等、未知状态和恢复入口具有可执行校验。
- 建立七域独立 Alembic 初始链与 47 张领域/事件表（另有各库 alembic_version），增加调度锚点、运行版本、持久历史窗口/Saga/支付步骤/快照成员；实际 MySQL 验证通过。
- 固化数据库 app/ddl 账号、Secret/服务身份、域名/证书、四类外部副作用开关、邮箱和支付保护政策与学校待确认门禁。
- 交付 10 个 MSW 合成场景、三种宽度共 27 张参考截图、组件/字段/按钮/API 追踪与真实验收模板。
- 用户提供的 auth.txt 已加入 Git/镜像忽略且未跟踪，开发规范/说明已同步；实际只读 A01–A04/B01/B02 通过，返回 1 条本人绑定，记录不含真实凭据/token/寝室标识。

### 进行中

- 暂无业务实现任务进行中；T0 验收已完成，正式业务留待 T1–T6。

### 阻塞与风险

- T0 无阻塞。宿主机 Docker Engine 可用但 Compose 插件尚缺，T1 部署验收前需准备。
- 真实绑定写入、支付金额/状态/到账、SMTP 与学校限频仍未验收；能力开关默认关闭，不将参考烟测或模拟测试描述为正式业务完成。

### 下一步

- 按 T1-01 创建 frontend/Dockerfile、backend/Dockerfile 和 API/后台进程/预检入口。
- 随后按 T1-02 创建 deploy/compose.yaml、probe/provision、持锁 migrate、tls-check 及基础服务健康依赖；完成 M0 后再进入 T2 正式认证闭环。

### 主要文件或模块

- backend/services/* 的 DTO、状态与 migrations；backend/scripts、tests、pyproject.toml/uv.lock。
- frontend/src/api/generated.d.ts、src/mocks、tests/unit、scripts，以及 docs/acceptance/frontend/reference。
- docs/contracts、database、decisions、T0需求追踪表、acceptance/T0验收记录与学校记录；deploy/.env.example、secrets.example.yaml。
- 根/子工程 README、AGENTS、PROJECT_PROGRESS 和受影响计划/架构/部署/学校文档。

### 验证

- Python 3.12.10、固定 Node 22.23.2/npm 10.9.8；uv sync --locked、领域包加载及前端独立构建通过。
- backend：ruff 与 OpenAPI/内部协议/表目录一致性检查通过，pytest 38 passed / 1 skipped（临时库项默认跳过）。
- 显式临时 MySQL 8.4.8 集成检查 1 passed：七域升级各两次、业务表空、无跨库 FK、app 无 DDL/跨库权限；非法间隔、重复计划/样本、未知订单换键重复建单被数据库拒绝。
- frontend：contract:check、lint、typecheck、3 项 Vitest/MSW 分支检查、build 全部通过；生产入口无 mock 导入。
- Playwright/Chromium 对 example 实际交互，27 张参考截图已保存并抽查；学校只读参考烟测通过且不执行外部业务写入。
- auth.txt 忽略/未跟踪检查、122 个本地文档链接、27 张截图清单、T0/P0/F0 任务范围、生产产物无场景数据与 git diff --check 均通过。

## 2026-10-01 · T0-01 独立工程

### 已完成

- 建立 Python 3.12.10/uv 后端工程和七个领域包、无业务数据库的 Gateway 及 common 包。
- 建立独立 React/Vite 前端入口，固定 Node.js 22.23.2/npm 10.9.8，定义构建、lint、类型、契约和测试脚本。
- 建立两端 `.dockerignore`，补充浏览器测试产物忽略规则，更新根说明、子工程说明与开发规范的当前阶段。

### 进行中

- T0-01 工程建立与验证完成。
- 准备 T0-02/T0-03 的 28 个公开接口、DTO、内部命令/事件与状态场景。

### 阻塞与风险

- 无 T0 实现阻塞；当前 Docker Engine 可用，但宿主机未安装 Compose 插件，T1 部署验收前需补齐。
- 业务接口、真实学校访问与后台任务尚未实现。

### 下一步

- 生成 `docs/contracts/openapi.yaml`、后端 DTO、前端 `generated.d.ts`，并验证 28 个公开接口和补充字段。

### 主要文件或模块

- `backend/pyproject.toml`、`.python-version`、`services/`、`frontend/package.json`、入口与工具配置。
- `.gitignore`、两端 `.dockerignore`、README、AGENTS 与 `docs/开发说明.md`。

### 验证

- 已检查仓库：开始时 `dev` 与 `origin/dev` 同步，工作区干净；无 `AGENT.md` 或子目录规范。
- 已在固定 Node 22.23.2/npm 10.9.8 容器生成 package-lock；`uv lock`、`uv sync --locked` 通过。
- Python 3.12.10 加载全部领域包通过，`ruff check .` 通过；前端 `lint`、`typecheck`、`build` 通过。
- 已运行 `git diff --check`，确认没有空白格式问题；依赖和构建产物均被忽略。
- 更正初次验证记录：第一次前端 `typecheck` 因缺少 jsdom 类型声明失败，初次提交前过早记录了通过；已补入 `@types/jsdom` 并重新运行 `lint/typecheck/build`，三项实际通过。
- T0-01 基线提交 `bd8d7fb` 已推送 `origin/dev`；类型依赖修正在独立提交中记录。
- 用户新增根目录 `auth.txt` 作为可持续使用的本地真实测试凭据；已同步 Git/镜像忽略规则和开发规范，正文不进入日志、文档或夹具。

## 2026-10-01

### 已完成

- 初始化本地 Git 仓库，补充正式前后端空目录的 `.gitkeep` 占位文件。
- 建立 `AGENTS.md`，保留指定的位图生成工具与模型，补充版本、分支、提交推送、进度维护、代码规模、重构与文档同步规范。
- 建立根目录 `README.md` 和 `PROJECT_PROGRESS.md`，同步项目文档入口及当前实施阶段。
- 补充 `.gitignore` 的上传与备份规则，保留配置模板和依赖锁文件。
- 已确认 GitHub CLI 登录账号为 `ChaceQC`，具备仓库管理权限。
- 按用户本次明确要求创建 GitHub 公开仓库 [ChaceQC/elect](https://github.com/ChaceQC/elect)，本仓库提交署名使用该账号的 GitHub 隐私邮箱。
- 配置 `origin`，切换至日常开发分支 `dev`。
- 文档链接、规范字段、文件格式及忽略规则检查通过。
- 创建中文初始提交 `deb9353`（`chore: 初始化项目仓库并补充开发管理规范`），并推送至 GitHub 的 `dev` 与 `main`。
- 设置 GitHub 默认主分支为 `main`，本地 `dev` 与 `main` 分别跟踪 `origin/dev` 与 `origin/main`。

### 进行中

- 暂无业务开发任务进行中；本次规范补充与仓库初始化已完成。

### 阻塞与风险

- 当前无已确认阻塞；正式应用、契约与部署工程尚未实现，不能按已交付业务功能验收。

### 下一步

- 按 T0-01，先建立 `backend/pyproject.toml`、`backend/.python-version`、`backend/uv.lock` 和后端 `services/` 包骨架，锁定 Python 3.12.10 并验证工程可加载。
- 随后建立 `frontend/package.json`、`frontend/package-lock.json`、`frontend/index.html` 与 `frontend/src/main.jsx`，验证独立工程可构建。

### 主要文件或模块

- `AGENTS.md`、`README.md`、`PROJECT_PROGRESS.md`、`.gitignore`。
- `docs/README.md`、`docs/总实施计划.md` 的仓库文档入口。
- `backend/.gitkeep`、`frontend/.gitkeep`。
- 初始化纳入版本管理的 `docs/` 设计文档与 `example/` 界面参考（含 `example/package-lock.json`）。

### 验证

- 已检查 `git status --short --branch`，确认此前尚无提交与远程。
- 已运行 `gh auth status` 和 GitHub 用户查询，确认账号与访问能力。
- 已检查 `AGENTS.md`、`.gitignore`、现有项目文档与参考说明，确认当前实现阶段。
- 已检查 16 项忽略规则和 12 项保留规则，确认环境文件、私钥、依赖、构建产物、上传与备份排除，配置模板、迁移 SQL 与锁文件可提交。
- 已检查 22 个本地文档链接、要求的规范与进度字段、末尾换行和尾随空白，检查通过。
- 已查询 GitHub 仓库，确认 `ChaceQC/elect` 为公开仓库，当前账号具有管理权限。
- 提交前已运行 `git status --short --branch`、`git diff --cached --check` 和暂存差异统计，确认本次初始化文件范围且无格式问题。
- 已查询 GitHub 仓库，确认公开可见性和默认分支 `main`；`git ls-remote` 确认初始提交 `deb9353` 在远程 `dev` 与 `main` 一致。
- 初始推送后已检查 `git status --short --branch`、`git branch -vv` 与 `git diff --check`，确认工作区干净、分支跟踪正确。
