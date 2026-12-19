# 淘宝对账工作台（taobao-workbench）

多店铺月度对账桌面应用，采用 **Electron 桌面端 + 独立 Node 服务端 + PostgreSQL 数据库** 架构：
桌面端负责账号/EGO 环境、采集脚本执行、采集与统计编排以及本机运行记录；服务端独占 PostgreSQL，负责采集原始文件上传与解析、
中文动态业务数据表建表/入库、数据查询与统计计算；桌面端通过 HTTP/JSON（Bearer 令牌）调用服务端，不直接连接 PostgreSQL。

- 架构设计文档：`docs/superpowers/specs/2026-12-19-postgresql-server-architecture-design.md`
- 架构实施计划：`docs/superpowers/plans/2026-12-19-postgresql-server-architecture.md`
- 采集管理重做设计文档：`docs/superpowers/specs/2026-12-18-collection-management-redesign-design.md`
- 采集管理重做实施计划：`docs/superpowers/plans/2026-12-18-collection-management-redesign.md`
- M2 设计文档（历史）：`docs/superpowers/specs/2026-12-18-auto-collection-workbench-design.md`
- M1 设计文档（历史）：`docs/superpowers/specs/2026-12-17-taobao-finance-reconciliation-design.md`
- M2 实施计划：`docs/superpowers/plans/2026-12-18-m2-auto-collection-workbench.md`

> 数据边界：**只有采集到的真正业务数据（动态数据表）进入服务端 PostgreSQL**；账号、分类、关联、EGO 环境、采集/统计绑定与历史记录
> 等全部只存放在各自电脑的本机 SQLite 与本机目录中，不写入服务端数据库。旧固定表 `jst_orders` / `jst_refunds` 保留在本机 SQLite 作为历史存档，
> 不再参与数据查询与财务统计。

## 环境要求

- **Windows 10 及以上**（桌面端默认路径依赖 `%LOCALAPPDATA%`）。
- **Node.js 24**（桌面端使用内置 `node:sqlite`，服务端使用 `tsx` 直接运行 TypeScript）。
- **Docker（开发/测试用 PostgreSQL 16）**：`docker-compose.yml` 启动 PostgreSQL 16，容器内端口 5432 映射到宿主机 **5433**
  （避免与本机 PostgreSQL 17 服务占用 5432 冲突）；测试库默认地址为
  `postgres://workbench:workbench@localhost:5433/workbench_test`，可用环境变量 `WB_TEST_DATABASE_URL` 覆盖。
- **EGO lite**：需先启动并完成初始化，且 `ego-browser` 命令在 PATH 中可用。
  新增账号和“打开环境”通过安装目录中的 `ego.exe` 打开现有 User Data 下的指定 profile；同一 User Data 由现有 EGO 进程接管，
  不为账号创建新的 User Data 根目录。新增时等待浏览器写入 `Preferences` 并将 profile 登记到 `Local State`（20 秒超时）；
  找不到 EGO、根目录未初始化或 profile 初始化失败时会报错，不将空文件夹视为创建成功。
  若账号设置了默认登录页，“打开环境”会把该 http(s) 地址交给同一 EGO profile 的新窗口；未设置时打开 `about:blank`。
  应用还通过 `ego-browser nodejs` 子进程查询和管理 profile，以及执行采集：
  1. 新增账号、点击“刷新登录状态”时通过 `nodejs -e` 执行 `profiles()`（20 秒超时），确认 EGO 是否已识别该账号的 profile；
     新增后的查询失败时登录状态保持“待登录”，刷新登录状态失败则报错并保持原状态。profile 被识别不代表网站账号已登录。
  2. 删除账号时通过 `nodejs -e` 操作 EGO 原生 profile 删除确认，按完整路径定位，随后确认登记和目录均已消失。
  3. 点击某个采集功能的“采集”时，把该采集项生成的脚本经 stdin 交给 `ego-browser nodejs` 执行（默认超时 10 分钟）。
     Windows 下 EGO CLI 会把脚本的 `console.log` 输出转发到 stderr，宿主从 stdout / stderr 中查找最后一条结果标记。
- **Electron 二进制**：`npm install` 后若 `node_modules/electron/dist` 不存在（`npm run dev` 报 `Error: Electron uninstall`），
  执行 `node node_modules/electron/install.js` 补下载。直连 GitHub 超时可指定国内镜像后再执行：

  ```powershell
  $env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"
  node node_modules/electron/install.js
  ```

## 安装、启动、测试与构建

```bash
npm install
npm run db:up     # 启动开发/测试用 PostgreSQL 16（宿主机端口 5433）
npm run server:dev
npm run dev       # 另开终端启动桌面端
```

