# Renewlet 宿主机部署与恢复

宿主机从选定的 ACR 或 GHCR 拉取已发布镜像。定时器约每五分钟检查一次，真正升级前先验证公网维护入口，再停止容器并备份 PocketBase。首次部署与日常升级分别操作。[发布流程](release.md)

## 准备应用

使用 Linux amd64、Docker Engine 与 Compose V2、Python 3.9 或更新版本（含 sqlite3）、GNU tar、Nginx 和 systemd。以下安装命令在仓库根目录的 root shell 中执行。示例目录为 `/opt/renewlet`、`/var/lib/renewlet-update` 和 `/opt/backups/renewlet-update`，三者必须独立，应用目录的父目录需要允许恢复时重命名。应用目录及其内容仅由可信管理员和服务账号管理。

**已有实例先保全原数据及密钥。** 将原来的 Compose、整个 `data/` 和原始 `.env` 成套迁移。PocketBase 使用 32 个 ASCII 字符的 `PB_ENCRYPTION_KEY` 加解密，丢失或替换后，即使 SQLite 完整性检查通过也可能无法读取已加密配置。请在独立的受限位置保留密钥和可恢复的备份。下列初始化命令仅适用于空目录中的全新安装。

```sh
umask 077
install -d -m 0700 /opt/renewlet
install -m 0600 deploy/docker-compose.yml /opt/renewlet/docker-compose.yml
cd /opt/renewlet
(set -C; printf 'PB_ENCRYPTION_KEY=%s\n' "$(openssl rand -hex 16)" > .env)
```

在 `.env` 设置 `APP_URL` 为站点的 HTTPS 地址。将 Compose 的宿主机端口绑定改为 `127.0.0.1:3000:3000`，保留 `web` 服务、`./data:/pb_data`、`PB_ENCRYPTION_KEY` 注入。所有用户请求应经过同一 Nginx 维护门禁。首次启动时，设置 `RENEWLET_IMAGE` 为正式 Release 的仓库加 `@sha256:<摘要>`，从 Release 附件 `image-digest.txt` 取得具体值。先配置该仓库的拉取权限，再执行以下命令。

```sh
docker compose pull web
docker compose up -d web
curl -fsS http://127.0.0.1:3000/api/app/ready
docker compose exec -T web /renewlet --version-json
```

通过站点初始化第一个管理员，测试登录并确认 `/api/app/status` 的 `ok` 为 `true`、`data.setupRequired` 为 `false`。更新器从已经初始化、带本 fork 来源标签并支持 `--version-json` 的实例接管。由上游迁入时，先在原数据副本上验证首版迁移、登录和加密设置，再将核对过的 fork 基线投入使用；上游 `v0.3.40` 和本项目 `0.1.0` 属于不同版本序列。

## 安装更新器与维护门禁

回到仓库根目录执行以下命令。已有配置应保留并按示例补齐字段。

```sh
install -d -m 0755 /usr/local/lib/renewlet-update /var/lib/renewlet-update
install -d -m 0700 /etc/renewlet-update /opt/backups/renewlet-update
install -m 0755 scripts/deploy/renewlet-update.py /usr/local/lib/renewlet-update/
test -e /etc/renewlet-update/config.json || install -m 0600 scripts/deploy/config.example.json /etc/renewlet-update/config.json
install -d -m 0755 /etc/nginx/snippets
install -m 0644 scripts/deploy/maintenance.nginx.conf /etc/nginx/snippets/renewlet-maintenance.conf
install -m 0644 scripts/deploy/renewlet-update.service scripts/deploy/renewlet-update.timer /etc/systemd/system/
systemctl daemon-reload
```

编辑 `/etc/renewlet-update/config.json`，将示例仓库及站点占位符替换为实际值。将验证站点证书链所用的 PEM CA 安装为 `/etc/renewlet-update/ca.pem`。私有仓库用 root 的只读拉取账号通过 `docker login --password-stdin` 登录，密码经标准输入提供，Docker 凭据文件权限设为 600。

