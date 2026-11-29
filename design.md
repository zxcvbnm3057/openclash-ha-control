# OpenClash HA Control
## 项目设计与实施规范

**项目名称：** OpenClash HA Control  
**目标平台：** Home Assistant OS + ImmortalWrt 24.10  
**代理内核：** Mihomo  
**文档版本：** v1.1（实现前核验版，2026-11-29）  
**项目类型：** Home Assistant 自定义控制面板及路由器端管理服务

路由器交付增加 Architecture=all 的 `luci-app-openclash-ha-bridge` IPK，可在 iStore 手动安装；包含 LuCI 状态、监听设置、公钥配对和 Bridge 服务控制。安装不修改 OpenClash 运行意图，迁移保留私有配置。官方 iStore 上架不在本轮范围，详情见 docs/IPK.md。

2026-11-29 后续认证决策：仅支持 none 与 jwt。none 允许无认证查询和控制；旧固定凭据配置迁移为 none 并移除凭据，现有 JWT 保留。HA 自定义集成生成 RSA 签名密钥并显示公钥，路由器手动配置公钥，使用 RS256 短期 JWT，无认证回退。用户明确选择 HTTP 传输；JWT 不加密。REST YAML 包仅适用于 none。具体配对见 docs/JWT.md。同方向进行中的启停请求复用操作 ID，反方向冲突返回 409；HA 显示后端 starting/stopping 状态。

## 实现前结论

架构方向可行，但尚未完成目标设备联调，不能把设计中的示例响应视为已验证接口。2026-11-29 已核对 Clash Controller 源码、OpenClash v0.47.156 源码及 Mihomo 当前上游路由实现；第 14 节记录证据、边界及开工门槛。

已确认的用户选择：

- HA Core 为 2026.11.3；Clash Controller 尚未安装，计划安装当时的最新稳定版，安装后记录实际版本。
- OpenClash 开关采用 LuCI 启用/禁用语义，持久保存，路由器重启后保留用户选择。
- 首版仅对 `Selector` 提供手动切换；自动策略组仅展示和逐节点测速。
- 本轮交付为可信性评估和设计修订，不编写实现代码。

版本待核实：先前提供 `v0.47.156`，后补充 `v1.277.1`。前者与 OpenClash 官方标签一致，后者未找到对应 Mihomo 官方 release，不能据此推定内核版本或来源。实施时分别记录插件版本及鉴权后的 Mihomo `GET /version` 原始响应，禁止静默替换为猜测版本。

---

# 1. 项目目标

开发一套面向 Home Assistant 的 OpenClash 管理方案，实现对 ImmortalWrt 路由器中 OpenClash 的集中控制和状态监控。

项目由三个部分组成：

1. Home Assistant 现成集成：负责 Mihomo 节点管理、策略模式切换和节点测速。
2. ImmortalWrt Bridge：负责 OpenClash 服务启停、订阅套餐用量采集和状态查询。
3. Home Assistant 自定义 Lovelace 卡片：提供紧凑型交互界面。

## 1.1 功能需求

| 模块     | 功能                        | 优先级 |
| -------- | --------------------------- | ------ |
| 节点控制 | 显示当前连接节点            | P0     |
| 节点控制 | 展开节点详情                | P0     |
| 节点控制 | 自动测速                    | P0     |
| 节点控制 | 显示节点延迟                | P0     |
| 节点控制 | 选择节点并切换              | P0     |
| 模式控制 | Rule / Global / Direct 切换 | P0     |
| 服务控制 | OpenClash 状态查询          | P0     |
| 服务控制 | OpenClash 启动 / 停止       | P0     |
| 服务监控 | 连接状态时序图              | P1     |
| 套餐监控 | 已用、总量、剩余流量        | P0     |
| 套餐监控 | 剩余比例                    | P0     |
| 套餐监控 | 到期时间                    | P1     |
| 自动化   | 20%、10% 流量预警           | P1     |
| 自动化   | 套餐到期预警                | P1     |
| 系统     | 多订阅支持                  | P1     |
| 系统     | 安装和升级脚本              | P1     |

---

# 2. 系统架构

## 2.1 整体架构

```text
+------------------------------------------------------+
|                  Home Assistant OS                   |
|                                                      |
|  +-------------------+   +-------------------------+ |
|  | Clash Controller  |   | Custom Lovelace Cards   | |
|  |                   |   |                         | |
|  | - Node Selector   |   | - Proxy Node Card       | |
|  | - Mode Selector   |   | - OpenClash Control     | |
|  | - Delay Testing   |   | - Status Timeline       | |
|  +---------+---------+   +------------+------------+ |
|            |                          |              |
|            | HA 后端调用 Mihomo       | HA 服务/实体 |
|            |                          |              |
|  +---------+--------------------------+------------+ |
|  |              HA Sensors / Entities              | |
|  |                                                  | |
|  | - OpenClash Status                               | |
|  | - Quota Sensors                                  | |
|  | - Connection History                             | |
|  | - Quota Automations                              | |
|  +--------------------------+-----------------------+ |
+-----------------------------|------------------------+
                              |
                       LAN HTTP（HA 后端访问）
                              |
+-----------------------------|------------------------+
|                  ImmortalWrt 24.10                   |
|                                                      |
|  +----------------------+                            |
|  | OpenClash HA Bridge  |                            |
|  |                      |                            |
|  | - Service Control    |                            |
|  | - Status Query       |                            |
|  | - Subscription Info  |                            |
|  | - HTTP API           |                            |
|  +----------+-----------+                            |
|             |                                        |
|  +----------+-----------+    +---------------------+ |
|  | OpenClash             |    | Mihomo              | |
|  |                       |    |                     | |
|  | - Config Management   |    | - Proxy Groups      | |
|  | - Subscription Info   |    | - Proxy Selection   | |
|  | - Service Management |    | - Delay Testing     | |
|  +-----------------------+    +---------------------+ |
+------------------------------------------------------+
```

