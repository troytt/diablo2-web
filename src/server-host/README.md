# `src/server-host` — 1.13c 内核宿主与 GS 传输边界 / 1.13c Kernel Host & GS Transport Boundary

**[简体中文](#简体中文) | [English](#english)**

---

<a id="简体中文"></a>

## 简体中文

`src/server-host` 是纯 1.13c 内核宿主与传输边界层（27 个 TypeScript 文件：顶层 9 个 + `realm/` 8 个 + `room-controls/` 10 个）。它把完全密封的确定性 1.13c 模拟内核（`src/server/**`）适配到协议中立的 `src/netproto/index.ts` 契约（`GameServerAdapter`、`LobbyProvider`、`LocalServerSessionHandle`），对所有已退役的旧服务端子路径保持零依赖。

同一份代码同时服务两种形态：

- **浏览器单机回环**：`play.html` 加载 `loopback-adapter.ts`，在页面内直接驱动内核。
- **封闭战网 GS（游戏服）**：仓库根目录的 `realm-server/` Node.js 守护进程通过 `src/server-host/index.ts` 引入本模块，在 worker 线程内运行 `D2gsKernelBridge113c`，对外提供 `/ws/game`（原生 1.13c D2GS 字节流）。部署步骤见 [§4 GS 部署 Playbook](#4-gs-部署-playbook)。

---

### 1. 文件职责

#### 1.1 顶层宿主文件

| 文件 | 职责 | 允许依赖 |
| --- | --- | --- |
| `d2gs-kernel-bridge-113c.ts` | 包裹 `src/server/` 的权威 D2GS C2S/S2C ByteStream 桥（含封闭战网空房 `#10044` 建房、内核驱动的 realm 回调、`#10003` 踢人、`#10006` 结束游戏、`#10024` 空房存活期、`0x6FC4C830` 全员存档、`S2C 0x26` 系统聊天） | 仅 `server`、`netproto`（0 旧路径） |
| `local-kernel-d2gs-adapter-113c.ts` | 基于 `D2gsKernelBridge113c` + `D2gsAdapter` 的内存内 `GameServerAdapter` | `server`、`netproto`、`./d2gs-kernel-bridge-113c.ts`（0 旧路径） |
| `realm-join-113c.ts` | 桥的 `realmHost` 模式所用的封闭战网（`bGameType = 0`）进房与生命周期规则：完整宿主回调类型、角色名校验（`0x6FC4A110`）、角色状态校验（`0x6FD0BAF0`）、进房错误码表（`0x6FD19F68`）、空房存活期规则（`#10024`） | 无 |
| `play-recorder-113c.ts` | 被动式逐帧单机会话录制器（`.d2cap` / Oracle） | `server`、`netproto` |
| `play-recording-replay-113c.ts` | 基于 `LocalKernelD2gsAdapter113c` 的确定性重放驱动 | `netproto`、`./local-kernel-d2gs-adapter-113c.ts`、`./play-recorder-113c.ts` |
| `pandemonium-world-event-113c.ts` | 从 `src/server/` 再导出可选启用的 Pandemonium 与 World Event 规则集 | `server` |
| `area-bootstrap.ts` | 精简的关卡几何 → `LocalAreaBootstrap` 桥（`drlgBundleData` 透传 + 合成房间的 preset/出生点解析；原生 DRLG/ObjGroup/Pandemonium 在 `src/server/` 内运行） | `common`、`netproto` |
| `loopback-adapter.ts` | 单机 `LocalLobbyProvider` 与会话工厂（仅 `d2kern-113c` 后端，拒绝其他后端）+ `play.html` 加载的默认钩子自动注册 | `common`、`netproto`、同级宿主文件 |
| `index.ts` | 公共 barrel：汇总宿主文件、`realm/` 领域服务、`room-controls/`，并从 `src/netproto/index.ts` 直接再导出 `.d2s` v96 编解码 | 同级宿主文件、`netproto` |

#### 1.2 `realm/` — 封闭战网纯领域服务

| 文件 | 职责 | 允许依赖 |
| --- | --- | --- |
| `realm/storage-types.ts` | 封闭战网记录类型、存储接口、注入式 `RealmClock`/`RealmRandom`/`RealmPasswordHasher` 端口、`RealmDomainError`、`%xx` 安全键编码、Unix→Windows `FILETIME` 辅助 | `netproto`、`../realm-join-113c.ts` |
| `realm/account-service.ts` | 账号注册/登录/登出/列表/搜索/封禁/解封/重置密码，登录时透明地把 PvPGN `xsha1-v1` 一次性升级为 `scrypt-v1`（`caseInsensitiveLegacy`） | 同级 `realm/*` |
| `realm/character-service.ts` | 角色增删改查、Classic→Expansion 升级（`0x20` + `jf`/`kf` 段）、`.d2s` 校验/导入/导出、维护锁、1 级 1.13c 初始 `.d2s` 构造（全部 56 种职业×模式组合） | `common`、`netproto`、`../realm-join-113c.ts`、同级 `realm/*` |
| `realm/session-service.ts` | 不透明 256-bit base64url 会话令牌、TTL/吊销、一次性 UUIDv4 进房票据 | 同级 `realm/*` |
| `realm/game-directory-service.ts` | 活动房间注册表、过滤、成员更新、密码/人数/等级差与 1.13c `0x6FD0BAF0` 模式准入检查 | `netproto`、`../realm-join-113c.ts`、同级 `realm/*` |
| `realm/ladder-service.ts` | 四模式天梯（`sc_exp`、`hc_exp`、`sc_classic`、`hc_classic`），由内核 `UpdateCharacterLadder` / `.d2s` 存档更新，按 `(level desc, exp desc, updatedAt asc, name asc)` 确定性排序 | `netproto`、`../realm-join-113c.ts`、同级 `realm/*` |
| `realm/chat-channel-service.ts` | 大厅聊天频道成员、密语、表情、广播与斜杠命令解析，输出纯 `ChatEvent` 分发 | `netproto`、同级 `realm/*` |
| `realm/index.ts` | 封闭战网领域服务与存储接口的公共 barrel | 同级 `realm/*` |

#### 1.3 `room-controls/` — 模块化房间控制

| 文件 | 职责 | 允许依赖 |
| --- | --- | --- |
| `room-controls/types.ts` | 控制项规格、命令、处理器接口与 `RoomControlError` 等纯类型 | 无 |
| `room-controls/catalog.ts` | 与 `realm-server/admin/admin-ui.html` 对齐的 55 项声明式控制目录；当前已实现 `ctrl_pause`、`ctrl_kill_all`、`ctrl_reset_all`、`fun_gold_rain`、`fun_all_cows` | `./types.ts` |
| `room-controls/controller.ts` | 每房间的 `RoomControlController` 协调器与可插拔 `RoomControlRegistry`；时间戳（`nowEpochMs`）由调用方注入，随机数使用以 `bridge.initSeed` 为种子的内部 XorShift32 | 同级 `room-controls/*` |
| `room-controls/kernel-adapter-113c.ts` | 在 `D2gsKernelBridge113c` 之上实现 `RoomControlBridgePort`，把房间控制所需的内核钩子（带掉落击杀、金币堆掉落、刷怪职业覆盖）隔离在桥文件之外 | `server`、`../d2gs-kernel-bridge-113c.ts`、同级 `room-controls/*` |
| `room-controls/monster-filter.ts` | 基于 `MonStats.txt` 的怪物资格分类，保护城镇 NPC、佣兵、召唤物、任务场景物、Boss 与固定陷阱不被误杀或变牛 | `common` |
| `room-controls/handlers/pause-handler.ts` | `ctrl_pause`：冻结/恢复 25 FPS 房间 tick（普通房与沙盒房均可用） | `../catalog.ts`、`../types.ts` |
| `room-controls/handlers/kill-all-handler.ts` | `ctrl_kill_all`：按 `area` / `act` / `all` 范围清除敌对怪物，走真实 1.13c 死亡与 TreasureClass 掉落管线 | `../catalog.ts`、`../types.ts` |
| `room-controls/handlers/gold-rain-handler.ts` | `fun_gold_rain`：周期性在存活玩家周围掉落真实 1.13c 地面金币堆（`gld`） | `../catalog.ts`、`../types.ts` |
| `room-controls/handlers/all-cows-handler.ts` | `fun_all_cows`：把现有及新刷出的非 Boss 敌对怪物变为地狱牛（`hellbovine`），关闭/到期/重置时把存活的牛还原 | `../catalog.ts`、`../monster-filter.ts`、`../types.ts` |
| `room-controls/index.ts` | 房间控制公共 barrel | 同级 `room-controls/*` |

---

### 2. 架构不变量

- **单向进入纯 `src/server/`**：`src/server/` 完全密封（仅 `server -> {server}`），所有已退役的旧服务端子路径永久删除；由 `tests/arch/boundaries.test.ts`（Rule 2、11–12）、`tsconfig.server-host.json` 与 `tests/oracle/k5/bridge-import-gate.test.ts` 强制。
- **零旧路径的内核桥与适配器**：`d2gs-kernel-bridge-113c.ts` 与 `local-kernel-d2gs-adapter-113c.ts` 对 `src/common/**`、已退役的 `src/server/*` 子路径、`src/server-host/area-bootstrap.ts`、`src/server-host/loopback-adapter.ts` 保持 `0/0/0` 导入。
- **严格同构与确定性**：零 `node:*` 导入、零 DOM 全局、零 `Math.random()` / `Date.now()` / `performance.now()` 调用（`boundaries.test.ts` Rule 3、4）。时钟、随机数、密码哈希与存储全部由宿主（`realm-server/`）注入。
- **唯一权威后端**：单机模式只接受 `d2kern-113c` 后端。
- **守护进程只走 barrel**：`realm-server/**` 只能导入 `node:*`、`ws`、`src/server-host/index.ts`、`src/netproto/index.ts` 与自身相对路径（`boundaries.test.ts` Rule 13）；`src/**` 永不反向导入 `realm-server/**`。

---

### 3. 运行拓扑

```text
浏览器单机                                封闭战网 GS
play.html                                 浏览器客户端 (realm-api 传输)
  └─► loopback-adapter.ts                   │  HTTPS /api/v1/*   WSS /ws/chat   WSS /ws/game
        └─► LocalKernelD2gsAdapter113c      ▼
              └─► D2gsKernelBridge113c    Nginx :443 (TLS 终结, 可选)
                    └─► src/server/**       ▼
                                          realm-server/ 守护进程 :8443   （管理端口 127.0.0.1:9090）
                                            ├─ realm/* 领域服务（账号/角色/会话/房间目录/天梯/聊天）
                                            ├─ 文件存储 <dataDir>（.d2s、备份、锁、审计日志）
                                            └─ worker 线程池（共享只读 5 幕 DRLG SharedArrayBuffer）
                                                 └─► D2gsKernelBridge113c (realmHost) + room-controls
                                                       └─► src/server/**（每房间一个密封内核实例）
```

---

### 4. GS 部署 Playbook

本节是把 GS 跑起来的最短路径。完整的生产割接（PvPGN 数据导入、维护窗口时间线、监控阈值）见 [`docs/realm-server/cutover-runbook.md`](../../docs/realm-server/cutover-runbook.md)，回滚见 [`docs/realm-server/rollback-plan.md`](../../docs/realm-server/rollback-plan.md)。

下文占位符：`<REALM_DOMAIN>`（对外域名）、`<TLS_CERT_PATH>` / `<TLS_KEY_PATH>`（证书与私钥）、`<OPS_USER>` / `<PROD_HOST>`（运维登录）。

#### 4.1 前置条件

| 项目 | 要求 |
| --- | --- |
| 运行时 | Node.js 24，仓库根目录执行过 `npm ci` |
| 启动方式 | Node 24 支持原生类型擦除时用 `node realm-server/index.ts`；若报 `ERR_UNKNOWN_FILE_EXTENSION` / `ERR_NO_TYPESCRIPT`，改用 `./node_modules/.bin/tsx realm-server/index.ts`（worker 线程自动继承 `tsx` 加载器） |
| DRLG 包 | `public/act-packs/tiles/drlg-bundle.{json,bin}`（或 `.gz`），5 幕完整包 `21,685,227` 字节；缺失时用 `npm run pack:tiles` 重新生成 |
| 端口 | 对外只开放 `:443`（反代模式）或 `:8443`（直连 TLS 模式）；管理端口 `:9090` 必须只绑定 `127.0.0.1` 且防火墙对外封禁 |
| 配置优先级 | JSON 配置文件（`--config` / `REALM_SERVER_CONFIG`）< 环境变量（`REALM_SERVER_*`、`REALM_ADMIN_*`）< 命令行参数 |

#### 4.2 本地开发快速启动

```bash
# 明文 HTTP+WS，仅允许回环地址；数据写入 ./realm-data
./node_modules/.bin/tsx realm-server/index.ts \
  --dev-no-tls --host=127.0.0.1 --port=8443 --data-dir=./realm-data

# 另开终端验证
curl -s http://127.0.0.1:8443/api/v1/health
# 期望：{"ok":true,"status":"ok","version":"1.13c"}
```

启动日志应包含 `"Loaded shared 5-Act DRLG bundle into SharedArrayBuffer"` 与 `"Realm server listening"`（`hasFullDrlg: true`）。需要管理后台时追加环境变量 `REALM_ADMIN_TOKEN=<随机串>`，然后访问 `http://127.0.0.1:9090/admin/`。

`--dev-no-tls` 绑定非回环地址会被拒绝，除非显式加 `--allow-insecure-non-local-http`（仅用于本机 TLS 反代之后）。

#### 4.3 生产部署步骤

**步骤 1 — 代码、服务账号与目录**

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin d2realm
sudo git clone https://git.projectdiablo2.cn/troytt/diablo2-web.git /opt/diablo2-web
cd /opt/diablo2-web && sudo npm ci && sudo npm run build      # build 产出静态客户端 dist/
ls public/act-packs/tiles/drlg-bundle.bin public/act-packs/tiles/drlg-bundle.json
sudo install -d -m 0700 -o d2realm -g d2realm /srv/d2-realm/data
sudo install -d -m 0750 -o root -g d2realm /etc/d2-realm
```

**步骤 2 — 管理令牌**（不得含空白或控制字符；不要写进 `config.json`，也不要用 `--admin-token`，后者会出现在 `ps` 里）

```bash
set -o pipefail
ADMIN_GEN="$(openssl rand -base64 32)" && test -n "$ADMIN_GEN"
printf 'REALM_ADMIN_TOKEN=%s\n' "$ADMIN_GEN" | sudo tee /etc/d2-realm/realm.env > /dev/null
unset ADMIN_GEN
sudo chown root:root /etc/d2-realm/realm.env && sudo chmod 0600 /etc/d2-realm/realm.env
```

**步骤 3 — `/etc/d2-realm/config.json`**（推荐模式 A：守护进程绑定回环，由本机 Nginx 终结 TLS）

```json
{
  "host": "127.0.0.1",
  "port": 8443,
  "tls": false,
  "dataDir": "/srv/d2-realm/data",
  "drlgBundleDir": "/opt/diablo2-web/public/act-packs/tiles",
  "corsAllowedOrigins": ["https://<REALM_DOMAIN>"],
  "trustProxy": true,
  "trustedProxyHops": 1,
  "workerMode": "thread",
  "maxGamesPerWorker": 6,
  "maxWorkers": 8,
  "minWorkers": 1,
  "limits": { "maxConnectionsPerIp": 2000, "maxGlobalConnections": 2000 },
  "admin": { "enabled": true, "host": "127.0.0.1", "port": 9090 }
}
```

- 反代模式下所有连接的 `socket.remoteAddress` 都是 `127.0.0.1`，所以 `limits.maxConnectionsPerIp` 必须调到与 `maxGlobalConnections` 一致，按客户端 IP 的并发限制交给 Nginx 的 `limit_conn`。
- `corsAllowedOrigins` 必须精确匹配 `http(s)://host[:port]`，禁止 `*`。Nginx 前面还有 CDN / 负载均衡时相应增大 `trustedProxyHops`。
- 模式 B（不用反代，直连 TLS）：改为 `"host": "0.0.0.0"`、`"tls": { "certPath": "<TLS_CERT_PATH>", "keyPath": "<TLS_KEY_PATH>" }`、`"trustProxy": false`、`"maxConnectionsPerIp": 20`。
- 保持 `tickIntervalMs: 40`（25 FPS）、`enableBattleNetEvents: false`、`ladderSeasonStart: {lo:0, hi:0}` 等默认值即为原版 1.13c 行为。全部键与取值范围见割接手册 §3.1。

**步骤 4 — `/etc/systemd/system/d2-realm.service`**

```ini
[Unit]
Description=Diablo II 1.13c Closed-Realm Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=d2realm
Group=d2realm
WorkingDirectory=/opt/diablo2-web
Environment=NODE_ENV=production
EnvironmentFile=/etc/d2-realm/realm.env
ExecStart=/opt/diablo2-web/node_modules/.bin/tsx /opt/diablo2-web/realm-server/index.ts --config=/etc/d2-realm/config.json
KillSignal=SIGTERM
TimeoutStopSec=30
Restart=on-failure
RestartSec=5
LimitNOFILE=65536
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/srv/d2-realm/data
SyslogIdentifier=d2-realm

[Install]
WantedBy=multi-user.target
```

`TimeoutStopSec=30` 必须大于 `shutdownSaveTimeoutMs`(15s) + `workerShutdownTimeoutMs`(5s) + 锁释放(5s)，否则停服时存档可能被强杀打断。

**步骤 5 — Nginx 反向代理**（模式 A）

```nginx
limit_conn_zone $binary_remote_addr zone=d2realm_conn_per_ip:10m;
map $http_upgrade $connection_upgrade { default upgrade; '' close; }
upstream d2_realm_backend { server 127.0.0.1:8443; keepalive 64; }

server {
    listen 443 ssl;
    http2 on;
    server_name <REALM_DOMAIN>;
    ssl_certificate     <TLS_CERT_PATH>;
    ssl_certificate_key <TLS_KEY_PATH>;
    client_max_body_size 128k;

    root /opt/diablo2-web/dist;      # 静态客户端
    index play.html;

    location /api/v1/ {
        limit_conn d2realm_conn_per_ip 20;
        proxy_pass http://d2_realm_backend;
        proxy_http_version 1.1;
        proxy_set_header Host            $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header Connection      "";
    }

    location ~ ^/ws/(chat|game)$ {
        limit_conn d2realm_conn_per_ip 20;
        proxy_pass http://d2_realm_backend;
        proxy_http_version 1.1;
        proxy_set_header Host            $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header Upgrade         $http_upgrade;
        proxy_set_header Connection      $connection_upgrade;
        proxy_buffering    off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
    # 绝不要把 /admin/ 或 127.0.0.1:9090 反代到公网
}
```

**步骤 6 — 启动并验收**

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now d2-realm.service
sudo journalctl -u d2-realm -n 50 --no-pager
sudo ss -tlnp | grep -E ':(8443|9090)\b'      # 期望 127.0.0.1:8443 与 127.0.0.1:9090，绝不能出现 0.0.0.0:9090
curl -sf http://127.0.0.1:8443/api/v1/health  # {"ok":true,"status":"ok","version":"1.13c"}

ADMIN_TOK=$(sudo awk '/^REALM_ADMIN_TOKEN=/{sub(/^REALM_ADMIN_TOKEN=/,""); print; exit}' /etc/d2-realm/realm.env)
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:9090/admin/api/status                 # 401
curl -sf -H "Authorization: Bearer ${ADMIN_TOK}" http://127.0.0.1:9090/admin/api/status        # 200
sudo nginx -t && sudo systemctl reload nginx
```

日志中必须出现以下三行且没有 `"level":"error"`：

1. `"component":"drlg-loader"` — `Loaded shared 5-Act DRLG bundle into SharedArrayBuffer`（`binByteLength: 21685227`）
2. `"component":"server"` — `Realm server listening`（`hasFullDrlg: true`、`workerMode: "thread"`）
3. `"component":"admin"` — `Admin HTTP server listening`（`loopbackOnly: true`）

最后用浏览器打开 `https://<REALM_DOMAIN>/play.html`，注册账号 → 建角色 → 建房进入游戏，确认联机链路打通。

#### 4.4 日常运维

- **管理后台**：只通过 SSH 隧道访问 —— `ssh -N -L 9090:127.0.0.1:9090 <OPS_USER>@<PROD_HOST>`，然后打开 `http://127.0.0.1:9090/admin/`（状态 / 房间 / 玩家 / 存档 / 广播 / 账号 / 审计日志）。所有 `/admin/api/**` 请求带 `Authorization: Bearer <令牌>`，建议附 `X-Admin-Actor: <操作人>` 以便审计。
- **房间控制**：`GET /admin/api/rooms/:gameId/controls` 查看状态；`POST /admin/api/rooms/:gameId/controls/{sandbox,execute,cancel,reset}` 开关沙盒、执行、取消与重置控制项。标记为 `requiresSandbox` 的控制项只能在沙盒房执行；`ctrl_pause` 在普通房也可用。
- **重启 / 升级**：`sudo systemctl stop d2-realm` 触发有序停服（拒绝新建房与进房 → 结束所有游戏并存档 → 刷完存档队列 → 终止 worker → 释放锁 → 关闭监听），日志出现 `Realm server stopped cleanly` 才算干净。升级流程：停服 → `git pull` → `npm ci` →（客户端有变更时）`npm run build` → `sudo systemctl start d2-realm` → 重跑步骤 6 的验收。
- **备份**：定期对 `/srv/d2-realm/data` 做异机备份；每个角色默认在本地保留 20 份 `.d2s` 历史版本，可在后台“存档”页回滚。

#### 4.5 常见故障

| 现象 | 原因与处理 |
| --- | --- |
| 启动即退出，`TLS configuration is required` | 既没有证书也没有显式关闭 TLS。模式 A 在配置里写 `"tls": false`，模式 B 提供 `tls.certPath` / `tls.keyPath` |
| `Unknown file extension ".ts"` 或 `ERR_NO_TYPESCRIPT` | 当前 Node 构建不支持原生类型擦除，`ExecStart` 改用 `node_modules/.bin/tsx` |
| 找不到 DRLG 包 / `hasFullDrlg` 不为 `true` | `drlgBundleDir` 指向错误或文件缺失；确认 `drlg-bundle.{json,bin}` 存在，必要时 `npm run pack:tiles` |
| 浏览器请求被 CORS 拒绝或 WS 升级失败 | `corsAllowedOrigins` 与页面 Origin 不完全一致（协议、域名、端口都要匹配） |
| 反代后大量玩家连不上 | `limits.maxConnectionsPerIp` 仍是默认 `20`，按步骤 3 调大 |
| 管理端口起不来 | `REALM_ADMIN_TOKEN` 为空或含空白/控制字符时会失败关闭；重新生成令牌 |
| `/ws/chat`、`/ws/game` 立刻被 `4001` 关闭 | 令牌放在了 URL 查询串里。两个端点都只接受首帧认证 |
| 停服后角色仍显示被锁 | 停服超时导致未刷完的存档保留了锁；下次启动会自动回收过期锁，同时检查 `TimeoutStopSec` 是否足够 |

---

### 5. 常用验证命令

```bash
# 单独对 src/server-host 做类型检查
npx tsc -p tsconfig.server-host.json --noEmit

# 守护进程（含 server-host barrel）类型检查
npx tsc -p tsconfig.realm-server.json --noEmit

# 架构边界与桥接零旧路径门禁
npx vitest run tests/arch/boundaries.test.ts tests/oracle/k5/bridge-import-gate.test.ts

# 宿主层、房间控制与守护进程测试
npx vitest run tests/server-host tests/realm-server
```

---

### 6. 延伸文档

- 密封内核：[`src/server/README.md`](../server/README.md)
- 协议与传输：[`src/netproto/README.md`](../netproto/README.md)
- 生产割接手册：[`docs/realm-server/cutover-runbook.md`](../../docs/realm-server/cutover-runbook.md)
- 迁移演练：[`docs/realm-server/migration-rehearsal.md`](../../docs/realm-server/migration-rehearsal.md)
- 回滚预案：[`docs/realm-server/rollback-plan.md`](../../docs/realm-server/rollback-plan.md)

---

<a id="english"></a>

## English

`src/server-host` is the pure 1.13c kernel host and transport boundary (27 TypeScript files: 9 top-level + 8 under `realm/` + 10 under `room-controls/`). It adapts the hermetically sealed deterministic 1.13c simulation kernel (`src/server/**`) to the protocol-neutral `src/netproto/index.ts` contracts (`GameServerAdapter`, `LobbyProvider`, `LocalServerSessionHandle`) with zero dependencies on retired legacy server subpaths.

The same code serves two shapes:

- **Browser Single-Player loopback**: `play.html` loads `loopback-adapter.ts` and drives the kernel in-page.
- **Closed-realm GS (game server)**: the `realm-server/` Node.js daemon at the repository root imports this module through `src/server-host/index.ts`, runs `D2gsKernelBridge113c` inside worker threads, and exposes `/ws/game` (native 1.13c D2GS byte stream). Deployment steps are in [§4 GS Deployment Playbook](#4-gs-deployment-playbook).

---

### 1. File Roles

#### 1.1 Top-Level Host Files

| File | Role | Allowed deps |
| --- | --- | --- |
| `d2gs-kernel-bridge-113c.ts` | Authoritative D2GS C2S/S2C ByteStream bridge around `src/server/` (including empty closed-realm `#10044` game creation, kernel-driven realm callbacks, `#10003` kick, `#10006` end-game, `#10024` empty-game lifetime, `0x6FC4C830` save-all, and `S2C 0x26` system chat) | `server`, `netproto` only (0 legacy) |
| `local-kernel-d2gs-adapter-113c.ts` | In-memory `GameServerAdapter` over `D2gsKernelBridge113c` + `D2gsAdapter` | `server`, `netproto`, `./d2gs-kernel-bridge-113c.ts` (0 legacy) |
| `realm-join-113c.ts` | Closed-realm (`bGameType = 0`) join & lifecycle rules used by the bridge's `realmHost` mode: full host callback types, character name validation (`0x6FC4A110`), character status validation (`0x6FD0BAF0`), join error wire-code table (`0x6FD19F68`), empty-game lifetime rule (`#10024`) | none |
| `play-recorder-113c.ts` | Passive frame-by-frame Single-Player session recorder (`.d2cap` / Oracle) | `server`, `netproto` |
| `play-recording-replay-113c.ts` | Deterministic replay driver over `LocalKernelD2gsAdapter113c` | `netproto`, `./local-kernel-d2gs-adapter-113c.ts`, `./play-recorder-113c.ts` |
| `pandemonium-world-event-113c.ts` | Barrel re-export of the opt-in Pandemonium & World Event ruleset from `src/server/` | `server` |
| `area-bootstrap.ts` | Thinned level-geometry -> `LocalAreaBootstrap` bridge (`drlgBundleData` passthrough + synthetic-room preset/spawn resolution; native DRLG/ObjGroup/Pandemonium run inside `src/server/`) | `common`, `netproto` |
| `loopback-adapter.ts` | Single-Player `LocalLobbyProvider` & session factory (`d2kern-113c` backend only; rejects any other backend) + default hook auto-registration loaded by `play.html` | `common`, `netproto`, sibling host files |
| `index.ts` | Public barrel combining the host files, `realm/` domain services, `room-controls/`, and direct `.d2s` v96 codec re-exports from `src/netproto/index.ts` | sibling host files, `netproto` |

#### 1.2 `realm/` — Pure Closed-Realm Domain Services

| File | Role | Allowed deps |
| --- | --- | --- |
| `realm/storage-types.ts` | Closed-realm record types, storage store interfaces, injected `RealmClock`/`RealmRandom`/`RealmPasswordHasher` ports, `RealmDomainError`, `%xx` safe key encoding, and Unix→Windows `FILETIME` helper | `netproto`, `../realm-join-113c.ts` |
| `realm/account-service.ts` | Account register/login/logout/list/search/ban/unban/resetPassword with a transparent one-time PvPGN `xsha1-v1` → `scrypt-v1` (`caseInsensitiveLegacy`) upgrade on login | sibling `realm/*` |
| `realm/character-service.ts` | Character CRUD, Classic→Expansion upgrade (`0x20` + `jf`/`kf` sections), `.d2s` validation/import/export, maintenance locking, and Level-1 1.13c starter `.d2s` builder (all 56 class×mode combos) | `common`, `netproto`, `../realm-join-113c.ts`, sibling `realm/*` |
| `realm/session-service.ts` | Opaque 256-bit base64url session tokens, TTL/revocation, and single-use UUIDv4 game join tickets | sibling `realm/*` |
| `realm/game-directory-service.ts` | Active game registry, filtering, roster updates, password/cap/levelDiff & 1.13c `0x6FD0BAF0` mode eligibility checks | `netproto`, `../realm-join-113c.ts`, sibling `realm/*` |
| `realm/ladder-service.ts` | 4-mode ladder (`sc_exp`, `hc_exp`, `sc_classic`, `hc_classic`) updated from kernel `UpdateCharacterLadder` / `.d2s` saves with a deterministic `(level desc, exp desc, updatedAt asc, name asc)` sort | `netproto`, `../realm-join-113c.ts`, sibling `realm/*` |
| `realm/chat-channel-service.ts` | Lobby chat channel roster, whispers, emotes, broadcasts, and slash-command parser emitting pure `ChatEvent` dispatches | `netproto`, sibling `realm/*` |
| `realm/index.ts` | Public barrel for the closed-realm domain services and storage interfaces | sibling `realm/*` |

#### 1.3 `room-controls/` — Modular Room Controls

| File | Role | Allowed deps |
| --- | --- | --- |
| `room-controls/types.ts` | Pure types: control specs, commands, handler interfaces, `RoomControlError` | none |
| `room-controls/catalog.ts` | Declarative 55-control catalog matching `realm-server/admin/admin-ui.html`; currently implemented: `ctrl_pause`, `ctrl_kill_all`, `ctrl_reset_all`, `fun_gold_rain`, `fun_all_cows` | `./types.ts` |
| `room-controls/controller.ts` | Per-room `RoomControlController` coordinator and pluggable `RoomControlRegistry`; timestamps (`nowEpochMs`) are supplied by the caller and random rolls use an internal XorShift32 seeded from `bridge.initSeed` | sibling `room-controls/*` |
| `room-controls/kernel-adapter-113c.ts` | Implements `RoomControlBridgePort` on top of `D2gsKernelBridge113c`, keeping the room-control kernel hooks (kill-with-drops, gold-pile drop, spawn-class override) out of the bridge file | `server`, `../d2gs-kernel-bridge-113c.ts`, sibling `room-controls/*` |
| `room-controls/monster-filter.ts` | `MonStats.txt`-derived monster eligibility classifiers that protect town NPCs, mercenaries, summons, quest scenery, bosses, and stationary traps from deletion or cow conversion | `common` |
| `room-controls/handlers/pause-handler.ts` | `ctrl_pause`: freezes/resumes 25 FPS room ticks (allowed in both normal and sandbox rooms) | `../catalog.ts`, `../types.ts` |
| `room-controls/handlers/kill-all-handler.ts` | `ctrl_kill_all`: eliminates hostile monsters in the `area` / `act` / `all` scope through the authentic 1.13c death & TreasureClass drop pipeline | `../catalog.ts`, `../types.ts` |
| `room-controls/handlers/gold-rain-handler.ts` | `fun_gold_rain`: periodically showers authentic 1.13c ground gold piles (`gld`) around alive players | `../catalog.ts`, `../types.ts` |
| `room-controls/handlers/all-cows-handler.ts` | `fun_all_cows`: turns existing and newly spawned non-boss hostile monsters into Hell Bovines (`hellbovine`), restoring surviving cows on disable/expiry/reset | `../catalog.ts`, `../monster-filter.ts`, `../types.ts` |
| `room-controls/index.ts` | Public barrel for room controls | sibling `room-controls/*` |

---

### 2. Architectural Invariants

- **Strict one-way boundary into pure `src/server/`**: `src/server/` is hermetically sealed (`server -> {server}` only) and all retired legacy server subpaths remain permanently deleted; enforced by `tests/arch/boundaries.test.ts` (Rules 2 & 11–12), `tsconfig.server-host.json`, and `tests/oracle/k5/bridge-import-gate.test.ts`.
- **Zero-legacy kernel bridge & adapter**: `d2gs-kernel-bridge-113c.ts` and `local-kernel-d2gs-adapter-113c.ts` remain `0/0/0` against `src/common/**`, retired legacy `src/server/*` subpaths, `src/server-host/area-bootstrap.ts`, and `src/server-host/loopback-adapter.ts`.
- **Strictly isomorphic & deterministic**: zero `node:*` imports, zero DOM globals, and zero `Math.random()` / `Date.now()` / `performance.now()` calls (`boundaries.test.ts` Rules 3 & 4). Clock, randomness, password hashing, and storage are all injected by the host (`realm-server/`).
- **Single authoritative backend**: `d2kern-113c` is the only accepted Single-Player backend mode.
- **Daemon enters through the barrel only**: `realm-server/**` may import only `node:*`, `ws`, `src/server-host/index.ts`, `src/netproto/index.ts`, and its own relative paths (`boundaries.test.ts` Rule 13); `src/**` never imports `realm-server/**`.

---

### 3. Runtime Topology

```text
Browser Single-Player                     Closed-realm GS
play.html                                 Browser client (realm-api transport)
  └─► loopback-adapter.ts                   │  HTTPS /api/v1/*   WSS /ws/chat   WSS /ws/game
        └─► LocalKernelD2gsAdapter113c      ▼
              └─► D2gsKernelBridge113c    Nginx :443 (TLS termination, optional)
                    └─► src/server/**       ▼
                                          realm-server/ daemon :8443   (admin on 127.0.0.1:9090)
                                            ├─ realm/* domain services (accounts/characters/sessions/game directory/ladder/chat)
                                            ├─ file storage <dataDir> (.d2s, backups, locks, audit log)
                                            └─ worker thread pool (shared read-only 5-Act DRLG SharedArrayBuffer)
                                                 └─► D2gsKernelBridge113c (realmHost) + room-controls
                                                       └─► src/server/** (one sealed kernel instance per room)
```

---

### 4. GS Deployment Playbook

This section is the shortest path to a running GS. The full production cutover (PvPGN data import, maintenance-window timeline, monitoring thresholds) lives in [`docs/realm-server/cutover-runbook.md`](../../docs/realm-server/cutover-runbook.md); rollback is in [`docs/realm-server/rollback-plan.md`](../../docs/realm-server/rollback-plan.md).

Placeholders used below: `<REALM_DOMAIN>` (public hostname), `<TLS_CERT_PATH>` / `<TLS_KEY_PATH>` (certificate and private key), `<OPS_USER>` / `<PROD_HOST>` (operator login).

#### 4.1 Prerequisites

| Item | Requirement |
| --- | --- |
| Runtime | Node.js 24, with `npm ci` run at the repository root |
| Invocation | Use `node realm-server/index.ts` when your Node 24 build has native type-stripping; if it fails with `ERR_UNKNOWN_FILE_EXTENSION` / `ERR_NO_TYPESCRIPT`, use `./node_modules/.bin/tsx realm-server/index.ts` (worker threads inherit the `tsx` loader automatically) |
| DRLG bundle | `public/act-packs/tiles/drlg-bundle.{json,bin}` (or `.gz`), the full 5-Act bundle of `21,685,227` bytes; regenerate with `npm run pack:tiles` if missing |
| Ports | Expose only `:443` (reverse-proxy mode) or `:8443` (direct-TLS mode); admin port `:9090` must bind `127.0.0.1` only and be firewalled externally |
| Config precedence | JSON config file (`--config` / `REALM_SERVER_CONFIG`) < environment variables (`REALM_SERVER_*`, `REALM_ADMIN_*`) < CLI flags |

#### 4.2 Local Development Quick Start

```bash
# Plain HTTP+WS, loopback only; data is written to ./realm-data
./node_modules/.bin/tsx realm-server/index.ts \
  --dev-no-tls --host=127.0.0.1 --port=8443 --data-dir=./realm-data

# Verify from another terminal
curl -s http://127.0.0.1:8443/api/v1/health
# Expect: {"ok":true,"status":"ok","version":"1.13c"}
```

The startup log should contain `"Loaded shared 5-Act DRLG bundle into SharedArrayBuffer"` and `"Realm server listening"` (`hasFullDrlg: true`). To get the admin console, add the environment variable `REALM_ADMIN_TOKEN=<random string>` and open `http://127.0.0.1:9090/admin/`.

`--dev-no-tls` on a non-loopback bind address is rejected unless you explicitly add `--allow-insecure-non-local-http` (only for use behind a local TLS reverse proxy).

#### 4.3 Production Deployment Steps

**Step 1 — Code, service account, and directories**

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin d2realm
sudo git clone https://git.projectdiablo2.cn/troytt/diablo2-web.git /opt/diablo2-web
cd /opt/diablo2-web && sudo npm ci && sudo npm run build      # build emits the static client into dist/
ls public/act-packs/tiles/drlg-bundle.bin public/act-packs/tiles/drlg-bundle.json
sudo install -d -m 0700 -o d2realm -g d2realm /srv/d2-realm/data
sudo install -d -m 0750 -o root -g d2realm /etc/d2-realm
```

**Step 2 — Admin token** (no whitespace or control characters; keep it out of `config.json`, and do not use `--admin-token`, which is visible in `ps`)

```bash
set -o pipefail
ADMIN_GEN="$(openssl rand -base64 32)" && test -n "$ADMIN_GEN"
printf 'REALM_ADMIN_TOKEN=%s\n' "$ADMIN_GEN" | sudo tee /etc/d2-realm/realm.env > /dev/null
unset ADMIN_GEN
sudo chown root:root /etc/d2-realm/realm.env && sudo chmod 0600 /etc/d2-realm/realm.env
```

**Step 3 — `/etc/d2-realm/config.json`** (recommended Mode A: daemon binds loopback, local Nginx terminates TLS)

```json
{
  "host": "127.0.0.1",
  "port": 8443,
  "tls": false,
  "dataDir": "/srv/d2-realm/data",
  "drlgBundleDir": "/opt/diablo2-web/public/act-packs/tiles",
  "corsAllowedOrigins": ["https://<REALM_DOMAIN>"],
  "trustProxy": true,
  "trustedProxyHops": 1,
  "workerMode": "thread",
  "maxGamesPerWorker": 6,
  "maxWorkers": 8,
  "minWorkers": 1,
  "limits": { "maxConnectionsPerIp": 2000, "maxGlobalConnections": 2000 },
  "admin": { "enabled": true, "host": "127.0.0.1", "port": 9090 }
}
```

- Behind a reverse proxy every connection has `socket.remoteAddress = 127.0.0.1`, so `limits.maxConnectionsPerIp` must be raised to match `maxGlobalConnections`; enforce per-client-IP concurrency in Nginx with `limit_conn` instead.
- `corsAllowedOrigins` must match `http(s)://host[:port]` exactly; `*` is forbidden. Increase `trustedProxyHops` when a CDN or load balancer sits in front of Nginx.
- Mode B (direct TLS, no reverse proxy): use `"host": "0.0.0.0"`, `"tls": { "certPath": "<TLS_CERT_PATH>", "keyPath": "<TLS_KEY_PATH>" }`, `"trustProxy": false`, `"maxConnectionsPerIp": 20`.
- Leaving `tickIntervalMs: 40` (25 FPS), `enableBattleNetEvents: false`, `ladderSeasonStart: {lo:0, hi:0}` and the other defaults untouched gives stock 1.13c behavior. Every key and its valid range is listed in the cutover runbook §3.1.

**Step 4 — `/etc/systemd/system/d2-realm.service`**

```ini
[Unit]
Description=Diablo II 1.13c Closed-Realm Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=d2realm
Group=d2realm
WorkingDirectory=/opt/diablo2-web
Environment=NODE_ENV=production
EnvironmentFile=/etc/d2-realm/realm.env
ExecStart=/opt/diablo2-web/node_modules/.bin/tsx /opt/diablo2-web/realm-server/index.ts --config=/etc/d2-realm/config.json
KillSignal=SIGTERM
TimeoutStopSec=30
Restart=on-failure
RestartSec=5
LimitNOFILE=65536
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/srv/d2-realm/data
SyslogIdentifier=d2-realm

[Install]
WantedBy=multi-user.target
```

`TimeoutStopSec=30` must exceed `shutdownSaveTimeoutMs` (15s) + `workerShutdownTimeoutMs` (5s) + lock release (5s); otherwise a stop can be force-killed mid-save.

**Step 5 — Nginx reverse proxy** (Mode A)

```nginx
limit_conn_zone $binary_remote_addr zone=d2realm_conn_per_ip:10m;
map $http_upgrade $connection_upgrade { default upgrade; '' close; }
upstream d2_realm_backend { server 127.0.0.1:8443; keepalive 64; }

server {
    listen 443 ssl;
    http2 on;
    server_name <REALM_DOMAIN>;
    ssl_certificate     <TLS_CERT_PATH>;
    ssl_certificate_key <TLS_KEY_PATH>;
    client_max_body_size 128k;

    root /opt/diablo2-web/dist;      # static client
    index play.html;

    location /api/v1/ {
        limit_conn d2realm_conn_per_ip 20;
        proxy_pass http://d2_realm_backend;
        proxy_http_version 1.1;
        proxy_set_header Host            $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header Connection      "";
    }

    location ~ ^/ws/(chat|game)$ {
        limit_conn d2realm_conn_per_ip 20;
        proxy_pass http://d2_realm_backend;
        proxy_http_version 1.1;
        proxy_set_header Host            $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header Upgrade         $http_upgrade;
        proxy_set_header Connection      $connection_upgrade;
        proxy_buffering    off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
    # NEVER proxy /admin/ or 127.0.0.1:9090 to the public internet
}
```

**Step 6 — Start and accept**

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now d2-realm.service
sudo journalctl -u d2-realm -n 50 --no-pager
sudo ss -tlnp | grep -E ':(8443|9090)\b'      # expect 127.0.0.1:8443 and 127.0.0.1:9090, NEVER 0.0.0.0:9090
curl -sf http://127.0.0.1:8443/api/v1/health  # {"ok":true,"status":"ok","version":"1.13c"}

ADMIN_TOK=$(sudo awk '/^REALM_ADMIN_TOKEN=/{sub(/^REALM_ADMIN_TOKEN=/,""); print; exit}' /etc/d2-realm/realm.env)
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:9090/admin/api/status                 # 401
curl -sf -H "Authorization: Bearer ${ADMIN_TOK}" http://127.0.0.1:9090/admin/api/status        # 200
sudo nginx -t && sudo systemctl reload nginx
```

The log must contain these three lines and no `"level":"error"` line:

1. `"component":"drlg-loader"` — `Loaded shared 5-Act DRLG bundle into SharedArrayBuffer` (`binByteLength: 21685227`)
2. `"component":"server"` — `Realm server listening` (`hasFullDrlg: true`, `workerMode: "thread"`)
3. `"component":"admin"` — `Admin HTTP server listening` (`loopbackOnly: true`)

Finally open `https://<REALM_DOMAIN>/play.html` in a browser, register an account → create a character → create a game and enter it, to confirm the online path works end to end.

#### 4.4 Day-to-Day Operations

- **Admin console**: reach it only through an SSH tunnel — `ssh -N -L 9090:127.0.0.1:9090 <OPS_USER>@<PROD_HOST>`, then open `http://127.0.0.1:9090/admin/` (Status / Rooms / Players / Saves / Broadcast / Accounts / Audit Log). Every `/admin/api/**` request carries `Authorization: Bearer <token>`; add `X-Admin-Actor: <operator>` so the audit log records who acted.
- **Room controls**: `GET /admin/api/rooms/:gameId/controls` shows state; `POST /admin/api/rooms/:gameId/controls/{sandbox,execute,cancel,reset}` toggles sandbox mode and executes, cancels, or resets controls. Controls marked `requiresSandbox` run only in sandbox rooms; `ctrl_pause` also works in normal rooms.
- **Restart / upgrade**: `sudo systemctl stop d2-realm` triggers the ordered drain (reject new games and joins → end all games and save → flush the save queue → terminate workers → release locks → close listeners); the stop is clean only when the log shows `Realm server stopped cleanly`. Upgrade flow: stop → `git pull` → `npm ci` → `npm run build` (when the client changed) → `sudo systemctl start d2-realm` → rerun the Step 6 acceptance checks.
- **Backups**: back up `/srv/d2-realm/data` off-host on a schedule; each character keeps 20 local `.d2s` history versions by default, which can be rolled back from the Saves tab.

#### 4.5 Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| Exits at startup with `TLS configuration is required` | Neither a certificate nor an explicit TLS opt-out was given. Set `"tls": false` for Mode A, or provide `tls.certPath` / `tls.keyPath` for Mode B |
| `Unknown file extension ".ts"` or `ERR_NO_TYPESCRIPT` | This Node build has no native type-stripping; point `ExecStart` at `node_modules/.bin/tsx` |
| DRLG bundle not found / `hasFullDrlg` is not `true` | `drlgBundleDir` is wrong or files are missing; confirm `drlg-bundle.{json,bin}` exist and run `npm run pack:tiles` if needed |
| Browser requests rejected by CORS, or WS upgrade fails | `corsAllowedOrigins` does not exactly match the page Origin (scheme, host, and port must all match) |
| Many players cannot connect behind the proxy | `limits.maxConnectionsPerIp` is still the default `20`; raise it as in Step 3 |
| Admin listener does not come up | It fails closed when `REALM_ADMIN_TOKEN` is empty or contains whitespace/control characters; regenerate the token |
| `/ws/chat` or `/ws/game` closes immediately with `4001` | The token was put in the URL query string. Both endpoints accept first-frame authentication only |
| Characters still locked after a stop | A stop timeout left locks for un-flushed saves; stale locks are recovered on the next boot. Also check that `TimeoutStopSec` is large enough |

---

### 5. Common Verification Commands

```bash
# Typecheck src/server-host on its own
npx tsc -p tsconfig.server-host.json --noEmit

# Typecheck the daemon (including the server-host barrel)
npx tsc -p tsconfig.realm-server.json --noEmit

# Architectural boundary and bridge zero-legacy gates
npx vitest run tests/arch/boundaries.test.ts tests/oracle/k5/bridge-import-gate.test.ts

# Host layer, room controls, and daemon tests
npx vitest run tests/server-host tests/realm-server
```

---

### 6. Further Reading

- Sealed kernel: [`src/server/README.md`](../server/README.md)
- Protocol & transport: [`src/netproto/README.md`](../netproto/README.md)
- Production cutover runbook: [`docs/realm-server/cutover-runbook.md`](../../docs/realm-server/cutover-runbook.md)
- Migration rehearsal: [`docs/realm-server/migration-rehearsal.md`](../../docs/realm-server/migration-rehearsal.md)
- Rollback plan: [`docs/realm-server/rollback-plan.md`](../../docs/realm-server/rollback-plan.md)
