# YSS 公共中继运行说明

[设备码与公共接入规格](../../docs/spec/2026-12-14-yss-public-relay-device-code/2026-12-14-yss-public-relay-device-code-spec.md) · [桌面操作](../../docs/desktop-build.md#连接-iphone) · [iPhone 操作](../../mobile-app/README.md#iphone-配对与连接恢复)

## 服务边界

公开服务运行于 `124.222.97.51`。公网 443 只为主机、已持有设备授权材料的手机、临时配对提供 `/relay/host`、`/relay/mobile`、`/relay/pair` 三条 WSS 路径。80 只响应 ACME HTTP-01 校验。根路径和外部 `/healthz` 返回 404 属预期行为。网关关闭访问日志，覆盖真实来源地址，内部 8787 不发布。

公共模式配置 `YSS_RELAY_PUBLIC=1`、`YSS_RELAY_DATABASE=/data/relay.sqlite`，仅在这个独立网关后设置 `YSS_RELAY_TRUST_PROXY=1`，禁止共享口令。私有化部署默认走原模式，可单独设置 `YSS_RELAY_TOKEN`。切换自定义中继后既有二维码与链接仍可用，六位码只支持已启用的同网路径。不要将这套固定 IP 的证书、上游和代理信任设置复制到其他入口。

主机主动建立连接，每次以 X25519 持钥证明通过新挑战。主机 ID 首次验证成功后，SQLite 只登记 ID 与公钥指纹，后续不允许其他密钥接管。设备码和核对申请仅在内存中存在。查找码能发起核对，不授予访问权。主机和手机在各自加密会话中核对四个词，主机确认后轮换邀请秘密并限制申请设备公钥。临时通道上的批准、拒绝通过配对帧传递，管理决定只在本机作出。企业共享口令、端点私钥和业务正文不由公共服务保存。中继能看到连接元数据、临时查找码和转发量。

## 本次安装

|资源|设置|
|---|---|
|版本目录|首版 `/opt/yss-relay/releases/20261214-01`，`/opt/yss-relay/current` 指向生效版本|
|独立网络|`yss-relay-net` 使用 `10.4.3.0/24`，上游 `10.4.3.10:8787`，网关 `10.4.3.11`|
|中继|`yss-relay`，Node 24 Alpine，非特权用户 65532，根文件系统只读，1 核、512 MiB。版本目录只读挂载至 `/app`，`/var/lib/yss-relay` 挂载至 `/data`|
|网关|`yss-relay-edge`，Nginx Alpine，0.5 核、96 MiB。挂载 `/etc/yss-relay/edge` 至 `/etc/nginx`。主配置为 [nginx.conf](./nginx.conf)，站点为 [sites/public.conf](./public.conf)|
|证书|`/var/lib/yss-relay-edge` 下 `acme`、`staging`、`config`、`logs`、`work` 彼此隔离。网关只读挂载校验目录和正式证书的 live、archive，不能读取 ACME 账号目录|
|续期|[service](./yss-relay-cert-renew.service) 与 [timer](./yss-relay-cert-renew.timer) 放在 `/etc/systemd/system`。每天 00:15 与 12:15 起分散执行，最多延后十分钟，错过时补执行|

首次只启用 80 校验站点。Certbot 5.4.0 独立容器先申请测试证书，外部验证通过后申请正式短周期 IP 证书，再模拟续期。验证信任链和 IP 后启用 443。后续仅在证书有变化或当前证书无法核实时热加载网关，并比较在用和新证书指纹。正式证书不足 48 小时在 systemd 日志报错。机制参见 [Let's Encrypt 的 Certbot IP 证书说明](https://letsencrypt.org/2026/03/11/shorter-certs-certbot)。

## 运维检查

以下指令在专用 Ubuntu 主机上执行。对公网可达性的判断还需在外网客户端完成真实 WebSocket 升级和端到端状态读取。

```sh
sudo /usr/local/bin/nerdctl ps -a
sudo /usr/local/bin/nerdctl exec yss-relay-edge nginx -t
curl -fsS http://10.4.3.10:8787/healthz
systemctl list-timers yss-relay-cert-renew.timer
sudo journalctl -u yss-relay-cert-renew.service -n 20 --no-pager
sudo /usr/local/bin/nerdctl logs --tail 100 yss-relay
openssl s_client -connect 127.0.0.1:443 -verify_ip 124.222.97.51 -verify_return_error -brief </dev/null
```

- 观察 `ok`、`onlineHosts` 和 `usage`。北京时间每月计量 50 GiB 转发负载，按派发给 WebSocket 的应用层字节统计，不包含 TCP、TLS 和握手开销。80%、95%、100% 时记录 `relay_quota`。这与云厂商统计的整机出口流量有差异。
- 满 50 台主机时保留已有连接。单主机五台设备，单业务帧上限 2 MiB，全局转发带宽 2 Mbps，按主机轮转。有界队列分别限制单主机 4 MiB、总量 16 MiB。月配额耗尽时转发暂停，下一自然月恢复。告警可在日志和内部健康状态查看，未配置对外通知。
- 证书异常先确认 80 入站可用、网关运行正常和 ACME 校验路径未被拦截。恢复后运行 `sudo systemctl start yss-relay-cert-renew.service`，检查日志和外网证书。保留证书校验，不切换到公网明文。不要把证书私钥、日志、数据库、设备码、配对链接或工作台用户目录打进发行包。

## 更新及回退

1. 发布前核实既有容器状态、网络地址、当前版本和数据库路径。使用一致性 SQLite 备份，或停掉本中继后连同 WAL 一并备份。以独立目录保留上一版网关、续期单元与程序。首装没有旧中继数据。
2. 在仓库根执行 `pnpm --dir mobile-relay run build`。仅分发运行时 JS、package.json、对应锁定版本的 ws 模块和运维配置，核实文件摘要。按新版本目录重建专用容器并保持原网络地址与数据卷。只修改 current 软链接不会更改运行容器已有的绑定挂载。
3. 回退应用时恢复上一个版本挂载和 current 指向。保留主机绑定与用量，不清空数据库来处理身份冲突。涉及数据格式变化时先确认备份的恢复点，避免倒退授权记录。网关配置恢复后先执行 nginx -t 再热加载。
4. 首装撤回只停用本次新增的续期计时器，移除专用中继、网关和空置的专用网络，保留可恢复数据。无需重启宿主机、Caddy、VPN 或其他项目的任何容器。中继重启会使未完成邀请失效，已配对设备应重连并核实原请求。