`npm run dev` 由 electron-vite 以 `--watch` 模式启动主进程、预加载脚本和渲染进程并打开窗口（标题“淘宝对账工作台”）。
修改主进程代码后会自动重新构建并重启 Electron，修改预加载脚本后会重新加载页面，避免新页面调用旧后端。
若此前使用未开启 `--watch` 的开发进程，需要先退出旧进程，再重新运行 `npm run dev`。

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | electron-vite 开发模式启动桌面端 |
| `npm run db:up` | `docker compose -p taobao-workbench up -d postgres`，启动 PostgreSQL 16（5433） |
| `npm run server:dev` | 开发模式启动服务端（默认监听 `0.0.0.0:4321`） |
| `npm run server:start` | 启动服务端（生产环境建议用进程管理器守护） |
| `npm run server:user -- <create\|disable\|enable\|reset-password\|rename> ...` | 在服务端数据库中管理登录用户 |
| `npm run import:sqlite -- --sqlite ... --raw-dir ... --database-url ... --data-dir ...` | 一次性导入旧 SQLite 中的采集业务数据到 PostgreSQL |
| `npm test` | vitest 运行全部单元测试（PG 测试需要先 `npm run db:up`） |
| `npm run typecheck` | `tsc --noEmit` 类型检查 |
| `npm run build` | electron-vite 构建主进程 / 预加载 / 渲染进程到 `out/`（不含安装包打包） |

## 数据存放位置

### 本机（每台电脑各自保存，不写入服务端数据库）

- **应用数据目录**：Electron 的 `userData` 目录（Windows 下通常为 `%APPDATA%\taobao-workbench`）：
  - `data.db`：本机 SQLite 数据库，保存账号分类、自定义字段、分类关联、账号、采集绑定、采集批次与运行记录、
    统计绑定、统计运行/结果/异常、设置，以及历史旧表（`jst_orders` / `jst_refunds` 等归档数据）。
    数据库结构仍是现有英文表名（`accounts`、`collection_runs`、`statistics_runs` 等），现有同步服务代码保持不变。
  - `config.json`：本地配置（`serverUrl` 服务端地址、`profileRoot` 环境根目录）。
  - `session.bin`：登录令牌（经 Electron `safeStorage` 加密保存；系统不支持安全存储时拒绝保存并提示）。
  - `tmp/collect/<runId>/`：采集脚本本次运行的临时输出目录（脚本把下载文件放这里），运行结束并上传后自动清理。
  - `raw-cache/<原始文件编号>/`：从服务端下载原始文件时的本机缓存目录（“在文件夹中显示”用，可随时删除）。
  - 旧版本地 `raw/` 目录：升级后不再写入，可通过导入脚本迁移到服务端后自行备份清理。
- **环境根目录（profileRoot）**：默认 `%LOCALAPPDATA%\Citro Labs\ego lite\User Data`（EGO lite 的 User Data 目录），
  读取 `config.json` 中的 `profileRoot`，没有配置时使用默认路径。每个账号的 profile 目录建在该根目录下，
  新建目录直接使用“账号分类+账号名称”（如 `聚水潭hongjiangchi`），与个人资料显示名称一致。
  若同名目录已存在或同名账号已创建，会自动追加 ` (2)`、` (3)` 等数字后缀，不覆盖已有目录。
  目录名不能包含 Windows 禁止的 `< > : " / \ | ? *` 或控制字符，不能以空格 / 句点结尾，也不能是保留名称或超过 160 个字符。
  兼容已有旧格式目录（`前缀-名称标识-6位短ID`），不会自动迁移或重命名。
- **采集脚本与 EGO 浏览器**：只在本机运行；账号登录状态与 profile 不会离开本机。

### 服务端（PostgreSQL schema `工作台` + 服务端数据目录）

PostgreSQL 中所有**表名和字段名都使用中文**并用双引号引用：

- 系统表：`数据库迁移记录`、`用户`、`登录会话`。
- 采集支撑元数据：`原始文件`（原始文件版本登记）、`采集数据表`（动态表中文表名与标题）、`采集数据表列`（原始表头 ↔ 物理列名映射与类型提示）。
- 动态业务数据表：`聚水潭订单明细`、`阿里巴巴订单明细`，以及后续新增采集项对应的中文动态表。
  - 系统列固定为 `行序号`（自增主键）、`原始文件编号`、`账号编号`、`账期`；每张动态表自动建立 `原始文件编号` 与 `账期` 两个中文名索引（服务端迁移 v2 也会为已存在的内置动态表补建）；
  - 业务列来自采集文件表头：表头包含中文、UTF-8 不超过 63 字节、无控制字符、不与系统列或表名冲突时直接使用原表头作为物理列名；
    否则分配物理列名 `列1`、`列2`…，原始表头保存在 `采集数据表列.原始表头`；
  - 动态列物理类型一律 `text`，`类型提示` 仅根据首个非空值记录 `数字` / `文本` 供界面与统计提示。
- 原始文件本体存放在服务端数据目录 `WB_DATA_DIR/raw/<账期>/<来源>/account-<账号编号>/<时间戳>-<id前8位>-<安全文件名>`。
  同一来源 / 账期 / 账号下内容完全相同的文件不重复入库；内容不同的文件作为新版本入库，旧版本标记为“历史”（`是否当前 = false`），
  不再参与数据查询与统计。

