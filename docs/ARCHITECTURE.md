# 幸运大转盘 · 技术架构与开发文档

本文档面向开发者，说明「幸运大转盘」PWA 的模块划分、数据模型、核心算法原理、离线缓存机制及常见二次开发扩展方式。

---

## 1. 系统架构与模块依赖

应用采用**零第三方依赖的原生 ES Modules（ESM）架构**，所有渲染、音频与粒子均由浏览器内置 API（Canvas 2D、Web Audio API、Cache Storage、localStorage）驱动，无打包构建链路，便于快速修改与长期维护。

```mermaid
flowchart TD
    HTML["index.html + styles.css"] --> APP["js/app.js (主控制器)"]
    APP --> I18N["js/i18n.js (12 语言字典 & 插值)"]
    APP --> PRESETS["js/presets.js (数据结构 & 场景模板)"]
    PRESETS --> I18N
    APP --> WHEEL["js/wheel.js (Canvas 轮盘 & 物理动画)"]
    APP --> AUDIO["js/audio.js (Web Audio 合成音效)"]
    APP --> CONFETTI["js/confetti.js (Canvas 礼花粒子)"]
    HTML --> SW["sw.js (PWA 离线缓存)"]
    HTML --> MANIFEST["manifest.webmanifest"]
```

### 各模块职责一览

| 文件 | 核心职责 |
| --- | --- |
| [index.html](../index.html) | 语义化页面结构、PWA/iOS 全屏元标签、`data-i18n*` 声明式多语言挂载点 |
| [styles.css](../styles.css) | 庆典红金视觉变量（CSS Custom Properties）、毛玻璃面板及平板横竖屏/安全区适配 |
| [js/app.js](../js/app.js) | 状态加载与清洗、权重抽奖编排、DOM 事件委托、导入导出及 Service Worker 注册 |
| [js/wheel.js](../js/wheel.js) | 高 DPI Canvas 渲染、精确落点角度计算、4.6 次幂缓出曲线、阻尼弹簧指针与跑马灯珠 |
| [js/i18n.js](../js/i18n.js) | 12 种语言 UI 字典、本地化模板文本、`navigator.language` 探测与占位符插值 |
| [js/presets.js](../js/presets.js) | `Prize` / `AppState` 结构定义、三套内置场景模板、语言切换时未自定义文案智能翻译 |
| [js/audio.js](../js/audio.js) | 纯程序合成拨片声、起步音、庆典号角和弦与参与奖提示音（兼容 iOS 自动播放解锁） |
| [js/confetti.js](../js/confetti.js) | 三发射点礼花粒子系统（重力 + 空气阻力 + 余弦伪 3D 翻转） |
| [sw.js](../sw.js) | PWA 预缓存与 Network-First 离线降级策略 |
| [server.mjs](../server.mjs) | 零依赖 HTTP 静态文件服务器，支持目录穿越防护与局域网 IP 自动探测 |

---

## 2. 数据模型与持久化

应用状态以单个 JSON 对象保存在 `localStorage['lucky_wheel_festive_v1']` 中，同时也是「导出/导入配置文件（JSON）」的标准格式。

### `AppState` 结构

```json
{
  "language": "zh-CN",
  "title": "幸运大转盘",
  "subtitle": "庆典盛大抽奖 · 好运连连",
  "soundEnabled": true,
  "spinDuration": 5800,
  "outOfStockMode": "dim",
  "showProbabilityOnMain": false,
  "celebrationEnabled": true,
  "adminUsername": "admin",
  "adminPassword": "1234",
  "prizes": [
    {
      "id": "p_abc123",
      "name": "特等奖 · iPad",
      "emoji": "🏆",
      "color": "#D92038",
      "weight": 2,
      "totalStock": 1,
      "stock": 1,
      "unlimited": false,
      "isConsolation": false
    }
  ],
  "history": [
    {
      "id": "p_xyz789",
      "prizeId": "p_abc123",
      "prizeName": "特等奖 · iPad",
      "emoji": "🏆",
      "isConsolation": false,
      "time": "12/22 14:05:10"
    }
  ]
}
```

### 字段边界与容错规则（见 `loadState()`）
- `weight`：强制非负数值；若所有可中奖项权重之和为 `0`，自动降级为等概率随机，避免除零异常。
- `stock` / `totalStock`：若用户输入剩余库存大于总库存，自动抬升 `totalStock`；反之调小 `totalStock` 时自动钳制 `stock`。
- `history`：倒序存储（最新在前），上限 500 条以防 `localStorage` 溢出。
- 旋转期间锁定抽奖按钮、设置入口与补满库存按钮，且在停稳后再扣减库存，防止动画中途刷新导致库存误扣。
- **权限隔离**：管理员登录状态保存在 `sessionStorage['lucky_wheel_admin_session_v1']`（页面关闭自动登出），通过 `body.is-admin` 控制 `.admin-only`（设置按钮、退出按钮、奖品池与中奖记录侧边栏）与 `.guest-only`（管理员登录按钮）显隐；未登录时单栏居中放大转盘并隐藏库存细节。

---

## 3. 核心算法详解

### 3.1 库存过滤与加权随机抽奖

1. **过滤可中集合**：筛选满足 `prize.unlimited || prize.stock > 0` 的奖项集合 $E$。
2. **实时概率计算**：
   $$P(i) = \begin{cases} 0, & i \notin E \\ \frac{w_i}{\sum_{j \in E} w_j} \times 100\%, & \sum_{j \in E} w_j > 0 \\ \frac{100\%}{|E|}, & \sum_{j \in E} w_j = 0 \end{cases}$$