| 配置 | 主机上的含义 |
| --- | --- |
| `app_dir`、`compose_file`、`service_name` | 应用根目录、其下的 Compose 相对路径和服务名。后两项默认是 `docker-compose.yml` 与 `web`。 |
| `image_repository`、`image_repositories` | 当前来源及 `acr`、`ghcr` 的完整仓库名，均省略标签。GHCR 使用 `ghcr.io/castor6/renewlet`。 |
| `retained_image_repositories` | 保留历史部署使用过的本项目仓库名，供镜像清理确认归属。 |
| `ready_url`、`status_url`、`root_url` | 直接访问后端的三个地址。默认示例端口为 3000，路径为 `/api/app/ready`、`/api/app/status` 和 `/`。省略 `root_url` 时使用 `status_url` 所在源的根路径。 |
| `public_health_url`、`ca_file` | 通过用户实际访问的 HTTPS 入口检查 `/api/app/health`。验证 CA、域名和维护响应。 |
| `backup_dir`、`backup_paths` | 除完整应用目录外，示例同时归档 `/etc/nginx` 和 `/etc/renewlet-update`。这些目录必须存在。 |

在现有 HTTPS `server` 内加入下列配置，保留原站点的证书、上传大小和代理设置。已有 `location /` 时在原位置核对代理配置即可。

