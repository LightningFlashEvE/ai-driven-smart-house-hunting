# AI驱动的智能看房

一个以地图为核心的租房辅助系统：左侧展示地图主体与房源可视化，右侧提供房源管理、位置管理和设置面板。

## 功能概览

- 地图主体展示（多位置通勤圈、地铁线高亮、房源可视化）
- 房源 AI 分析（支持链接抓取 + 手动文本，过程流式日志）
- 房源管理（筛选、排序、分页、状态更新、删除）
- 位置管理（高德优先解析，失败回退 AI，再失败网页检索兜底）
- 地铁线设置（全量线路勾选、勾选即生效、AI 推荐勾选）
- 添加位置后自动触发地铁线 AI 推荐并应用
- AI 设置页（在线配置 `Base URL` / `API Key` / `Model`，密钥不明文回显）

## 页面截图

![首页截图](docs/screenshot-home.png)

## 快速开始

```bash
npm install
npm run dev
```

服务启动后访问：`http://localhost:3000`

## 环境变量（可选默认值）

在项目根目录创建 `.env`：

```env
PORT=3000
MINIMAX_API_KEY=your_api_key
MINIMAX_MODEL=MiniMax-M2.7-highspeed
MINIMAX_BASE_URL=https://api.minimaxi.com/v1
```

说明：如果你在页面“设置”中保存了 AI 参数，会优先使用页面设置值。

可选高德配置（后端地址解析）：

```env
AMAP_WEB_KEY=你的高德 Web 服务 Key
AMAP_JS_KEY=你的高德 JS API Key
AMAP_SECURITY_JS_CODE=你的高德安全密钥
```

说明：

- `AMAP_WEB_KEY` 用于后端地址解析接口
- `AMAP_JS_KEY` 和 `AMAP_SECURITY_JS_CODE` 用于前端地图页的地铁高亮和地理编码
- 现在不再内置默认高德密钥，部署时需要显式配置

## Docker 部署

当前 Docker 部署不依赖 `playwright` 运行时，直接使用普通 Node 镜像即可。

### 1. 准备环境变量

复制一份环境变量模板：

```bash
cp .env.example .env
```

然后按你的服务器配置填写 `.env`。

### 2. 构建并启动

```bash
docker compose up -d --build
```

如果你的服务器没有安装新版 `docker compose` 子命令，也可以使用旧版：

```bash
docker-compose up -d --build
```

启动后访问：

- [http://localhost:3000](http://localhost:3000)

### 3. 数据持久化

- SQLite 数据库保存在容器内 `/app/data`
- `compose.yaml` 已将宿主机 `./data` 挂载到容器 `/app/data`
- 重建容器不会丢失数据库和 AI 设置

### 4. 常用命令

查看日志：

```bash
docker compose logs -f
```

停止服务：

```bash
docker compose down
```

重新构建：

```bash
docker compose up -d --build
```

首次部署建议放行服务器的 `3000` 端口，或者把 `compose.yaml` 里的左侧端口改成你服务器实际对外开放的端口。

## 技术栈

- Node.js + Express
- SQLite（better-sqlite3）
- Leaflet + AMap
- MiniMax（OpenAI 兼容接口）
- Cheerio / HTTP 抓取（网页文本提取）