## 2.2 组件职责

### Home Assistant

负责：

- Lovelace 仪表盘。
- 节点和策略模式管理。
- 运行状态展示。
- 流量统计展示。
- 历史记录。
- 自动化通知。

### Clash Controller

采用现成集成：

https://github.com/myhades/ha-clash-controller

负责：

- Mihomo API 连接。
- 节点和策略组查询。
- 节点选择。
- 模式切换。
- 延迟测试。

具体服务名称、实体结构和版本兼容性以安装版本的实际代码为准。

核验快照：上游提交 `3b89bd3f1dfc674f1e68a887aa09fdc2c2444062` 的 manifest 版本为 `0.3.1`，依赖 `clash-controller-api==0.1.3`；该快照 README 要求 HA Core >= 2026.10.0。用户的 HA Core 2026.11.3 满足此版本下限，但仍须验证实际安装版本的服务响应及停机恢复行为。

### 浏览器与 HA 后端的调用边界

- 两张卡片只通过 HA 的实体和鉴权 WebSocket 服务调用访问数据与执行操作。
- 浏览器不直接请求路由器 Bridge 或 Mihomo，不持有 Bridge Token、Mihomo Secret 或订阅 URL，避免 HTTPS 仪表盘的混合内容、跨域和远程访问问题。
- 节点和模式切换使用 `select.select_option`；组详情使用 `clash_controller.api_call_service`，测速使用 `clash_controller.get_latency_service` 并请求服务响应。
- Bridge 查询由 HA `rest` 执行；控制由 `rest_command` 加 HA script 执行，script 检查 HTTP 状态和操作结果并刷新实体。仅有 REST Sensor 不能完成启停交互。
- 不假定实体 ID 固定。卡片配置显式指定组 select、模式 select、Clash Controller device_id、Bridge 实体及控制脚本。

### ImmortalWrt Bridge

自行开发的轻量级服务。

负责：

- OpenClash 服务启停。
- OpenClash 状态检测。
- 读取 OpenClash 订阅流量信息。
- 提供统一 HTTP API。
- API 身份认证。

不负责节点切换、模式切换和节点测速。

---

# 3. Home Assistant 前端设计

前端由两个独立的自定义 Lovelace 卡片组成。

## 3.1 Proxy Node Card

### 默认状态

默认只展示当前选择的节点。

```text
+------------------------------------------+
|                                          |
|  [网络图标]  代理节点                    |
|                                          |
|              香港节点 03                 |
|              当前选择                    |
|                                          |
|                                  [ v ]   |
|                                          |
+------------------------------------------+
```

### 展开状态

点击卡片后展开 Details。

```text
+------------------------------------------+
|  代理节点                        [ ^ ]   |
|                                          |
|  当前节点                                |
|  香港节点 03                             |
|                                          |
+------------------------------------------+
|                                          |
|  选择代理节点                [重新测速]  |
|                                          |
| 节点名称                     延迟  |
| ---------------------------------- |
| 香港节点 01                  42 ms |
| 香港节点 02                  55 ms |
| 香港节点 03                  61 ms |
| 日本节点 01                  86 ms |
| 日本节点 02                  92 ms |
| 新加坡节点 01               185 ms |
| 美国节点 01                 测速中 |
|                                    |
+------------------------------------------+
```

以上节点名称和延迟仅为界面示例。

### 交互逻辑

1. 默认显示当前策略组当前选择的成员；成员可能仍是另一个策略组，不能直接宣称是最终出口节点。
2. 点击卡片展开 Details。
3. 展开时获取当前策略组的全部节点。
4. 展开时对成员逐个执行延迟测试，默认最多 4 个并发，同一张卡片不重复发起未完成批次，自动触发间隔至少 60 秒。
5. 每个节点显示独立测速状态。
6. 测速完成后显示延迟。
7. 仅 Selector 允许点击成员切换；其他组显示只读提示。
8. 切换成功后刷新当前节点信息。
9. 测速失败的节点显示 `Timeout` 或 `Unavailable`。
10. 支持手动重新测速。
11. 收起卡片时保留当前节点名称。

### 节点排序

默认排序：

1. 当前使用节点。
2. 延迟从低到高。
3. 无法测速节点放在最后。

排序不能改变 Mihomo 策略组中的实际配置顺序，只影响前端展示。

### 自动测速

首版调用单节点延迟测试接口，通过 HA 服务转发：

```http
GET /proxies/{encodedNodeName}/delay?url={encodedTestUrl}&timeout=5000
```

具体请求参数按目标 Mihomo 版本确认。

对于普通 Selector 策略组，逐个测试其成员节点。

对于 URLTest、Fallback、LoadBalance 等自动策略组，读取当前成员并执行独立测试，只展示当前选择，不提供固定节点操作。上游 `/group/{groupName}/delay` 对实现 SelectAble 的非 Selector 组可能先清除固定选择，因此不用于卡片的自动测速。

逐节点调用 `clash_controller.get_latency_service` 时传 `device_id`、`node`、`url` 和 `timeout`，不同时传 `group`。核验快照返回 `{"latency": {"节点名称": 42}}`；整组调用的返回值则为排序后的元组列表，二者不能混用。前端分别记录 pending/success/timeout/error 和测量时间，不把 0、缺失字段或异常转换成有效延迟。