```nginx
include /etc/nginx/snippets/renewlet-maintenance.conf;
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

执行 `nginx -t && systemctl reload nginx`。Nginx worker 需要能遍历状态目录并检查 `/var/lib/renewlet-update/maintenance`。使用自定义 `state_dir` 时，同步修改 snippet 中的绝对路径。门禁启用时返回 HTTP 503，以及 `X-Renewlet-Maintenance: 1`、`Retry-After: 60` 和 `Cache-Control: no-store`。

```sh
updater=/usr/local/lib/renewlet-update/renewlet-update.py
python3 "$updater" --status
python3 "$updater" --dry-run
systemctl start renewlet-update.service
journalctl -u renewlet-update.service -n 100 --no-pager
systemctl enable --now renewlet-update.timer
systemctl list-timers renewlet-update.timer
```

干跑会拉取并核对候选及运行实例。首次手动运行后，核对状态、登录、订阅和文件，再启用定时器。若当前已运行发布摘要，该次检查直接结束，第一次真实升级才创建恢复点。启动后约 2 分钟执行首次定时检查，此后距上次服务结束约 5 分钟再次检查，并加入最多 30 秒随机延迟。自定义配置文件可用 `--config <路径>` 指定。

## 更新期间的检查

1. 在 `update.lock` 下拉取所选仓库的 `stable`，检查 OCI 来源、版本、40 位提交、`linux/amd64`、镜像 ID 和仓库摘要。核对运行容器的镜像与 `/renewlet --version-json`。同一内容无需重启。自动更新拒绝降级、同版本替换或再次运行已失败候选。
2. 写入 `pending.json` 和维护标记，经配置的 CA 直接验证公网地址返回 503 且带专属响应头，再停止 `web`。未观察到门禁时，原容器继续服务。
3. 只读检查 `data/data.db` 和存在的 `data/auxiliary.db`。记录 `users` 以及已有的 `subscriptions`、`settings`、`custom_configs`、`assets`、`notification_jobs` 行数；`users` 必须存在。记录其余普通数据文件的 SHA-256，以及 `.env` 是否存在和原密钥的 SHA-256。数据库及其 WAL、SHM 由 SQLite 完整性检查覆盖。
4. 检查备份与恢复空间，预算为输入文件大小的三倍加 512 MiB。用 GNU tar 创建带 ACL 与 xattr 的未压缩归档，并运行 `tar --compare`；清单记录归档摘要，`retention.json` 保存原镜像 ID。**归档包含可恢复的原始 `.env`**，应按密钥材料限制访问，状态 JSON 和 journal 中只需摘要。
5. `deployment-image.json` 为 Compose 叠加不可变镜像引用和 `pull_policy: never`。候选启动后，核对容器 ID 对应的镜像、二进制版本与提交、就绪接口、初始化状态和含 `id="root"` 的首页。原表行数不能减少，原文件和密钥哈希须匹配。全部通过才写 `deployed.json`、退出维护并清理过期恢复点。

手工查看或操作已接管的服务时，应同时指定基础文件和 overlay，例如 `docker compose -f docker-compose.yml -f deployment-image.json ps`。单独使用基础文件重建可能启动另一个镜像。

## 查看状态与切换渠道

```sh
updater=/usr/local/lib/renewlet-update/renewlet-update.py
python3 "$updater" --status
python3 "$updater" --switch-channel ghcr --dry-run
python3 "$updater" --switch-channel ghcr
python3 "$updater" --switch-channel acr
```

状态输出包含来源、运行身份及验证结果、维护标记、待恢复事务和最近失败版本。状态查询不拉镜像。切换与更新共用锁；先拉取目标 `stable` 并与当前运行内容比对。相同内容直接切换来源，更高版本只保存来源，待下一次更新再走完整事务。切换成功会在状态目录留下 `config-before-switch-*.json`。干跑、拉取失败、内容冲突、降级、失败候选或未完成事务均保留原配置。核对输出中的 `same_running_image` 和 `application_updated` 可区分切源与实际升级。

## 失败恢复

备份完成前发生异常时，更新器重新启动原有容器。已切换候选后发生异常时，它先停止候选，比较归档 SHA-256，从暂存目录检查 Compose、主库和原有 `.env`，以 `previous_image_id` 写入 `pull_policy: never` 的 overlay，再将失败现场保存在该恢复点的 `failed-application/`，恢复整个应用目录。旧容器启动后也要重新验证健康、数据与密钥。恢复通过后会留下 `failed.json` 并解除维护。

**若自动恢复也失败，保留维护标记和 `pending.json`。** 此时公网应继续返回专属 503，后续更新与切源都会拒绝运行。人工恢复须同时处理原镜像、SQLite、附件与密钥。以下操作在一个 root shell 内完成。

1. 执行 `systemctl stop renewlet-update.timer`，查看 `systemctl status renewlet-update.service` 和 journal。待当前事务退出后，用 `exec 9>/var/lib/renewlet-update/update.lock` 和 `flock -n 9` 持有同一把锁。锁未取得时停止手工操作。记录 `pending.json` 的 `phase`、`previous`、`candidate` 与实际容器状态。
2. 若阶段为 `prepared`，先检查原容器是否仍在运行。尚未切换且原容器已停时，使用 `docker start <原容器ID>`。若已有备份，按下面步骤核对。只有旧实例身份、健康和原数据都得到确认后才解除维护。
3. 若阶段为 `backed_up`，按 `pending.json.backup` 找到恢复点并停止该服务，保留当前目录与已有的 `failed-application/`。比较 `sha256sum before-update.tar`、`manifest.json.sha256` 和 `retention.json.archive_sha256`，三者须一致。`previous_image_id` 应与 `pending.json.previous.image_id` 相同，且 `docker image inspect <原镜像ID>` 可用。缺少可信归档或原镜像时，先从独立备份或可信来源恢复。
4. 用 `stage=$(mktemp -d /opt/.renewlet-recovery.XXXXXX)` 在应用所在文件系统创建空暂存目录，再用 `tar --acls --xattrs -xpf "$archive" -C "$stage" -- opt/renewlet` 提取应用。这里的 `archive` 是已验证归档的绝对路径，归档成员路径随 `app_dir` 调整。检查暂存目录内 Compose、`data/data.db`、原有辅助库与 `.env`。确认完整后，将当前应用目录改名保全，把暂存应用目录重命名到原路径。归档里的 Nginx 和更新器配置可供单独比对恢复。
5. 在默认路径的实例上，可在持锁 shell 执行以下校验和启动步骤。它读取事务中记录的具体服务名、路径及原镜像 ID，并以本地镜像启动。任一检查失败都应继续保留维护状态。

```sh
python3 - <<'PY'
import json
from pathlib import Path
import runpy