## 服务端部署与运维

### 环境变量

| 变量 | 说明 |
| --- | --- |
| `WB_SERVER_HOST` | 监听地址，默认 `0.0.0.0` |
| `WB_SERVER_PORT` | 监听端口，默认 `4321` |
| `WB_DATABASE_URL` | PostgreSQL 连接串，例如 `postgres://workbench:workbench@localhost:5433/workbench` |
| `WB_DATA_DIR` | 服务端数据目录（原始文件、迁移脚本运行期目录），默认当前目录下的 `./data`；原始文件存放在其下 `raw/` |
| `WB_ADMIN_USERNAME` / `WB_ADMIN_PASSWORD` | 首次启动且 `用户` 表为空时自动创建的管理员账号；也可改用 `server:user` 预先创建 |
| `WB_SESSION_TTL_DAYS` | 登录会话有效天数，默认 `7` |

首次启动（或需要新增/维护用户时）：

```powershell
$env:WB_DATABASE_URL="postgres://workbench:workbench@localhost:5433/workbench"
npm run server:user -- create --username admin --password "请改成强密码" --display-name "管理员"
npm run server:user -- reset-password --username admin --password "新密码"
npm run server:user -- disable --username someone
npm run server:user -- enable --username someone
npm run server:user -- rename --username admin --new-name "新显示名"
```

启动服务端（开发/小规模内网可直接使用）：

```powershell
$env:WB_DATABASE_URL="postgres://workbench:workbench@localhost:5433/workbench"
$env:WB_DATA_DIR="D:\wb-server-data"
npm run server:start
```

健康检查：`GET /api/health` 返回 `{ "ok": true, "version": "1.0.0" }`，可用于反向代理/进程管理器探活。
桌面端首次启动在登录页填写服务端地址、用户名、密码连接；令牌由服务端 `登录会话` 保存哈希，桌面端退出登录/令牌失效时需重新连接。

### 网络、备份与恢复

- **内网**可直接通过 `http://<服务器 IP>:4321` 访问；**公网**部署必须放在 HTTPS 反向代理（Nginx/Caddy 等）之后，
  避免 Bearer 令牌与业务数据明文传输，并限制来源 IP/防火墙。服务端监听端口不要直接暴露到公网。
- 服务端状态由两部分组成：PostgreSQL schema `工作台` 与 `WB_DATA_DIR/raw` 原始文件目录，**二者必须一起备份/恢复**。
  建议停写或低峰期同时备份：`pg_dump -n 工作台 ... > workbench.sql` 并在同一时间点打包 `WB_DATA_DIR/raw`；
  恢复时先恢复数据库，再把 `raw/` 放回同一 `WB_DATA_DIR` 下的相同路径。
- `数据库迁移记录` 由服务端启动/CLI 自动执行；升级代码后重启服务端即可应用迁移。
- `npm run db:up` 启动的 Docker 卷（`wb-pg`）仅用于开发/测试，生产请使用独立持久化的 PostgreSQL 实例与定期备份策略。

## 页面使用说明

### 0. 登录与当前用户

启动后先显示登录页：填写 **服务端地址**、**用户名**、**密码**，点击“连接”。登录成功后进入主界面；
左侧栏底部显示“当前用户：<显示名称>”与“退出登录”按钮。未登录或登录失效时，采集上传、数据管理查询、财务统计计算会失败并提示登录相关错误。
服务端地址保存在本机 `config.json`，下次启动若令牌仍有效会自动进入主界面。会话期间任何接口返回 401（登录过期或令牌失效）时，主进程会清理令牌并通知界面自动返回登录页；
临时网络错误不会清除已保存的令牌，恢复连接后可继续使用。

主界面左侧导航有四项：**账号管理 / 采集管理 / 数据管理 / 财务统计**；侧栏底部同时显示“环境根目录：…”。

### 1. 账号管理

页面只保留顶部分类导航和当前分类的账号列表；新增分类、新增账号和编辑账号均通过弹窗完成，不在列表页面内展开表单。

- **顶部分类导航**：应用启动时自动确保 4 个内置分类存在并按顺序显示：聚水潭 / 店铺账号 / 采购支付宝 / 阿里巴巴；已有的同名分类保留原 ID 和数据，自建分类排在内置分类之后。
  点击分类切换到该分类页面，账号列表只显示当前分类下的账号。
  点击“＋ 新增分类”在弹窗内输入分类名称；保存后自动切换到新分类页面。分类名称去首尾空格并拒绝重名。
  自建分类的标签旁显示“×”删除按钮，点击后在确认弹窗中删除（切换页面、刷新应用后依然只对自建分类显示）；内置分类不显示删除入口，后端也会拒绝删除内置分类。
  若分类下仍有账号、被关联引用或被采集/统计绑定，删除时会提示原因并拒绝，需先解除依赖。删除成功后原本的自建分类不再出现，若删除的是当前分类则回到第一个内置分类。
