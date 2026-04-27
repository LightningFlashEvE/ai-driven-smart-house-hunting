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
AMAP_WEB_KEY=你的高德Web服务Key
```

若未配置会使用项目内默认值（仅建议本地开发使用）。

## 技术栈

- Node.js + Express
- SQLite（better-sqlite3）
- Leaflet + AMap
- MiniMax（OpenAI 兼容接口）
- Playwright / Cheerio（网页文本提取）