3. **轮盘赌抽样**：生成随机数 $r \in [0, \sum_{j \in E} w_j)$，按顺序累加权重直至命中目标奖项，保证与配置概率严格一致。

### 3.2 轮盘几何坐标系与精确落点公式

见 [js/wheel.js](../js/wheel.js)：
- 顶部固定指针位于 12 点钟方向，弧度 $\theta_{\text{ptr}} = -\frac{\pi}{2}$。
- 设当前轮盘可见扇区数为 $N$，单扇区弧度 $\alpha = \frac{2\pi}{N}$。第 $i$ 个扇区在转盘旋转角为 $R$ 时占据区间 $[R + i\alpha,\; R + (i+1)\alpha]$。
- 为使指针最终精准落在目标扇区 $i$ 的内部安全区（避开两侧 16% 边界，取随机偏移 $u \in [0.16, 0.84]$），目标旋转角需满足：
  $$R_{\text{final}} + (i + u)\alpha \equiv \theta_{\text{ptr}} \pmod{2\pi}$$
- 因此目标余角为：
  $$\theta_{\text{target}} = \operatorname{norm}\!\big(\theta_{\text{ptr}} - (i + u)\alpha\big)$$
- 顺时针净增量叠加 $K \in \{7, 8, 10\}$ 整圈：
  $$\Delta R = K \cdot 2\pi + \operatorname{norm}\!\big(\theta_{\text{target}} - \operatorname{norm}(R_{\text{start}})\big)$$
- 动画插值使用 4.6 次幂缓出函数 $f(t) = 1 - (1 - t)^{4.6}$，营造起步明快、尾段缓慢爬行的开奖张力。

### 3.3 顶部指针阻尼弹簧物理模型

每一帧检测当前指针下方扇区索引是否变化：
- 当钉柱划过指针时，依据瞬时角速度将指针向左拨偏 `pointerAngle ∈ [-0.52, -0.22]` 弧度，并触发 `sound.playTick(velFactor)`；
- 常驻渲染循环按二阶欠阻尼弹簧方程更新指针角位移：
  $$a = -k \cdot \theta - c \cdot v \quad (k = 210,\; c = 14)$$
  使指针产生拟真的金属回弹微颤。

### 3.4 零依赖 Web Audio 合成音效

见 [js/audio.js](../js/audio.js)：
- **拨片声（`playTick`）**：三角波振荡器在 36ms 内从 `720–1100 Hz` 指数下扫至 `190 Hz`，叠加快速起音/衰减包络。
- **中奖号角（`playWin`）**：依次叠加 C5 → E5 → G5 → C6 琶音与和声层，尾音加入 E6 三角波高音闪耀。
- **自动播放解锁**：`ensureContext()` 仅在用户点击触发时创建/恢复 `AudioContext`，完全符合 iPadOS Safari 安全策略。

---

## 4. PWA 离线缓存策略

- **预缓存清单**：[sw.js](../sw.js) 在 `install` 阶段预缓存全部 13 个核心静态资源（HTML/CSS/JS/Manifest/PNG 图标）。
- **请求策略（Network-First）**：在线时优先从网络获取最新资源并刷新本地缓存；断网或超时自动回退至 Cache Storage，确保离线打开依然秒开。
- **版本升级**：新增或重命名任何静态文件后，务必将其加入 `sw.js` 的 `ASSETS` 数组，并递增 `CACHE_NAME`（如 `lucky-wheel-festive-v3`），客户端激活新 Worker 时会自动清理旧缓存。

---

## 5. 二次开发与扩展指南

### 5.1 添加一门新语言（例如意大利语 `it`）
1. 打开 [js/i18n.js](../js/i18n.js)，在 `LANGUAGES` 数组中追加 `{ code: 'it', label: 'Italiano', short: 'IT' }`。
2. 在 `TRANSLATIONS` 中复制 `'en'` 或 `'zh-CN'` 块并翻译全部键值为 `'it'`。
3. 在 `LOCALIZED_PRESETS` 中新增 `'it'` 的 `gala`、`mall`、`party` 标题、副标题及 6 个奖品名。
4. 在 `detectDefaultLanguage()` 中补充 `if (nav.startsWith('it')) return 'it';`。
5. 运行验证命令确认 0 遗漏键：
   ```bash
   node --check js/i18n.js
   ```

### 5.2 新增一套场景模板
1. 在 [js/presets.js](../js/presets.js) 的 `PRESET_TEMPLATES` 中新增模板键与奖品骨架。
2. 在 [js/i18n.js](../js/i18n.js) 的 `LOCALIZED_PRESETS` 和 `TRANSLATIONS` 中补充对应语言的名称与简介。
3. 在 [index.html](../index.html) 的 `.preset-grid` 中添加对应 `<button class="preset-card" data-preset="yourKey">`。

### 5.3 自定义视觉主题色
- 页面主配色集中在 [styles.css](../styles.css) 顶部的 `:root` 变量（`--bg-deep`、`--bg-crimson`、`--gold-main`、`--glass-bg` 等）。
- 新增奖项时的循环扇区色板位于 [js/presets.js](../js/presets.js) 的 `FESTIVE_PALETTE`。

### 5.4 打包为原生 Android APK / iPad IPA（可选）
本项目完全兼容 **Capacitor**。如需离线分发 `.apk` 或上架 App Store：
```bash
npm init -y
npm install @capacitor/core @capacitor/cli @capacitor/android @capacitor/ios
npx cap init "Lucky Wheel" "com.example.luckywheel" --web-dir "."
npx cap add android
npx cap add ios
npx cap copy
```
随后使用 Android Studio 构建 `.apk` 或使用 Xcode 部署至 iPad 即可。