- **账号列表**：列出 名称 / 分类 / 默认登录页 / 登录状态 / 环境目录名 / 操作。
  登录状态有 待登录 / 已就绪 / 登录失效；目前“已就绪”表示 `ego-browser` 的 `profiles()` 返回了 id 等于目录名的 profile，
  否则为“待登录”（`expired` 为保留状态，当前不会自动写入）。
  - **新增账号**：在当前分类页面点击“新增账号”，弹窗内填写“名称”后保存，账号自动归入当前分类；没有分类时该按钮禁用。
    提交后由 EGO 在现有环境根目录下初始化并登记该账号的完整 profile，确认完成后才返回成功，随后尽力查询一次 EGO 识别状态。
    新 profile 的个人资料名称和环境目录名均为“账号分类+账号名称”（直接拼接，如“聚水潭hongjiangchi”）；之后重命名账号或修改分类名称不会改动已有 profile 的显示名称或目录名。
  - **编辑**：点击“编辑”打开弹窗，可修改账号名称和该 profile 的“默认登录页”，点“保存”写入；“取消”、关闭按钮、Esc 或点击遮罩可关闭弹窗。
    默认登录页必须是以 `http://` 或 `https://` 开头的有效网址，留空保存表示清除设置。该设置保存在账号记录中，重启应用后仍然保留。
  - **打开环境**：在现有 EGO 中打开该账号的 profile 窗口；设置了默认登录页时直接打开该页面，未设置时打开空白页。旧版创建的空目录也会在此时补初始化。
  - **刷新登录状态**：重新调用 `ego-browser` 的 `profiles()` 并更新状态。
  - **删除**：确认后通过 EGO 原生 profile 管理界面删除指定完整路径的 profile，关闭该 profile 的窗口并删除其浏览数据；等待其登记和目录均已移除后，再删除工作台账号及涉及该账号的旧关联。删除失败时保留账号记录；不会强制删除正在使用的目录。删除前先等待正在进行的采集结束，删除期间暂停保存采集绑定、启动采集和重试，防止产生失效绑定或并发下载。旧版未登记的空目录可直接清理，非空目录需先“打开环境”完成初始化。若账号被采集项勾选，或服务端检查到该账号已有采集数据（`原始文件` 中有该 `所属编号`），会提示原因并拒绝删除。
- **已有数据兼容**：底层分类继续用于采集与统计绑定；已有分类前缀、字段和关联数据保留，编辑账号不会清空这些数据。旧账号默认登录页为空；旧数据库中与内置同名的分类会被标记为内置，其余保留为自建分类。
- **窗口缩放适配**：窗口缩放或宽度变窄时，侧栏自动改为顶部导航；账号表格保持可读宽度并仅在卡片内部横向滚动；弹窗按视口限制高度、字段和按钮自适应换行；宽屏及缩小显示时账号页填满可用宽度。

### 2. 采集管理

页面是“采集功能列表”：顶部用按月日历控件选择**账期**（默认上个月），下方每个采集功能一行，右侧是操作按钮。

- **功能行**：显示 功能名称与说明 / 账号配置摘要 / 上次采集（状态徽标、时间、信息或写入行数）/ 操作按钮。
  - **配置**：弹窗选择“分类”和该分类下的“账号”（不勾选任何账号 = 该分类全部账号），并按采集项定义填写参数（当前内置采集项没有参数）。保存写入绑定；未保存过绑定时若存在与采集项提示分类同名的分类会自动预选（如“聚水潭”）。
  - **采集**：按当前账期只运行这一项采集。未配置分类或分类下没有账号时直接提示错误、不创建批次；同一时间只允许一个采集任务运行。
  - 运行中该行按钮变为“采集中…”，行内每秒刷新一次状态（排队 / 进行中 / 成功 / 失败 / 需重新登录）；完成后显示结果（成功时显示写入服务端的行数）。
  - **需重新登录**：行内出现“打开环境登录”（打开该账号的 EGO profile 窗口）和“重试”。
  - **失败**：行内出现“重试”。重试用同一批次、同一账期和该采集项当前保存的参数新建一条运行记录并执行。
  - 批次、运行记录、日志、原始文件编号、行数摘要与解析错误仍保存在本机 SQLite `collection_batches` / `collection_runs`；原始文件本体、解析结果与业务数据行保存在服务端。
- **内置采集功能**：
  - `jst-orders` **聚水潭-订单明细**（动态数据表 `聚水潭订单明细`）：在账号的 EGO profile 中操作聚水潭“导出订单”页面（`exportOrder`），采集前自动统一导出字段，按付款时间筛选账期自然月，触发异步导出并在导出记录页等待完成后下载 Excel 原样上传服务端入库；导出字段可在“配置”弹窗中调整。登录失效时返回“需重新登录”。
  - `alibaba-orders` **阿里巴巴-订单明细**（动态数据表 `阿里巴巴订单明细`，默认绑定内置「阿里巴巴」分类）：在账号的 EGO profile 中打开 1688“已买到的货品”页面，按下单时间筛选账期自然月，通过页面自身的搜索服务查询后用“导出当前条件”生成新报表，轮询导出记录等待完成后下载 Excel 原样上传服务端入库（一单多商品时按商品行展开，列固定为 1688 导出的 50 列）。登录失效时返回“需重新登录”。