名称作为路径参数时进行完整 URL 编码。收起或切换策略组后，旧批次结果不得覆盖新组；收起不代表服务端请求一定已取消。嵌套组的测速表示该组当时选用路径的测试结果，不声称覆盖其所有叶子节点。

### 节点切换

调用：

```http
PUT /proxies/{groupName}
Content-Type: application/json
```

请求体：

```json
{
  "name": "香港节点 03"
}
```

切换完成后重新获取策略组状态。

以上为后端接口说明，卡片通过组 select 实体执行操作。上游 select 实现在请求成功后会乐观更新实体，因此卡片还需读取实际组状态确认；超时或不一致显示明确错误，不显示成功。模式切换采用相同的回读原则。

### 多策略组处理

默认控制一个用户指定的主策略组。

后续支持：

- 手动指定代理组。
- 根据策略组名称自动识别。
- 在多个代理组之间切换。

不默认假定所有配置都使用 `🚀 节点选择` 作为策略组名称。

---

## 3.2 OpenClash Control Card

### 默认状态

```text
+------------------------------------------+
|                                          |
|  [电源图标] OpenClash                    |
|                                          |
|  运行中                                  |
|  内核运行 · API 可访问                   |
|                                          |
|                                  [ v ]   |
|                                          |
+------------------------------------------+
```

默认显示：

- OpenClash 服务状态。
- Mihomo API 是否可访问。
- 当前活动连接数量（如已配置相应实体），不据此判定代理健康。

### 展开状态

```text
+------------------------------------------+
|  OpenClash                       [ ^ ]   |
|                                          |
|  服务运行状态                            |
|                                          |
|  1 |                                     |
|    |  ───────────────────────────────    |
|    |                                     |
|  0 +----------------------------------   |
|      10:00  10:05  10:10  10:15          |
|                                          |
+------------------------------------------+
|                                          |
|  当前状态                                |
|                                          |
|  OpenClash            运行中             |
|  Mihomo API           可访问             |
|  活动连接             12                 |
|                                          |
|  服务控制                                |
|                                          |
|  [ 关闭 OpenClash ]                      |
|                                          |
+------------------------------------------+
```

### 状态定义

需要分别监控：

| 状态              | 含义                     |
| ----------------- | ------------------------ |
| OpenClash Running | OpenClash 服务正在运行   |
| Mihomo Available  | Mihomo REST API 可以访问 |
| Active Connections | Mihomo 当前活动连接数量，可能包含直连 |

不能将 OpenClash 进程运行等同于代理连接正常。

无活动连接可能只是空闲；有活动连接也不能证明当前代理节点可达。首版不展示未经探测的“代理连接正常”。若后续增加连通性探测，必须定义测试目标、实际经过的代理路径、预期状态码和采样时间；节点延迟成功只代表该次测试路径成功。

### 状态时序图

采用 Home Assistant History / Recorder 数据。二元状态不直接使用数值传感器的长期 Statistics；若后续需要运行时长比例，另行定义统计实体。

记录状态变化：

```text
1 = OpenClash Running
0 = OpenClash Stopped
```

REST 查询默认每 15 秒轮询，控制操作后主动刷新；外部状态变化在下次成功轮询后可见，不承诺即时推送。

Bridge 无法访问、鉴权失败或状态采集失败时实体为 unavailable/unknown，历史图显示缺口，不能记录为 0。Recorder 必须包含这些实体；默认显示最近 24 小时，更长历史受 Recorder 保留期约束。

时序图默认显示最近 24 小时，并支持查看更长时间范围。

### 服务启停

通过 ImmortalWrt Bridge 调用：

```http
POST /api/start
POST /api/stop
```

操作流程：

1. 用户点击启动或关闭。
2. 前端显示执行中状态。
3. Bridge 校验写权限并提交持久启用状态，建立带 ID 的后台操作，立即返回 202。
4. 独立 worker 执行 OpenClash 服务命令并有界轮询实际运行状态。
5. HA script 轮询操作结果；完成后主动刷新状态实体。
6. 前端根据已确认结果显示成功或错误；客户端超时不代表后台操作已取消。

关闭 OpenClash 时不额外关闭其他路由服务，但 OpenClash 自身的停止流程可能恢复防火墙/DNS 并重启 dnsmasq，这是其原生行为。

---

# 4. 代理模式控制

代理模式使用独立的 HA 控制组件。

```text
+------------------------------------------+
|  代理模式                                |
|                                          |
|  [ Rule ]    [ Global ]    [ Direct ]    |
|                                          |
+------------------------------------------+
```

对应 Mihomo API：

```http
GET /configs
PATCH /configs
```

模式：

- Rule
- Global
- Direct

以上为界面标签；API 值及 select 选项取实际 `/configs` 和实体返回，不能假定使用首字母大写。

切换后从 Mihomo API 读取实际模式，更新前端状态。

---

# 5. ImmortalWrt Bridge 设计

## 5.1 基本信息

运行环境：

- ImmortalWrt 24.10。
- OpenClash。
- Mihomo。
- BusyBox。
- uhttpd。
- procd。

建议采用独立目录：

```text
/usr/lib/openclash-ha-bridge/
    bridge.sh
    quota.lua
    config.sh
    worker.sh
    cgi-bin/
        api

/etc/openclash-ha-bridge/
    config

/etc/init.d/
    openclash-ha-bridge
```

Bridge 不修改 OpenClash 原始代码。

## 5.2 HTTP API

默认监听：

```text
<路由器 LAN 地址>:8088
```

仅允许局域网访问；认证模式为 none 或 jwt。

