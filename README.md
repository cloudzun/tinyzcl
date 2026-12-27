# TinyZCL · 微缩中春路通勤公交沙盘

> 上海市闵行区中春路（名仕世家花苑 / 申北路 566 弄 → 上海市七宝中学附属鑫都实验中学 / 联农路 626 号）2D 微缩通勤公交实时仿真与决策沙盘。

## 功能概览

- **L1 真实路网与时刻信号仿真**：基于 OpenStreetMap 中春路走廊真实线型、公交站点、社区与学校地标、7 处中春路信号灯相位、发车间隔与天气系数推算车辆运行。
- **核心通勤比选**：实时对比 **闵行21路**、**闵行21路B线** 与 **747路**（含申北路–春光路–金都路东侧绕环）在 `中春路申北路 → 中春路联农路` 的候车、在途与门到校 ETA，结合目标到校时间判断准点情况，并给出骑行/步行对照。
- **L2 随申行 / 上海公共数据开放平台实时接入**：支持通过 BFF / Cloudflare Worker 代理 `data.sh.gov.cn` 31 字段“公交实时信息”接口，实时校对车牌、站距、舒适度与无障碍信息；无密钥时平滑运行 L1 推算，也支持手动注入实时校时。
- **双视角与天色天气**：支持纵向（正北朝上）与横向（中春路横穿宽屏）切换、昼/暮/夜自动色调及 Open-Meteo 天气雨雾效果。

---

## 快速开始 (Quick Start)

```bash
npm install
npm run dev
```

常用交互快捷键：
- `Space`：暂停 / 继续仿真
- `O`：切换纵向 / 横向视图
- `R`：重置全景视角
- `Esc`：关闭弹窗或取消车辆选中

---

## L1 OSM 路网与线网管线

项目内置已预处理的 `data/corridor-osm.json` 与 `data/corridor-schedule.json`。如需从 Overpass API 重新拉取并生成走廊几何数据：

```bash
npm run fetch:osm
```

该脚本会输出走廊公交线路、道路、建筑、水系、绿地与起终点地标至 `data/corridor-osm.json`。

---

## L2 实时公交 BFF / Worker 配置 (`data.sh.gov.cn`)

为避免在浏览器端暴露凭证，`SH_DATA_TOKEN` 仅在服务端（Vite 开发代理或 Cloudflare Worker `worker/index.ts`）读取，前端只请求同源接口：
- `GET /api/live/health` — 检测服务端是否已配置 `SH_DATA_TOKEN` 与 `SH_DATA_API_URL`
- `GET /api/live/bus?line=...&stop=...&dir=...` — 拉取并标准化上海公共数据开放平台 31 字段实时公交响应（含车距、预计到站分钟、剩余站数、车牌号、舒适度、无障碍标识及 `scheduleMsg`）
- `GET /api/weather` — 获取 Open-Meteo 实时天气

### 本地开发配置

复制 `.env.example` 为 `.env.local`（切勿提交 `.env.local`）：

```env
SH_DATA_TOKEN=your_server_side_token
SH_DATA_API_URL=https://data.sh.gov.cn/...
SH_DATA_METHOD=POST
SH_DATA_AUTH_HEADER=token
SH_DATA_EXTRA_PARAMS=
```

---

## Cloudflare Workers 部署

项目已配置 `wrangler.jsonc`（静态资源 `./dist` + `/api/*` Worker 优先路由 `worker/index.ts`）。

1. 设置生产环境变量与密钥（不会写入代码库）：
   ```bash
   npx wrangler secret put SH_DATA_TOKEN
   npx wrangler secret put SH_DATA_API_URL
   ```
   可选：`SH_DATA_METHOD`、`SH_DATA_AUTH_HEADER`、`SH_DATA_EXTRA_PARAMS`。

2. 本地预览或部署上线：
   ```bash
   npm run typecheck:worker
   npm run dev:cf
   npm run deploy:cf
   ```

---

## 数据署名与声明

- 地理路网与地标：© OpenStreetMap contributors (ODbL)
- 天气数据：Open-Meteo (CC-BY 4.0)
- 本项目为示意仿真作品，非导航用途。