- **脚本与上传协议**：脚本通过 stdout 或 stderr 向宿主回报结果：在**同一行**输出 `__WB_RESULT__` 并紧跟 JSON
  （`__WB_RESULT__` 与 `{` 之间不能换行），例如 `console.log('__WB_RESULT__' + JSON.stringify({ status: 'ok', downloads: [...] }))`；
  JSON 形如 `{ "status": "ok" | "login_required" | "failed", "message": "可选说明", "downloads": [{ "path": "ctx.outDir 内的绝对路径", "name": "文件名" }] }`。
  宿主从 stdout 查找最后一条以 `__WB_RESULT__` 开头的行，找不到再到 stderr 查找并解析其后内容（该行之后的其他输出被忽略）；
  只要找到合法标记，就以标记里的 `status` / `message` / `downloads` 为准，进程退出码不再影响判定。
  `message` 只在 `failed` / `login_required` 时保留（`ok` 时忽略），标记里省略时 `login_required` 填“需要登录”、`failed` 取 stderr 摘要（stderr 为空时为“脚本返回失败状态”）。
  - 运行器只校验 `downloads` 路径位于 `ctx.outDir` 内且文件存在，然后逐个上传到服务端 `POST /api/raw-files`（携带采集项 id、账期、账号编号/名称、采集参数、文件路径与文件名）；
    服务端负责保存原始文件、去重/版本切换、格式校验、解析和动态表入库，返回 `{ rawFile, parseStatus, rowCount, parseErrors, failure, tableName, columnCount }`。
  - 服务端解析规则：
    - `.json` 文件内容必须是**行对象数组**（`[{字段: 值, ...}, ...]`）：根不是数组或不是合法 JSON 时本次运行失败并返回 `解析失败：…`（原始文件 `解析状态 = failed`）；数组元素不是对象时记一条行级解析错误并跳过该行，不推翻本次运行；空数组合法，计 0 行。
    - `.xlsx` 复用 `readSheetRows`，过滤全空行；采集项配置了 `exportFields` 参数时校验表头覆盖全部配置字段，缺少字段则失败：`解析失败：导出文件列与配置的导出字段不一致：缺少 …`。
    - 不支持的扩展名、坏 JSON、表头不一致均视为失败，原始文件解析状态记“解析失败”。
  - 任一下载上传/解析失败时本次运行记为失败（首个失败信息作为 message），成功时日志追加 `数据表 <表名> 写入 N 行（M 个字段）`；`ingest` 抛错视为 `入库失败：<message>`（包括未登录、网络错误等）。
  - 以下情况按失败处理：超时（默认 10 分钟）；找不到合法的结果标记；`ok` 结果的 `downloads` 路径不在 `outDir` 内或文件不存在；脚本无法启动。
- **动态数据表（服务端）**：每个采集项在 PostgreSQL 中有一张中文动态表（采集项声明 `tableName` / `tableTitle`，如 `聚水潭订单明细`）。
  系统列 `行序号`、`原始文件编号`、`账号编号`、`账期`；业务列直接使用包含中文且不超过 63 字节的原表头，否则映射为 `列1`、`列2`… 并把原始表头记入 `采集数据表列`；
  首次出现的新字段自动 `ALTER TABLE ADD COLUMN ... text`。字段顺序、原始表头、物理列名与类型提示记在 `采集数据表` / `采集数据表列` 元数据表。
- **原始文件（服务端）**：上传的原始文件保存到 `WB_DATA_DIR/raw/<账期>/<来源>/account-<账号编号>/<时间戳>-<id前8位>-<安全文件名>`；
  同一来源 / 账期 / 账号下内容完全相同的文件不重复入库；内容不同的文件作为新版本入库，旧版本标记为“历史”（`是否当前 = false`），不再参与数据表查询与统计。
  `tmp/collect/<runId>/` 在运行结束后自动清理。
- **运行历史**：批次、运行记录与参数继续保存在本机 `collection_batches` / `collection_runs`，在“数据管理 → 采集记录”查看。

### 3. 数据管理

数据管理页面的数据表、原始报表与文件定位全部通过服务端接口读取，不在本机连接 PostgreSQL。页内三个子标签：

- **数据表**：左侧“数据表列表”来自服务端 `POST /api/data/datasets`（已采集过并建表的采集功能，如“聚水潭订单明细”），右侧选择后显示该表的全部原始表头列
  （从服务端元数据解析，含被映射为 `列1` 的原始表头；可横向滚动），支持按“账期”（月份日历选择，可清空为全部）和“关键词”（对所有字段做模糊匹配）点“查询”，
  每页 50 条，超过一页时显示“上一页 / 下一页”与“共 N 条”。服务端查询默认按 `行序号` 倒序，仅返回当前版本（`是否当前 = true`）原始文件的行。
  单元格按原始文本值显示（`null` 为空）。还没有任何采集结果时提示“暂无数据表”。