使用 procd 管理独立 uhttpd 实例，不修改 LuCI 的默认实例。默认绑定配置中的 LAN 地址；如需绑定通配地址，必须同时配置并验证 IPv4/IPv6 防火墙访问限制，不能将 `0.0.0.0` 等同于“仅局域网”。可按 HA 来源地址进一步限制访问。

CGI 实体路径为 `/cgi-bin/api`，以 PATH_INFO 分发；上文和下表 `/api/...` 是逻辑路径。例如默认实际 URL 为 `http://<LAN地址>:8088/cgi-bin/api/api/status`。无额外路由映射时不得假定 uhttpd 原生识别 `/api/status`；安装验证和 HA 配置必须使用相同路径。

### API 列表

| Method | Endpoint         | 功能             |
| ------ | ---------------- | ---------------- |
| GET    | `/api/health`    | 服务健康检查     |
| GET    | `/api/status`    | OpenClash 状态   |
| POST   | `/api/start`     | 启动 OpenClash   |
| POST   | `/api/stop`      | 停止 OpenClash   |
| GET    | `/api/quota`     | 获取套餐信息     |
| GET    | `/api/quota/all` | 获取全部订阅信息 |
| POST   | `/api/quota/refresh` | 提交后台套餐刷新 |
| GET    | `/api/operations/{id}` | 查询后台操作结果 |

none 模式所有端点均无需认证，包括查询和控制。jwt 模式所有端点包括 health 都要求有效 RS256 JWT；read scope 仅能查询，control scope 可查询并提交控制/刷新。返回 JSON，错误统一为 `{"error":{"code":"...","message":"..."}}`，不得包含 Secret、订阅地址或原始命令输出。明确返回 400/401/403/404/405/409/500/503；不允许 HTTP 200 包装失败。下列 HTTP 示例使用 none 模式；jwt 模式须增加短期 JWT Authorization 头。

控制与刷新采用后台作业，HTTP 不等待完整启停或网络抓取。提交返回 `202 {"operation_id":"...","state":"pending"}`；操作状态为 pending/running/succeeded/failed，结果包含 checked_at、错误码及可取得的实际状态。并发启停返回 409，已达目标状态可幂等返回 200。启停与套餐刷新使用各自的锁，不相互阻塞；与 LuCI 外部操作的竞争必须通过实际状态检测识别。

初始超时预算：API 普通查询 5 秒，启停 worker 180 秒，HA 等待 190 秒；每个 worker 到期产生明确失败结果。HA 超时后保留 operation_id 供再次查询，不自动重复执行控制。该预算须经目标设备实测调整。CGI 退出或 HA 请求断开不能终止已受理 worker；作业执行由 procd 管理的 worker 负责。

### 状态查询

请求：

```http
GET /api/status
```

响应：

```json
{
  "enabled": true,
  "openclash_running": true,
  "mihomo_available": true,
  "service_state": "running",
  "checked_at": 1795920000
}
```

### 启动服务

```http
POST /api/start
```

执行：

```bash
uci set openclash.config.enable='1'
uci commit openclash
/etc/init.d/openclash start
```

### 停止服务

```http
POST /api/stop
```

执行：

```bash
uci set openclash.config.enable='0'
uci commit openclash
/etc/init.d/openclash stop
```

必须对实际运行状态进行二次检查。

不能仅根据命令返回码判定服务已成功启动或停止。

上述命令只在值变化时写入 UCI，并检查每一步错误。安装时确认 OpenClash 开机启动入口已启用，否则仅设置 config.enable 不能保证重启后启动。重复 start 不隐式 restart。操作失败时保留并报告持久配置与运行状态，不静默回滚或谎报成功。

`enabled` 表示持久意图；`service_state` 为 starting/running/stopping/stopped/error/unknown，过渡状态由 Bridge 当前操作记录辅助识别。运行状态依据目标版本的 procd/ubus 实例及对应内核进程核实，不能只匹配任意名为 mihomo/clash 的进程。每次 Mihomo 探测直接读取 UCI `openclash.config.cn_port` 与 `dashboard_password`，使用回环地址执行有超时的 `/version` 鉴权请求，不保存 Secret 副本。端口须为 1–65535，Secret 允许空字符串但不能含控制字符；缺失或无效分别返回 `controller_config_missing`、`controller_config_invalid`，并区分拒绝连接、超时和认证失败。

---

# 6. 套餐流量监控

## 6.1 数据来源

以订阅服务提供的原始用量数据为准，与 OpenClash 页面在相同来源和采样时间下核对；页面通常显示经过单位转换和舍入的数值，不能作为精确字节数来源。

优先参考 OpenClash 的订阅来源发现规则，不直接调用依赖 LuCI 请求上下文的控制器函数或反向解析页面格式化结果。

官方项目：

https://github.com/vernesong/OpenClash

重点检查：

```text
luci-app-openclash/luasrc/controller/openclash.lua
```

重点研究：

```text
sub_info_get
fetch_sub_info
```

实施前需要核实目标 OpenClash 版本中的实际路由注册、函数参数、返回数据结构和认证方式。

不应直接假定 LuCI 页面中的内部 Action 是稳定的公开 API。

## 6.2 数据采集逻辑

OpenClash v0.47.156 的 `fetch_sub_info` 返回 used/total/surplus 等格式化字符串和 percent，不能满足本项目精确字节契约。因此适配器保留必要的原始请求头采集，并参考该版本的来源优先级：UCI `subscribe_info`、当前配置的 `proxy-providers`、UCI `config_subscribe`。不假定生成的运行 YAML 含有原始订阅 URL；转换后的地址也未必返回套餐头。

自动发现失败时允许在路由器私有配置中显式指定来源，不静默抓取无关 URL。YAML 必须使用真实解析器而非 grep/sed；实施时先检查设备已有依赖，再决定是否复用其解析能力。

