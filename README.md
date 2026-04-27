# AI驱动的智能看房

一个以地图为核心的租房辅助系统：左侧展示侨城北周边地图与房源标记，右侧提供房源管理、位置管理和 AI 设置面板。

## 功能概览

- 地图主体展示（地铁线、高亮站点、通勤圈、房源可视化）
- 房源 AI 分析（支持链接抓取 + 手动文本，流式过程日志）
- 房源管理（筛选、排序、分页、状态更新、删除）
- 公司位置管理（AI 解析公司文本并落图）
- AI 设置页（可在线配置 `Base URL` / `API Key` / `Model`）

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

## 技术栈

- Node.js + Express
- SQLite（better-sqlite3）
- Leaflet + AMap
- MiniMax（OpenAI 兼容接口）
- Playwright / Cheerio（网页文本提取）