- **原始报表**：列出服务端所有已登记的原始文件：账期 / 来源（采集项 id）/ 所属账号 / 文件名（悬停显示完整路径）/ 采集时间 /
  版本（当前 / 历史）/ 解析状态（待解析 / 已解析 / 解析失败）/ 操作（“在文件夹中显示”先从服务端下载到本机 `raw-cache/<原始文件编号>/`，再在系统文件管理器中定位该缓存文件）。
- **采集记录**：本机历史批次列表与批次明细（采集项 / 账号 / 状态 / 信息 / 行数摘要 / 解析错误，只读），数据来自本机 SQLite。

### 4. 财务统计

- **顶部**：用按月日历控件选择“账期”（默认上个月）、选择“店铺”（全部店铺或某一家；选项来自**第一个**既“启用”又已绑定店铺分类的统计项所选分类下的账号，没有这样的统计项时只有“全部店铺”），点“运行统计”。
- **统计项卡片**：当前内置一项 `store-sales-expense` **每店月度销售额与支出**：
  - 列映射参数（保存在本机 `stat_bindings`）：`storeColumn`（店铺列，默认 `店铺名称`）、`orderNoColumn`（订单号列，默认 `内部订单号`）、
    `salesColumn`（销售额列，默认 `卖家实收`）、`expenseColumn`（支出列，默认留空表示支出恒为 0）。
  - “店铺分类”：选择代表店铺账号的分类（如自建的“店铺”分类），统计时该分类下的全部账号都会作为 `stores` 传给服务端。
  - “启用”与“保存绑定”：只有**已保存、启用且选择了店铺分类**的统计项才会被“运行统计”执行；页面也只加载这些统计项在所选账期最近一次**成功**运行的结果
    （切换账期或保存绑定后自动重新加载；从未成功运行过的统计项不显示结果区）。
- **点击“运行统计”**：桌面端遍历本机启用的统计绑定，解析本机店铺账号列表，逐项调用服务端 `POST /api/statistics/compute`；
  服务端基于 PostgreSQL 动态数据表 `聚水潭订单明细`（只取 `原始文件.是否当前 = true` 且 `账期 = 当前账期` 的行）计算并返回 `StatResult`，
  不持久化到服务端；桌面端把运行/结果/异常照旧写入本机 SQLite `statistics_runs` / `statistics_results` / `statistics_exceptions`。
  单项失败（缺表/缺列/参数不合法/网络或未登录等）只在本机记录一条失败运行并继续其他项，不影响其他项。
  - 数据表或列缺失时错误信息明确提示，如 `数据表「聚水潭订单明细」尚未创建，请先采集聚水潭订单明细`、
    `数据表「聚水潭订单明细」缺少列：卖家实收`。
  - 统计口径：销售额 = Σ `卖家实收`（默认），支出 = Σ 支出列（留空为 0），净额 = 销售额 − 支出；订单数按 `内部订单号` 非空去重；
    详情行保留 `refundCount` / `refundCents` 字段且恒为 0（兼容页面表头）；**不再读取旧固定表 `jst_orders` / `jst_refunds`，不再扣减售后退款，也不再产生 `orphan_refund`**；
    旧统计运行与异常数据原样保留在本机 SQLite。
  - 异常类型：`未找到店铺账号：<店名>`（店铺名匹配不到传入店铺账号，`unknown_store`）与 `金额格式错误：<列名> = <原始值>`（`invalid_amount`，跳过该行）。
- **结果展示**：
  - **每店汇总**：每行为店铺，每列为各统计项输出的指标（列头形如“统计项名称-指标标签”），金额为 `¥x.xx`；“店铺”下拉只过滤显示，计算始终覆盖店铺分类下全部店铺。无结果时提示“暂无统计结果，请先采集数据后运行统计”。
  - **每个统计项的明细**：中文表头（店铺ID、店铺、订单数、订单销售额、退款笔数、退款金额、支出、销售额、净额）。
  - **异常**：每条异常显示文案、金额（如有）、处理状态与“已处理 / 已忽略 / 待处理”三个按钮。重跑统计后仍存在的异常保留人工处理状态；
    本次不再出现的异常标记为“已消除”并保留在列表中（按钮禁用）。选定“店铺”时，明细与异常只显示该店的行，以及与具体店铺无关的异常。

## 如何新增采集项与统计项