采集流程：

1. 读取当前配置文件。
2. 读取配置文件中的订阅信息。
3. 获取订阅 URL 和必要请求头。
4. 请求订阅服务器。
5. 获取 HTTP 响应头。
6. 解析 `Subscription-Userinfo`。
7. 计算套餐使用情况。

请求保留来源需要的 User-Agent 和请求头。HEAD 不可用时允许有界 GET，限制单次超时、重试、重定向次数与响应体大小，丢弃订阅正文、不记录其内容。只解析最终成功响应的头，字段名大小写不敏感；跨主机重定向不得转发私有认证头。不要在浏览器或 API 结果中暴露来源 URL。

标准响应头示例：

```http
Subscription-Userinfo:
upload=5368709120;
download=10737418240;
total=536870912000;
expire=1798675200
```

字段：

| 字段     | 含义                    |
| -------- | ----------------------- |
| upload   | 已上传流量              |
| download | 已下载流量              |
| total    | 套餐总流量              |
| expire   | 到期时间 Unix Timestamp |

计算：

```text
used = upload + download

remaining = max(total - used, 0)  # 仅 total > 0 且字段有效时

remaining_percent = remaining / total * 100  # 其他情况为 null
```

需要处理：

- `total = 0`：无法单凭此值区分不限量与未知；默认 quota_type=unknown，只有来源明确定义时标记 unlimited，比例与剩余值均为 null。
- `expire = 0` 或缺失：默认 expire=null；不自行推断已过期或永久有效。
- 缺少响应头：数据不可用。
- 网络请求失败：保留上次有效数据并标记过期。
- HA 可为多个来源建立独立展示模型（以下派生字段不属于路由 API）：分别返回，不直接累加不同套餐。
- `used > total > 0`：保留真实 used，remaining 与 remaining_percent 截断到 0。
- 缺失、负数、非数值、重复冲突字段或超出可精确表示范围的数据：返回明确采集错误，不补成 0；部分可用字段可保留，其依赖计算项为 null。
- 订阅身份使用私有注册表生成的稳定 ID，不按列表下标、显示名或 URL Token 建立实体 ID。多个来源可能属于同一套餐，首版不自动合并。

## 6.3 数据结构

HA 选择和计算后的展示模型（非路由 API）：

```json
{
  "id": "main",
  "name": "主订阅",
  "upload": 5368709120,
  "download": 10737418240,
  "used": 16106127360,
  "total": 536870912000,
  "remaining": 520765829120,
  "remaining_percent": 97,
  "expire": 1798675200,
  "quota_type": "limited",
  "available": true,
  "stale": false,
  "last_attempt_at": 1795920000,
  "last_error": null,
  "updated_at": 1795920000
}
```

多个订阅：

```json
{
  "available": true,
  "subscriptions": [
    {
      "id": "main",
      "name": "主订阅",
      "used": 16106127360,
      "total": 536870912000,
      "remaining": 520765829120,
      "remaining_percent": 97,
      "expire": 1798675200,
      "available": true
    }
  ]
}
```

以上均为结构示例，不代表真实查询结果。

`available` 表示存在可用缓存记录；`stale` 独立表示该记录已过期或最近刷新失败。失败后保留 updated_at（最后成功时间），更新 last_attempt_at 和脱敏的 last_error。首次失败 available=false，数值为 null；不能以 API 200 或旧值仍在认定数据新鲜。每个订阅都包含这些字段；多订阅顶层 available 只表示至少一个订阅有数据，不替代逐项检查。过期默认阈值为成功后 12 小时，任一次刷新失败也立即标记 stale。

路由器仅为 OpenClash 适配器。订阅来源仅跟随当前 OpenClash UCI/YAML，保留必要抓取、解析、缓存、稳定私有 ID 与安全限制。`GET /api/quota` 和 `/api/quota/all` 均返回完整集合信封，零来源也返回 200。路由器不选择订阅，不返回 used/remaining/remaining_percent/quota_type。HA 负责选择、计算和展示：指定 ID 必须精确匹配；空 ID 仅在集合恰好一条时选择，否则用量不可用并提示选择。

## 6.4 缓存

建议：

- 默认每 6 小时更新一次。
- HA 查询接口直接读取缓存。
- 支持手动刷新。
- 网络失败时保留上次成功数据。
- 记录最后成功更新时间。
- 缓存与操作记录写入私有临时目录，采用临时文件加原子替换；读者不能看到半份 JSON。避免每次轮询写入 flash。
- 定时刷新由 worker 调度，查询接口不触发抓取。重启后无缓存时返回 unavailable 并排队刷新；OpenClash 停止时 Bridge 仍能查询和控制，订阅抓取失败按正常过期流程处理。

避免 HA 页面刷新时反复请求机场订阅服务器。

---

# 7. Home Assistant 实体设计

建议实体：

| Entity ID                                  | 类型          | 说明            |
| ------------------------------------------ | ------------- | --------------- |
| `binary_sensor.openclash_running`          | Binary Sensor | 服务运行状态    |
| `binary_sensor.mihomo_available`           | Binary Sensor | Mihomo API 可用 |
| `sensor.openclash_quota_used`              | Sensor        | 已用流量        |
| `sensor.openclash_quota_total`             | Sensor        | 总套餐流量      |
| `sensor.openclash_quota_remaining`         | Sensor        | 剩余流量        |
| `sensor.openclash_quota_remaining_percent` | Sensor        | 剩余比例        |
| `sensor.openclash_quota_expire`            | Sensor        | 到期时间        |
| `sensor.openclash_quota_updated_at`        | Sensor        | 数据更新时间    |

