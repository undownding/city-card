# City Card - 智能城市天气卡片生成器

City Card 根据 Cloudflare 提供的城市、时区和近似坐标生成当天的天气卡片。服务端先查询 Cloudflare R2 缓存，命中后直接返回图片地址。缓存未命中时，应用从 [Open-Meteo](https://open-meteo.com/en/docs) 获取当天的天气状况和最高、最低气温，再通过 Cloudflare AI Gateway 调用 [GPT Image 2.6 Sunburst](https://developers.openai.com/api/docs/models/gpt-image-2.6-sunburst)，将 1024 × 1024 的 WebP 图片写入 R2。

## 技术栈

- Next.js 16、React 19、TypeScript 和 Tailwind CSS 4
- Cloudflare Workers、OpenNext、AI Gateway 和 R2
- OpenAI Images API，模型 ID 为 `gpt-image-2.6-sunburst`

## 安装

使用 Node.js 22.19 或更高版本和 npm 安装锁定的依赖。

```bash
npm ci
```

### 配置服务

1. 在 Cloudflare 创建 `wrangler.jsonc` 中配置的两个 R2 桶。图片桶需要通过 `app/api/image/card.ts` 中的公开域名提供访问。
2. 在 Cloudflare 创建 `ai-gallery` 网关，并在网关中配置有模型访问权限的 OpenAI 默认密钥（BYOK）。也可以通过 Worker 密钥 `OPENAI_API_KEY` 显式传入 OpenAI 密钥，此时会优先使用该密钥。
3. 如果使用 Worker 密钥，本地把 `OPENAI_API_KEY="..."` 写入已被 Git 忽略的 `.dev.vars`，部署时运行 `npx wrangler secret put OPENAI_API_KEY`。请勿把密钥放在前端或提交到仓库。

天气查询使用 Open-Meteo 免费接口，向其发送 Cloudflare 提供的近似经纬度、时区和日期。免费接口仅供非商业使用，商业部署请按 [Open-Meteo 服务条款](https://open-meteo.com/en/terms) 选择相应的服务和端点。

### 本地开发

```bash
npm run dev
```

访问 `http://localhost:3000` 查看应用。完整出图需要 Cloudflare 地理信息和服务绑定。本地测试使用模拟数据，无需密钥，也不会消耗出图额度。

### 测试与构建

```bash
npm test
npm run lint
npm run build
```

## 部署到 Cloudflare Workers

`wrangler.jsonc` 中的 `placement.region` 设为 `aws:us-west-2`（美国西部，俄勒冈州）。[Cloudflare Placement Hints](https://developers.cloudflare.com/workers/configuration/placement/) 会为整个 Worker 选择到该区域延迟较低的数据中心。该设置无法保证 AI Gateway 访问 OpenAI 时的出口地区。删除 `placement` 字段即可恢复默认调度。

```bash
# 本地预览 Worker
npm run preview

# 正式部署
npm run deploy
```

## 项目截图

### 主界面
![主界面截图](example/project.png)

### 天气卡片示例
![北京天气卡片](example/beijing.png)
![上海天气卡片](example/shanghai.png)

## API 文档

### 获取天气卡片

`GET /api/image` 无需查询参数。服务端使用 Cloudflare 请求中的城市和当地日期，在 R2 中按 `YYYY-MM/DD/城市名.webp` 查找图片。刷新页面会复用已缓存的卡片。

```bash
curl "http://localhost:3000/api/image"
```

请求成功时返回 HTTP 200。

```json
{
  "imageUrl": "https://card-r2.undownding.dev/2026-12/14/beijing.webp",
  "city": "Beijing"
}
```

无法获取城市时返回 HTTP 400。缓存未命中且缺少坐标，或天气查询、绘图、存储失败时返回 HTTP 500。

### 反向地理编码

**接口**：`GET /api/reverse-geocode?lat=<纬度>&lon=<经度>`

**参数**：
- `lat`：纬度（必填），范围：-90 到 90
- `lon`：经度（必填），范围：-180 到 180

**成功响应**：
```json
{
  "address": {
    "city": "北京",
    "town": null,
    "village": null,
    "country": "中国",
    "country_code": "cn",
    "postcode": "100000",
    "state": "北京市"
  }
}
```

**错误响应**：
```json
{
  "error": "lat and lon parameters are required"
}
```

**状态码**：
- 200：成功
- 400：参数缺失或无效
- 500：服务器内部错误
- 502：第三方 API 服务错误

**示例**：
```bash
curl "http://localhost:3000/api/reverse-geocode?lat=39.9042&lon=116.4074"
```

## 项目结构

```
├── app/
│   ├── api/
│   │   ├── image/
│   │   │   ├── card.ts       # 天气查询、出图和 R2 缓存
│   │   │   └── route.ts      # 生成天气卡片 API
│   │   └── reverse-geocode/
│   │       └── route.ts      # 反向地理编码 API
│   ├── layout.tsx            # 根布局
│   ├── page.tsx              # 主页面
│   └── globals.css           # 全局样式
├── public/                   # 静态资源
├── .dev.vars                 # 本地开发环境变量
├── next.config.ts            # Next.js 配置
├── open-next.config.ts       # OpenNext 配置
├── postcss.config.js         # Tailwind CSS 插件
├── wrangler.jsonc           # Cloudflare Wrangler 配置
└── package.json              # 项目依赖
```

## 故障排除

- 绘图失败时，Worker 日志会记录上游 HTTP 状态码、错误码和可用的 `gatewayLogId`，可在 `ai-gallery` 中查找对应记录。`placement` 取自请求的 `cf-placement` 头，仅用于核对 Worker 运行位置。若出现 `unsupported_country_region_territory`，请先确认服务和访问所在地符合 [OpenAI 支持范围](https://help.openai.com/en/articles/7947663-chatgpt-and-openai-api-supported-countries-and-territories)。
- 缺少位置信息时，检查 Cloudflare 请求是否包含 `city`、`latitude` 和 `longitude`。没有 `timezone` 时应用使用 UTC。
- 无法生成卡片时，查看 Worker 日志，检查天气接口、网关名称、OpenAI 密钥和模型访问权限。
- 图片无法显示时，检查 `WEATHER_CARDS_R2_BUCKET` 绑定以及图片桶的公开域名。
- 修改 `wrangler.jsonc` 绑定后，运行 `npm run cf-typegen` 重新生成类型声明。

## 贡献指南

### 提交规范

请遵循以下提交消息格式：

```
type(scope): description

body (optional)

footer (optional)
```

**类型（type）**：
- feat：新功能
- fix：修复 bug
- docs：文档更新
- style：代码格式调整（不影响功能）
- refactor：代码重构
- test：测试相关
- chore：构建过程或辅助工具的变动

**范围（scope）**：
- api：API 路由
- ui：用户界面
- config：配置文件
- deps：依赖更新

**示例**：
```
feat(api): 添加天气卡片缓存机制

添加 Redis 缓存支持，提高天气卡片获取速度

Closes #123
```

### 开发流程

1. Fork 仓库
2. 创建特性分支：`git checkout -b feat/your-feature`
3. 提交更改：`git commit -m "feat: 添加新功能"`
4. 推送到分支：`git push origin feat/your-feature`
5. 创建 Pull Request

### 代码规范

- 使用 TypeScript 进行开发
- 遵循 ESLint 规则
- 使用 Prettier 格式化代码
- 保持代码简洁和可读性
- 为关键函数添加类型注解

## 许可证

MIT License

## 联系方式

如有问题或建议，请通过以下方式联系：

- 邮箱：support@city-card.local
- GitHub：[github.com/undownding/city-card](https://github.com/undownding/city-card)

## 更新日志

### 未发布

- 升级 Next.js、React、OpenNext、Tailwind CSS 和开发工具链
- 使用 Open-Meteo 获取天气，使用 GPT Image 2.6 Sunburst 生成天气卡片

### v0.1.0 (2026-02-27)

- 初始版本发布
- 支持自动定位和城市识别
- 集成 Google AI Studio 图像生成
- 使用 Cloudflare R2 存储天气卡片