- **新增采集项**：在 `src/core/collection/items/<id>.ts` 实现 `CollectionItem`（`id`、`name`、`description`、`categoryHint`、
  `paramFields`、`paramsSchema`、`tableName`、`tableTitle`、`buildScript(ctx)`），在 `src/core/collection/items/index.ts` 的
  `BUILTIN_COLLECTION_ITEMS` 注册并补充单元测试；服务端复用同一注册表（`BUILTIN_COLLECTION_ITEMS`）做参数校验（`paramsSchema`）、
  `exportFields` 表头校验和动态表命名（`tableName` / `tableTitle`），因此无需在服务端重复登记采集项。
  - **`tableName` 必须使用中文表名规则**：以中文字符开头，后续仅允许中文字符或数字（`^[\u4e00-\u9fff][\u4e00-\u9fff0-9]*$`），
    UTF-8 不超过 63 字节，且不能与系统元数据表重名（如 `聚水潭订单明细`、`阿里巴巴订单明细`）。
  - 采集脚本仍在桌面端 `ego-browser nodejs` 中运行，使用 `createTaskSpace(taskSpaceName, { profileId: profileDirName })` 打开该账号环境，
    把采集结果写成行对象数组 JSON（或 `.xlsx`）保存到 `ctx.outDir`，结束前尽力 `task.finish({ keep: [] })`，
    通过 `__WB_RESULT__` 标记返回下载列表；运行器校验路径后上传到服务端，不需要在桌面端解析文件或建表。
  - 采集结果入库协议：`POST /api/raw-files`（multipart 表单，字段 `itemId`/`period`/`accountId`/`accountName`/`params` + 文件 `file` + `fileName`），
    服务端完成原始文件保存、哈希去重/版本切换、解析与动态表 `ALTER/INSERT`，写入 `原始文件`、`采集数据表`、`采集数据表列` 与对应中文动态表。
  - 脚本输出协议外的其他 stdout/stderr 内容只作日志，不会入库；`downloads` 路径超出 `ctx.outDir` 或文件不存在按失败处理。
  - 新增采集项后数据管理会自动通过服务端 `POST /api/data/datasets` 显示新数据表；后续统计项可直接查询这些中文动态表。
- **新增统计项**：在 `src/core/statistics/items/<id>.ts` 实现 `StatItem`（`id`、`name`、`description`、`paramFields`、`paramsSchema`、`run(ctx, params)`），
  在 `src/core/statistics/items/index.ts` 的 `BUILTIN_STAT_ITEMS` 注册；统计项的 `run` 在服务端执行，`ctx.db` 是 `PgDb`/`StatQueryable`
  （异步查询 PostgreSQL，`$1` 占位符，动态标识符需双引号转义），`ctx.period` 为统计账期，`ctx.stores` 为桌面端传入的本机店铺账号；
  结果结构与异常类型保持 `StatResult` 不变。测试使用 PostgreSQL 测试库（`createTestPgDb`），桌面端本地持久化逻辑无需修改。

## 旧 SQLite 采集业务数据导入

升级到服务端架构后，旧电脑本机 `data.db` 中的动态业务数据可以通过一次性脚本导入 PostgreSQL（**只导入采集业务数据**）：

```powershell
npm run import:sqlite -- --sqlite "C:\Users\me\AppData\Roaming\taobao-workbench\data.db" `
  --raw-dir "C:\Users\me\AppData\Roaming\taobao-workbench\raw" `
  --database-url "postgres://workbench:workbench@localhost:5433/workbench" `
  --data-dir "D:\wb-server-data"