对于多订阅，使用独立实体或按订阅 ID 建立对应实体。

流量 Sensor 使用字节作为内部单位，前端统一转换为 GB。

首版采用静态 HA package，为明确配置的订阅创建实体；新增订阅需要增加配置，动态发现实体留作后续集成。多订阅在 P1 前也必须保持 API 数据隔离。

流量单位为 B，device_class=data_size；套餐用量可能因续费或校正下降，首版采用 measurement，不设为 total_increasing。比例单位为 %；GB 按 10^9，若按 2^30 显示则标为 GiB。到期时间和更新时间在 HA 中转换为带时区 ISO 8601 的 timestamp，不能将整数 Unix 时间直接当作 timestamp 实体状态。

实体模板不得使用 `float(0)` 把失败变成零。Bridge 失联时所有相关实体 unavailable；套餐 stale 时可保留旧值展示并标注时间，但预警必须检查 available、stale 和有效数值。增加对应缓存新鲜度实体或属性供自动化使用。

---

# 8. 套餐自动化

## 8.1 剩余 20% 通知

```yaml
automation:
  - alias: OpenClash 套餐余量低于 20%
    triggers:
      - trigger: numeric_state
        entity_id: sensor.openclash_quota_remaining_percent
        below: 20
    actions:
      - action: persistent_notification.create
        data:
          title: OpenClash 套餐预警
          message: 套餐剩余流量低于 20%
```

## 8.2 剩余 10% 通知

单独创建一个阈值为 10% 的自动化。

上面的 YAML 只演示阈值语法，不能直接作为最终交付：numeric_state 仅在跨越阈值时触发，无法独自覆盖 HA 启动时已低于阈值、数据恢复、续费和通知去重。

## 8.3 到期提醒

根据到期时间计算剩余天数。

提前 3 天发送提醒。

## 8.4 避免重复通知

每个订阅持久记录流量通知阶段及独立的到期通知标记：

```text
NORMAL
WARNING_20
WARNING_10
```

到期标记按 expire 时间独立记录 `due_3d` / `expired`；低流量与到期可以同时发生，不能共用单一互斥枚举。

只在新鲜有效数据下评估，状态更新、HA 启动及每日定时均触发检查。直接从 25% 降到 8% 只发送 10% 级别通知；首次有效数据已低于阈值也应通知一次。使用可恢复的 HA helper 保存已发送阶段，实体恢复不能重复通知；通知动作失败不得提前推进已发送阶段。

余量恢复到 >=20% 时流量阶段回到 NORMAL；从 <10% 恢复到 10%-20% 时回到 WARNING_20，不再次发送 20% 通知。expire 改变时重置到期标记；每天检查距到期 3 天内及已过期情形。`total=0`、null 或 stale 不参与流量阈值判断。实现和测试必须覆盖上述转移，不能只复制阈值示例。

---

# 9. 项目目录

建议使用 GitHub 独立仓库。

仓库名称：

```text
openclash-ha-control
```

目录：

```text
openclash-ha-control/
│
├── router/
│   ├── files/
│   │   ├── usr/
│   │   │   └── lib/
│   │   │       └── openclash-ha-bridge/
│   │   │           ├── bridge.sh
│   │   │           ├── quota.lua
│   │   │           ├── config.sh
│   │   │           ├── worker.sh
│   │   │           └── cgi-bin/
│   │   │               └── api
│   │   │
│   │   ├── etc/
│   │   │   ├── init.d/
│   │   │   │   └── openclash-ha-bridge
│   │   │   └── openclash-ha-bridge/
│   │   │       └── config
│   │
│   ├── install.sh
│   └── uninstall.sh
│
├── homeassistant/
│   ├── lovelace/
│   │   ├── proxy-node-card.js
│   │   └── openclash-control-card.js
│   │
│   ├── packages/
│   │   └── openclash.yaml
│   │
│   └── automations/
│       └── quota-alert.yaml
│
├── docs/
│   ├── DESIGN.md
│   ├── INSTALLATION.md
│   ├── CONFIGURATION.md
│   └── API.md
│
├── scripts/
│   ├── build.sh
│   └── release.sh
│
├── tests/
│   ├── test-api.sh
│   └── test-quota.lua
│
├── README.md
├── LICENSE
└── .gitignore
```

---

# 10. 安全要求

1. Bridge 仅支持 none 或 jwt；none 允许无认证控制，jwt 不回退。
2. Token 不允许硬编码到仓库。
3. HTTP API 仅允许局域网访问。
4. 不允许直接暴露到公网。
5. 订阅 URL 和认证信息不能写入日志。
6. 停止 OpenClash 需要明确的 POST 操作。
7. 查询 API 使用只读权限。
8. 服务控制 API 使用独立写权限。
9. 所有输入参数必须校验。
10. HTTP API 不允许直接执行任意 Shell 命令。

JWT 使用 read/control scope，私钥只保存在 HA，路由器仅持有公钥；HTTP 不提供传输加密，跨不受信网络需要 HTTPS 或受信隧道。独立 uhttpd 不开放配置目录、订阅文件及任意 CGI；提交接口只接受固定动作和受限 ID，不接受用户命令、文件路径或任意待抓取 URL。

推荐通过 uhttpd CGI 或等效轻量服务实现 API，不需要在路由器上运行 Docker。

---

# 11. 安装和部署

## 11.1 ImmortalWrt

安装依赖：

```bash
opkg update
opkg install lua curl ca-bundle
```

具体依赖根据最终实现选择，避免安装不必要的软件包。

安装 Bridge：

```bash
sh install.sh
```

启动：