api = runpy.run_path("/usr/local/lib/renewlet-update/renewlet-update.py")
u = api["Updater"](json.loads(Path("/etc/renewlet-update/config.json").read_text()))
pending = u.read_state("pending.json")
directory = Path(pending["backup"]).parent
record, manifest = u.backup_metadata(directory)
image = record["previous_image_id"]
assert image == pending["previous"]["image_id"]
assert api["sha256"](directory / "before-update.tar") == manifest["sha256"]
assert json.loads(u.run("docker", "image", "inspect", image))[0]["Id"] == image
u.snapshot = manifest["snapshot"]
u.verify_data()
u.pin(u.app, image)
u.compose("up", "-d", "--no-deps", "--pull", "never", u.service)
u.wait_healthy(pending["previous"])
u.verify_data()
PY
```

6. 核对已恢复实例的登录、订阅和附件。若中断发生在写入新 `deployed.json` 之后，先保全该文件，再恢复旧部署记录。旧记录的内容在 `pending.json.previous`，其中有 `backup` 时应指回原恢复点；首次接管时原本没有成功记录。确保 `failed.json` 的 `releases` 数组保留本次失败候选，保留已有条目，并将本次恢复点的 `retention.json.status` 标为 `failed`。状态文件权限为 600。
7. 完成核对后，先将 `pending.json` 移到受限的故障记录目录，最后移走 `maintenance`，确认公网健康接口恢复 HTTP 200。释放锁（`flock -u 9`），再执行 `--status` 并启用 timer。若失败原因已经修复，先用 `--dry-run --retry` 核对版本方向，再在维护窗口执行 `--retry`。该参数也明确放行降级或同版本不同摘要，应确认目标版本能读取恢复的数据。

## 备份及镜像保留

每次成功升级且退出维护后才执行清理。默认保留最近 3 份 **或** 最近 30 天内的备份，满足任一条件就保留。`backup_keep_count` 和 `backup_keep_days` 可以调大，最低分别为 3 和 30。当前部署恢复点、失败或 pending 备份、含失败现场的备份始终保留。拟过期归档的 SHA-256 异常时，同时保护该归档及其原镜像。

```sh
python3 /usr/local/lib/renewlet-update/renewlet-update.py --cleanup-dry-run
journalctl -u renewlet-update.service -n 100 --no-pager
cat /var/lib/renewlet-update/cleanup-last.json
```

预览列出保留原因、拟删除的备份和镜像 ID。它在同一把锁下执行，无需拉取镜像。若备份目录出现未知条目、符号链接、缺失或无效的元数据，整轮清理停止；需先调查并保全异常内容。磁盘空间不足时也不会提前消耗恢复点。

执行时先将待处理 ID 写入 `retired-images.json`，删除过期备份，再检查镜像引用。只按完整 ID 处理已退役备份关联且有本 fork 来源标签的镜像；其所有标签和摘要都必须属于配置仓库或历史仓库 `ghcr.io/zhiyingzzhou/renewlet`、`zhiyingzzhou/renewlet`。当前镜像、其他恢复点、运行或已停止容器引用的镜像均受保护。无仓库归属证据时也保留。删除使用普通 `docker image rm`，不执行全局 prune 或强删。清理异常记入 `cleanup-last.json`，待处理镜像可在下次成功升级后重试；健康应用继续运行。

## 本地验证与独立演练

```sh
python3 -m unittest discover -s scripts/deploy -p 'test_*.py'
python3 -c "import ast; from pathlib import Path; ast.parse(Path('scripts/deploy/integration-test.py').read_text())"
```

在有 Docker、Compose、GNU tar、Git、OpenSSL 和 Nginx 的 Linux amd64 测试机上，以 root 在源码检出目录运行 `python3 scripts/deploy/integration-test.py`。测试需要可用的 Docker 构建依赖及拉取基础镜像的网络。脚本从当前检出构建两个不同版本的真实 Renewlet 镜像，使用仅绑定回环的临时 registry、HTTPS Nginx、新建 Compose 项目、临时数据库和随机 32 字符密钥。它初始化管理员，注入文件损坏，验证回滚、登录及恢复后的文件，再显式重试并验证成功升级。演练结束时移除自己的容器、镜像标签和临时目录。

宿主机脚本、systemd 单元与 Nginx 片段独立于应用镜像。更新它们时先停止 timer、等待事务结束并持同一把锁重新安装，按涉及的配置执行 `daemon-reload` 或 `nginx -t` 和 reload，再验证并恢复 timer。本地恢复点应另行做受限的异地备份，才能应对整机或磁盘丢失。