```

- 导入内容：
  - `raw_files` → `原始文件`（`所属名称` 按本机 `accounts` 名称补齐；原始文件按
    `--raw-dir/<账期>/<来源>/<owner_type>-<owner_id>/<旧路径文件名>` 找到并复制到 `--data-dir/raw/<账期>/<来源>/account-<owner_id>/<文件名>`）；
  - `collection_item_tables` 及其动态表 → 中文动态表：`jst_orders_data` → `聚水潭订单明细`、`alibaba_orders_data` → `阿里巴巴订单明细`，
    通过服务端 `writeCollectionRows` 重建元数据与中文表/列（非中文表头如 `SKU` 映射为 `列1` 并在 `采集数据表列` 保留原始表头）。
- 不导入：账号/分类/关联、EGO 配置、采集绑定、采集批次与运行记录、统计绑定与运行结果/异常、旧固定表 `jst_orders` / `jst_refunds`——这些继续保留在各自本机 SQLite。
- 安全保护：目标数据库的 `原始文件` / `采集数据表` / 动态表已有业务数据时拒绝导入（`目标数据库已有业务数据，拒绝导入`）；旧记录中的 `账期`/`来源`/`所属编号`/`所属类型` 不合法（含路径分隔符、`..` 等路径穿越）或原始文件缺失时，在复制与写入前报错
  （如 `原始文件不存在：…`、`Invalid ownerId …`），不写入 `原始文件` 行、不留下复制文件；导入过程（原始文件登记与全部动态表写入）在同一事务中，任何一步失败会回滚数据库并清理已复制文件。导入前请先备份两边数据；导入完成后在桌面端登录页确认服务端地址并重新登录，历史本机采集/统计记录仍可查看。

## 口径说明

当前唯一统计项 `store-sales-expense`（每店月度销售额与支出）改为读取 `聚水潭订单明细` 后的默认口径（销售额默认 `卖家实收`、支出默认留空、订单数按 `内部订单号` 去重、
店铺名去首尾空格后精确匹配）仍需用真实聚水潭样本核对。详细口径、待确认事项与调整方法见：

- `src/core/statistics/items/README.md`

拿到真实样本确认口径后，按该文件“待确认事项与如何调整”一节修改实现并同步更新 `storeSalesExpense.test.ts`。

## 尚未实现

- **聚水潭售后采集**：当前只提供订单明细采集项，售后明细采集项未提供，统计也不再做售后退款扣减与孤立退款异常（后续如有需要按同样的脚本方式新增售后采集项后再扩展）。
- **支付宝 / 采购相关**：支付宝账单（店铺支付宝月度账单、采购支付宝流水）的采集项、对应数据表与统计项（含采购核对）；1688 买家订单已由上方 `alibaba-orders` 采集项覆盖；
  跨店铺的统计项也尚未提供。
- **定时采集**：目前只能在采集管理页手动点击某个功能的“采集”。
- **Excel 导出**：月度对账工作簿导出尚未提供。
- **服务端精细权限与部署自动化**：当前所有登录用户共享业务数据读写权限，未区分角色；未提供服务端 Docker 镜像/系统服务(Windows Service/systemd)一键部署脚本。
- 界面层面还缺：修改环境根目录、设置页、采集任务取消按钮、安装包打包脚本
  （`electron-builder` 已在依赖中，但 `package.json` 尚无打包命令）。

## 人工验收清单

自动化验证（可随时重复）：

```bash
npm run db:up     # 先启动 PostgreSQL 16（5433）
npm test          # 全部单元测试通过（含 PG 测试）
npm run typecheck # 0 错误
npm run build     # 退出码 0
```

以下项目依赖本机桌面、服务端、EGO 与真实数据，需要人工确认（未自动化，**均未勾选**；请在具备条件时逐项验证并勾选）：

- [ ] 启动 PostgreSQL 与服务端后，桌面端首次启动显示登录页；错误地址/密码有错误提示；正确登录进入主界面，侧栏底部显示当前用户与“退出登录”；退出后回到登录页，重启应用需重新连接或自动恢复有效会话。
- [ ] `npm run dev` 启动后出现应用窗口，标题为“淘宝对账工作台”，控制台无报错；左侧导航四项可切换，各页无报错。
- [ ] 侧栏底部“环境根目录”显示默认路径（`%LOCALAPPDATA%\Citro Labs\ego lite\User Data`）。
- [ ] 账号管理：内置分类、自建分类增删、账号新增/编辑/打开环境/刷新登录状态与旧版一致；删除账号时若服务端已有该账号的 `原始文件` 数据，会被拒绝并提示“账号已有采集数据，不能删除”。
- [ ] 采集管理：为“聚水潭-订单明细”选择分类“聚水潭”、勾选或留空账号并保存；用账号“二组”的 EGO profile 自动取数，运行成功后本机“采集记录”显示行数与日志（含 `数据表 聚水潭订单明细 写入 N 行（M 个字段）`）；
      PostgreSQL 的 `原始文件`、`聚水潭订单明细`、`采集数据表`/`采集数据表列` 出现对应数据，服务端 `WB_DATA_DIR/raw/...` 有原始文件。
- [ ] 采集管理：未配置分类就点“采集”时提示“请先配置账号分类”；登录失效时返回“需重新登录”并出现“打开环境登录”和“重试”；未登录时采集运行失败信息包含“未登录”。
- [ ] 数据管理：数据表列表、账期/关键词查询、分页读取服务端动态表；原始报表列出服务端文件，“在文件夹中显示”能把当前版本下载到本机 `raw-cache` 并定位；“采集记录”可回看本机历史批次明细。
- [ ] 财务统计：选择店铺分类并保存列映射参数；运行统计后每店汇总、明细与异常正确显示（异常为未知店铺与金额格式错误，退款笔数/退款金额为 0）；
      修改 `storeColumn` 等参数或删除服务端列后重跑，失败运行有明确缺列提示；异常处理状态与重跑消除逻辑保持。
- [ ] 用真实聚水潭样本核对 `store-sales-expense` 新口径（`src/core/statistics/items/README.md` 中的待确认事项）。
- [ ] 服务端运维：`GET /api/health` 返回 `{ "ok": true, ... }`；`npm run server:user -- ...` 可创建/停用/重置密码/重命名用户；按“服务端部署与运维”执行 `pg_dump` + `raw/` 备份并能在测试环境恢复。
- [ ] 导入脚本：在备份副本上运行 `npm run import:sqlite -- ...`，核对 `原始文件` 与 `聚水潭订单明细`/`阿里巴巴订单明细` 数据；对已有业务数据的目标库再次运行被拒绝；缺失原始文件时提示 `原始文件不存在`。