```bash
/etc/init.d/openclash-ha-bridge enable
/etc/init.d/openclash-ha-bridge start
```

验证：

```bash
curl --fail --max-time 5 \
  "http://$BRIDGE_LAN_ADDRESS:8088/cgi-bin/api/api/health"
```

## 11.2 Home Assistant

安装 Clash Controller：

```text
https://github.com/myhades/ha-clash-controller
```

配置 Mihomo API 地址和 Secret。

部署自定义 Lovelace 卡片资源。

配置 REST Sensor。

同时配置 `rest_command`、控制与刷新脚本、密钥引用和实体可用性模板；资源文件和 package 是两项独立部署步骤。不得在 Lovelace YAML 中填写路由器密钥。

导入套餐自动化。

## 11.3 验收

必须逐项测试：

- OpenClash 启动。
- OpenClash 停止。
- OpenClash 状态同步。
- Mihomo API 访问。
- 节点列表读取。
- 节点测速。
- 节点切换。
- 模式切换。
- 套餐流量读取。
- 剩余流量计算。
- 多订阅隔离。
- 20% 和 10% 预警。
- 网络异常处理。
- 路由器重启后服务自动恢复。
- 禁用后重启仍禁用，启用后重启按配置恢复。
- OpenClash 停止时 Bridge 仍可访问，Clash Controller 在内核恢复后自动恢复实体。
- HA 远程 HTTPS 访问时两张卡片不直接发出路由器 HTTP 请求。
- 自动策略组逐节点测速前后不触发本项目的固定选择清除或手动切换。
- Bridge 失联在历史中显示缺口，空闲连接不显示代理故障。
- 套餐首次失败、过期缓存、零总量、超额、缺字段和重置均符合空值及告警契约。
- 并发控制、操作超时、CGI 客户端断开、缓存并发读取和重启后作业中断均有明确结果。
- none 可无认证查询和 POST；jwt 拒绝无效或缺失 JWT，read scope 无法执行 POST；WAN IPv4/IPv6 均不能访问 Bridge。

---

# 12. 开发顺序

## Phase 1：验证现成集成

- 安装 Clash Controller。
- 验证 Mihomo API。
- 验证节点列表。
- 验证节点切换。
- 验证节点测速。
- 验证模式切换。

交付：确认现成集成能够覆盖全部节点控制需求。

先用 HA 开发者工具验证节点服务响应、带特殊字符的组/节点名、实际模式选项和停机恢复，再写卡片。未知内核版本必须先记录 `/version` 结果；若最新稳定集成与核验快照不同，重新记录服务契约。

## Phase 2：Router Bridge

- 建立项目目录。
- 实现 HTTP API。
- 实现 OpenClash 启停。
- 实现运行状态检测。
- 实现 none/jwt 认证模式。
- 实现 procd 服务管理。

交付：可独立安装的 ImmortalWrt 服务。

## Phase 3：订阅流量读取

- 研究 OpenClash 原生订阅信息获取逻辑。
- 实现订阅信息读取。
- 解析 Subscription-Userinfo。
- 实现套餐余量计算。
- 实现多订阅管理。
- 实现缓存。

交付：完整套餐监控 API。

## Phase 4：HA 实体与控制契约

- 建立 REST 查询、实体可用性、控制脚本与后台操作轮询。
- 明确所有卡片依赖实体、设备和脚本的配置。
- 验证 History/Recorder 记录及多订阅映射。

交付：无需自定义卡片即可在 HA 开发者工具完成全部基础操作。

## Phase 5：Lovelace 卡片

- 实现 Proxy Node Card。
- 实现节点自动测速。
- 实现节点切换。
- 实现 OpenClash Control Card。
- 实现状态详情和时序图。
- 实现启停交互。

交付：完整控制界面。

## Phase 6：HA 自动化

- 建立套餐 Sensor。
- 建立运行状态 Sensor。
- 建立历史记录。
- 建立套餐预警。
- 建立到期提醒。

交付：完整 HA 自动化配置。

## Phase 7：打包

- 安装脚本。
- 升级脚本。
- 卸载脚本。
- 配置文件模板。
- API 文档。
- 部署说明。

交付：可重复安装的正式版本。

---

# 13. 项目实现约束

以下约束作为后续开发的统一标准：

1. 不重新实现 Mihomo 的节点控制 API，优先复用现成 Clash Controller，浏览器只调用 HA。
2. 不修改 OpenClash 原始源码。
3. 路由器端只增加一个独立 Bridge 服务。
4. Bridge 负责服务启停和套餐数据采集。
5. 两个 Lovelace 卡片独立开发。
6. 节点测速结果必须与节点对应，不能使用虚构或缓存错误的延迟数据。
7. OpenClash 进程状态和 Mihomo 可用状态必须分开。
8. 套餐数据不可用时显示 Unknown，不能显示为 0。
9. 多订阅必须独立管理。
10. 所有路由器端配置支持安装、升级和卸载。
11. 所有 API 操作必须支持错误返回和超时处理。
12. 不允许将密码、Token、订阅 URL 提交到 GitHub。

**最终交付目标：**

一个 GitHub 项目，包含 ImmortalWrt Bridge、两个 Lovelace 卡片、HA Sensor 和自动化配置，以及完整安装脚本。

用户只需要在 ImmortalWrt 和 Home Assistant 中完成一次配置，即可通过 HA 仪表盘完成 OpenClash 的日常管理。

---

# 14. 可信性核验与实施门槛

## 14.1 评估结论

