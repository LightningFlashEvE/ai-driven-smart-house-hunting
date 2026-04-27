# 环境安装文档

本文档用于在本地完整安装并运行 `AI驱动的智能看房` 项目。

## 1. 前置要求

- 操作系统：Windows / macOS / Linux（推荐 Windows 10+）
- Node.js：`>= 20`（推荐 `22 LTS`）
- npm：随 Node.js 一起安装
- 网络：可访问以下服务
  - MiniMax 接口（用于 AI 分析/解析）
  - 高德地图 JS API 与 Web 服务 API（用于地图与地理解析）

## 2. 安装 Node.js

如果尚未安装 Node.js：

1. 打开 [Node.js 官网](https://nodejs.org/)
2. 下载并安装 LTS 版本（建议 22.x）
3. 安装完成后在终端验证：

```bash
node -v
npm -v
```

## 3. 获取项目代码

如果你已在本地有项目，可跳过本节。

```bash
git clone https://github.com/LightningFlashEvE/ai-driven-smart-house-hunting.git
cd ai-driven-smart-house-hunting
```

## 4. 安装项目依赖

在项目根目录执行：

```bash
npm install
```

## 5. 配置环境变量

在项目根目录创建 `.env` 文件（若已存在则编辑）：

```env
PORT=3000

# MiniMax（AI）
MINIMAX_API_KEY=你的MiniMaxKey
MINIMAX_MODEL=MiniMax-M2.7-highspeed
MINIMAX_BASE_URL=https://api.minimaxi.com/v1

# 高德（服务端地址解析）
AMAP_WEB_KEY=你的高德Web服务Key
```

说明：

- `MINIMAX_API_KEY` 必填，否则 AI 功能不可用。
- `AMAP_WEB_KEY` 建议配置，提升位置解析准确性。
- 前端“设置”页可在线更新 AI 参数，保存后优先使用设置值。

## 6. 启动项目

开发模式（推荐）：

```bash
npm run dev
```

生产模式：

```bash
npm start
```

启动成功后访问：

- [http://localhost:3000](http://localhost:3000)

## 7. 首次运行检查

启动后建议按以下顺序验证：

1. 页面能正常打开地图，不黑屏。
2. 进入“设置”页，确认 AI 参数可读取/保存。
3. 在“位置管理”中添加一个地址，确认可入库并在地图显示。
4. 添加房源并执行 AI 分析，确认有过程日志输出。

## 8. 常见问题排查

### 8.1 启动失败 / 端口占用

- 修改 `.env` 的 `PORT` 为其他端口（例如 `3001`）后重启。

### 8.2 `Failed to fetch`

- 确认后端服务正在运行。
- 确认访问地址与端口正确（默认 `http://localhost:3000`）。

### 8.3 位置解析慢或失败

- 检查 `AMAP_WEB_KEY` 是否可用。
- 补充更具体地址（区/街道/路号）。
- 查看服务端日志：`data/resolve-company.log`（含 `traceId`）。

### 8.4 AI 解析失败

- 检查 `MINIMAX_API_KEY`、`MINIMAX_BASE_URL`、`MINIMAX_MODEL`。
- 在设置页重新保存 AI 参数后重试。

## 9. 数据与安全说明

- 本地数据库：`data/rental.sqlite`
- AI 运行时设置：`data/ai-settings.json`（已加入 `.gitignore`）
- `.env` 含敏感信息，不要提交到 GitHub。