总体为“架构可行、实现契约经本次补齐、设备兼容性待联调”。原 v1.0 不能直接作为无歧义的施工规范：浏览器调用路径、服务启停持久语义、套餐精度和新鲜度、状态健康判据、自动组测速副作用及告警状态机均存在缺口。本版修订这些问题，不代表已在 HA OS 或 ImmortalWrt 实机验收。

| 核验项 | 证据与结论 | 实施前动作 |
| --- | --- | --- |
| 现成集成覆盖节点/模式控制 | 已读 select.py、services.py、services.yaml；有 select、响应式测速及通用 API 服务 | 安装实际稳定版，记录版本和真实返回值 |
| HA 版本下限 | 核验快照 README 要求 >=2026.10.0，用户为 2026.11.3 | 下限满足，仍需执行服务调用验证 |
| OpenClash 启动 | v0.47.156 init 在 enable !=1 时退出；LuCI start/stop action 修改并提交 UCI | 使用相同持久开关意图，并二次确认状态 |
| 套餐原生接口 | v0.47.156 fetch_sub_info 返回显示单位字符串，来源发现涉及 UCI 和 YAML | 独立解析原始头，不能反向转换显示字符串 |
| 自动策略组测速 | 当前 Mihomo groups.go 中非 Selector 的 SelectAble 会 ForceSet 空值 | 使用单节点测速，目标内核仍需验证 |
| 代理健康 | 连接计数不代表代理出口可用 | 首版只展示已证实状态，不宣称端到端连通 |
| uhttpd 路由 | 本地设计尚无 CGI 映射及配置实现 | 使用明确 CGI URL，验证 Authorization 与 PATH_INFO |
| 用户内核版本 | 提供 v1.277.1；官方 release 对应查询返回 404 | 保留用户原值，读取 `/version`，确认内核来源 |

## 14.2 证据来源

以下仅用于接口和行为核验，不将外部项目源码复制进本项目：

- [Clash Controller 核验提交](https://github.com/myhades/ha-clash-controller/tree/3b89bd3f1dfc674f1e68a887aa09fdc2c2444062)：README、manifest、select.py、services.py、services.yaml。
- [OpenClash v0.47.156 控制器](https://github.com/vernesong/OpenClash/blob/v0.47.156/luci-app-openclash/luasrc/controller/openclash.lua)：fetch_sub_info、get_sub_url、sub_info_get、action_oc_action。
- [OpenClash v0.47.156 init](https://github.com/vernesong/OpenClash/blob/v0.47.156/luci-app-openclash/root/etc/init.d/openclash)：start_service、stop_service、procd 内核注册。
- [Mihomo proxies.go](https://github.com/MetaCubeX/mihomo/blob/Meta/hub/route/proxies.go) 和 [groups.go](https://github.com/MetaCubeX/mihomo/blob/Meta/hub/route/groups.go)：单节点/整组测速及选择操作。此处为可变分支证据，不等同于目标内核版本保证。
- [HA REST](https://www.home-assistant.io/integrations/rest/)、[REST Command](https://www.home-assistant.io/integrations/rest_command/)、[History](https://www.home-assistant.io/integrations/history/)：后端轮询、控制动作和 Recorder 依赖。

## 14.3 开工与验收分界

可按本版开始离线实现：Bridge CGI 分发、后台作业、原始套餐头解析、HA package、卡片 HA 调用边界。不需要先取得真实 Token 或订阅地址。

实现对应关系（源码为实际部署依据）：Bridge 使用 Lua 模块加 shell CGI 入口，私有配置为 `config.json`，HTTP 文档根为独立 `www/`；并非照搬前述建议目录中的 bridge.sh/quota.lua 文件名。procd 分别管理 HTTP、control worker、refresh worker。HA 预警直接包含在 package 中，避免另行导入重复自动化；两张卡片共用一个无外部依赖的 JS helper。安装与配置步骤见 `docs/INSTALLATION.md`、`docs/CONFIGURATION.md`。YAML 来源发现需要设备的 Ruby YAML 能力；不再提供独立的手动来源配置。首版仅绑定明确的 IPv4 LAN 地址。

在宣称目标设备可用之前必须完成：

1. 分别确认 OpenClash 插件与内核版本，记录脱敏 `/version` 响应和实际集成版本。
2. 核对设备的 Lua/JSON/YAML、curl、uhttpd、procd/ubus 能力，明确最小安装依赖；不能仅凭本地 Windows 静态检查通过就宣布可部署。
3. 获取目标组类型及嵌套结构的脱敏样本，验证 HA 节点测速响应、组与模式回读、停机后恢复。
4. 验证目标订阅来源可发现且实际返回用量头；不能用示例数据冒充套餐采集成功。
5. 完成第 11.3 节验收，特别是启停后的 DNS/网络恢复、重启持久性和异常状态。

安装与升级必须保留私有配置及 JWT 配对，并将旧固定凭据配置迁移为 none、移除废弃凭据，校验依赖与端口冲突；卸载只删除本项目的文件、服务和规则，不修改 OpenClash 配置或其持久启用状态。升级失败须给出明确错误并保留可恢复版本。上述行为在安装脚本实施时作为验收要求，而非依赖使用者手工补救。


0.2.0-10 authoritative boundary: The router is an OpenClash adapter: subscriptions come exclusively from current OpenClash UCI/YAML discovery. It retains bounded fetching, raw header parsing, stable private source IDs, caching, stale state and sanitized errors. Home Assistant owns subscription selection, quota calculations, zero/unlimited policy and display. Both `/quota` and `/quota/all` return HTTP 200 with the same full collection envelope, including an empty collection. No router subscription selection or manual subscription configuration exists. HA alone applies the formulas above. Raw expiry absence is null; raw zero is preserved. Legacy router selection/manual-source fields and cached derived fields are removed on migration.
