/**
 * @fileoverview 高 DPI 庆典幸运转盘 Canvas 渲染与物理动画控制器。
 *
 * 坐标系约定：
 * - 指针固定在正上方 12 点钟位置，对应 Canvas 弧度 `POINTER_ANGLE = -Math.PI / 2`；
 * - 扇区从 `rotation` 开始沿顺时针方向依次排列，第 `i` 个扇区覆盖
 *   `[rotation + i * sliceAngle, rotation + (i + 1) * sliceAngle]`；
 * - 每次抽奖先由外部权重引擎决定中奖索引 `targetIndex`，再由 `spinToIndex()` 精确计算
 *   顺时针目标角度，确保指针严格落入中奖扇区内部（安全区 `[16%, 84%]`，避免压线争议）。
 */

const TWO_PI = Math.PI * 2;
/** 顶部固定指针所在角度（12 点钟方向） */
const POINTER_ANGLE = -Math.PI / 2;

/**
 * 将任意弧度值规范化到 `[0, 2π)` 区间。
 * @param {number} rad
 * @returns {number}
 */
function normalizeAngle(rad) {
  return ((rad % TWO_PI) + TWO_PI) % TWO_PI;
}

/**
 * 计算十六进制颜色的感知亮度，判断是否为浅色背景（用于自动切换深色/浅色文字以保证对比度）。
 * @param {string} hex 如 `#F2B632`
 * @returns {boolean} 亮度大于 0.62 返回 true
 */
function isLightHex(hex) {
  const clean = (hex || '#D92038').replace('#', '');
  if (clean.length !== 6) return false;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.62;
}

export class LuckyWheel {
  /**
   * @param {HTMLCanvasElement} canvas 转盘主画布
   * @param {{ onTick?: (velocityFactor: number) => void }} [options] 回调配置（扇区钉柱经过指针时触发 `onTick`）
   */
  constructor(canvas, { onTick } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onTick = onTick || (() => {});

    /** @type {import('./presets.js').Prize[]} 当前渲染在轮盘上的扇区列表 */
    this.slices = [];
    /** @type {number} 轮盘当前累计旋转弧度 */
    this.rotation = 0;
    /** @type {boolean} 是否正处于旋转中 */
    this.isSpinning = false;
    /** @type {boolean} 是否处于中奖灯珠闪烁庆祝态 */
    this.celebrating = false;

    /** Canvas 内绘制的多语言本地化标签 */
    this.labels = {
      emptyText: '请添加奖项或补满库存',
      depletedText: '已抽完',
      fallbackName: '神秘奖品',
    };

    // 顶部指针拨片的二阶阻尼弹簧物理状态
    this.pointerAngle = 0;
    this.pointerVelocity = 0;
    this.lastSliceIndex = -1;

    // 持续环境动画计时（驱动跑马灯珠与指针回弹）
    this.time = 0;
    this.lastFrameTime = performance.now();

    this.resize();
    window.addEventListener('resize', () => this.resize());
    this.startLoop();
  }

  /**
   * 根据容器实际尺寸与高分屏 DPR 调整 Canvas 内部像素尺寸（最高 2.5x，兼顾 Retina 清晰度与性能）。
   */
  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const cssSize = Math.max(260, Math.min(rect.width || 600, rect.height || 600));
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.size = cssSize;
    this.canvas.width = Math.round(cssSize * dpr);
    this.canvas.height = Math.round(cssSize * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /**
   * 更新转盘扇区数据。
   * @param {import('./presets.js').Prize[]} slices
   */
  setSlices(slices) {
    this.slices = slices;
    this.lastSliceIndex = this.getActiveSliceIndex();
  }

  /**
   * 更新 Canvas 内部显示的本地化文本（切换语言时调用）。
   * @param {{ emptyText?: string, depletedText?: string, fallbackName?: string }} [labels={}]
   */
  setLabels(labels = {}) {
    this.labels = { ...this.labels, ...labels };
  }

  /**
   * 切换外圈跑马灯的庆祝闪烁状态。
   * @param {boolean} flag
   */
  setCelebrating(flag) {
    this.celebrating = Boolean(flag);
  }

  /**
   * 计算当前正上方指针指向的扇区索引。
   * @returns {number} 扇区索引；无扇区时返回 -1
   */
  getActiveSliceIndex() {
    const count = this.slices.length;
    if (!count) return -1;
    const sliceAngle = TWO_PI / count;
    const rel = normalizeAngle(POINTER_ANGLE - this.rotation);
    return Math.floor(rel / sliceAngle) % count;
  }

  /**
   * 执行一次顺时针缓动旋转，精确停在 `targetIndex` 对应扇区内部。
   *
   * 角度推导：
   * 需满足 `finalRotation + (targetIndex + landingOffset) * sliceAngle ≡ POINTER_ANGLE (mod 2π)`，
   * 故目标余角 `targetMod = normalizeAngle(POINTER_ANGLE - (targetIndex + landingOffset) * sliceAngle)`，
   * 再叠加 7~10 圈完整旋转圈数 `extraSpins * 2π` 以营造庆典悬念感。
   *
   * @param {number} targetIndex 中奖扇区索引
   * @param {number} [durationMs=5800] 旋转总耗时（毫秒）
   * @returns {Promise<void>} 旋转完全停止后 resolve
   */
  spinToIndex(targetIndex, durationMs = 5800) {
    return new Promise((resolve) => {
      const count = this.slices.length;
      if (this.isSpinning || count === 0 || targetIndex < 0 || targetIndex >= count) {
        resolve();
        return;
      }

      this.isSpinning = true;
      this.celebrating = false;

      const sliceAngle = TWO_PI / count;
      // 落点限定在扇区中间 68% 的安全区域内，避免指针停在分割线附近引起视觉误解
      const landingOffset = 0.16 + Math.random() * 0.68;
      const targetMod = normalizeAngle(POINTER_ANGLE - (targetIndex + landingOffset) * sliceAngle);
      const currentMod = normalizeAngle(this.rotation);
      const forwardDelta = normalizeAngle(targetMod - currentMod);
      const extraSpins = durationMs >= 7000 ? 10 : durationMs <= 4500 ? 7 : 8;

      const startRotation = this.rotation;
      const totalDelta = extraSpins * TWO_PI + forwardDelta;
      const startTime = performance.now();
      this.lastSliceIndex = this.getActiveSliceIndex();

      const step = (now) => {
        const elapsed = now - startTime;
        const t = Math.min(1, elapsed / durationMs);
        // 4.6 次幂缓出曲线：起步干脆、尾段缓慢爬行，增强开奖紧张感
        const eased = 1 - Math.pow(1 - t, 4.6);
        const prevRotation = this.rotation;
        this.rotation = startRotation + totalDelta * eased;

        // 监测扇区边界钉柱划过顶部指针：触发拨片偏转与咔哒音效
        const currentIdx = this.getActiveSliceIndex();
        if (currentIdx !== this.lastSliceIndex) {
          this.lastSliceIndex = currentIdx;
          const angularSpeed = Math.abs(this.rotation - prevRotation);
          const velFactor = Math.min(1, angularSpeed * 5);
          // 轮盘顺时针转过钉柱时，将指针向左侧拨偏，随后由主循环弹簧拉回
          this.pointerAngle = Math.max(-0.52, -0.22 - velFactor * 0.28);
          this.pointerVelocity = 0;
          this.onTick(velFactor);
        }

        if (t < 1) {
          requestAnimationFrame(step);
        } else {
          this.rotation = startRotation + totalDelta;
          this.isSpinning = false;
          this.celebrating = true;
          resolve();
        }
      };

      requestAnimationFrame(step);
    });
  }

  /**
   * 启动常驻渲染循环：持续更新外圈跑马灯节奏和顶部指针的阻尼弹簧物理状态。
   */
  startLoop() {
    const tick = (now) => {
      const dt = Math.min(0.05, (now - this.lastFrameTime) / 1000);
      this.lastFrameTime = now;
      this.time += dt;

      // 二阶欠阻尼弹簧方程：a = -k * x - c * v，使指针产生自然的回弹微颤
      const stiffness = 210;
      const damping = 14;
      const accel = -stiffness * this.pointerAngle - damping * this.pointerVelocity;
      this.pointerVelocity += accel * dt;
      this.pointerAngle += this.pointerVelocity * dt;
      if (Math.abs(this.pointerAngle) < 0.001 && Math.abs(this.pointerVelocity) < 0.001) {
        this.pointerAngle = 0;
        this.pointerVelocity = 0;
      }

      this.draw();
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  /**
   * 绘制完整一帧轮盘（外阴影 → 金属金圈 → 跑马灯珠 → 扇区与图文 → 边界钉柱 → 顶部指针）。
   */
  draw() {
    const ctx = this.ctx;
    const size = this.size;
    if (!size) return;

    ctx.clearRect(0, 0, size, size);

    const cx = size / 2;
    const cy = size * 0.51; // 中心略微下移 1%，为顶部指针留出呼吸空间
    const outerRadius = size * 0.455;
    const rimThickness = outerRadius * 0.095;
    const wheelRadius = outerRadius - rimThickness;

    // 1. 外圈立体投影
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, outerRadius, 0, TWO_PI);
    ctx.shadowColor = 'rgba(0, 0, 0, 0.62)';
    ctx.shadowBlur = size * 0.045;
    ctx.shadowOffsetY = size * 0.014;
    ctx.fillStyle = '#3b0812';
    ctx.fill();
    ctx.restore();

    // 2. 金属流金外框与酒红灯槽
    const bezelGrad = ctx.createLinearGradient(cx - outerRadius, cy - outerRadius, cx + outerRadius, cy + outerRadius);
    bezelGrad.addColorStop(0, '#fff4bf');
    bezelGrad.addColorStop(0.28, '#f5c348');
    bezelGrad.addColorStop(0.55, '#b87614');
    bezelGrad.addColorStop(0.82, '#f9d872');
    bezelGrad.addColorStop(1, '#8d5208');

    ctx.beginPath();
    ctx.arc(cx, cy, outerRadius, 0, TWO_PI);
    ctx.fillStyle = bezelGrad;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(cx, cy, outerRadius - rimThickness * 0.16, 0, TWO_PI);
    ctx.fillStyle = '#470914';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(cx, cy, wheelRadius + rimThickness * 0.16, 0, TWO_PI);
    ctx.fillStyle = bezelGrad;
    ctx.fill();

    // 3. 外圈 24 颗动态跑马灯珠（待机慢速巡航、旋转高速追逐、中奖齐闪）
    const bulbCount = 24;
    const bulbRingR = outerRadius - rimThickness * 0.5;
    const bulbR = Math.max(3.5, rimThickness * 0.2);
    const chaseSpeed = this.isSpinning ? 14 : this.celebrating ? 10 : 2.6;
    const phase = Math.floor(this.time * chaseSpeed);

    for (let i = 0; i < bulbCount; i++) {
      const a = (i / bulbCount) * TWO_PI - Math.PI / 2;
      const bx = cx + Math.cos(a) * bulbRingR;
      const by = cy + Math.sin(a) * bulbRingR;

      let lit = false;
      if (this.celebrating) {
        lit = phase % 2 === 0 || i % 2 === phase % 2;
      } else {
        lit = (i + phase) % 2 === 0;
      }

      ctx.save();
      ctx.beginPath();
      ctx.arc(bx, by, bulbR, 0, TWO_PI);
      if (lit) {
        ctx.shadowColor = '#ffe484';
        ctx.shadowBlur = bulbR * 2.6;
        ctx.fillStyle = '#fff9d6';
      } else {
        ctx.fillStyle = '#8b4c14';
      }
      ctx.fill();
      ctx.restore();
    }

    // 4. 可旋转奖品扇区盘面
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(this.rotation);

    const count = this.slices.length;
    if (count === 0) {
      // 无可展示奖项时的空态提示
      ctx.beginPath();
      ctx.arc(0, 0, wheelRadius, 0, TWO_PI);
      ctx.fillStyle = '#5e0e1e';
      ctx.fill();
      ctx.fillStyle = '#ffe9a6';
      ctx.font = `700 ${Math.round(wheelRadius * 0.1)}px -apple-system, "PingFang SC", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(this.labels.emptyText, 0, 0);
    } else {
      const sliceAngle = TWO_PI / count;

      for (let i = 0; i < count; i++) {
        const slice = this.slices[i];
        const startA = i * sliceAngle;
        const endA = startA + sliceAngle;
        const midA = startA + sliceAngle / 2;
        const isDepleted = !slice.unlimited && slice.stock <= 0;

        // 绘制扇形主体与径向纵深渐变
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, wheelRadius, startA, endA);
        ctx.closePath();

        const sliceGrad = ctx.createRadialGradient(0, 0, wheelRadius * 0.18, 0, 0, wheelRadius);
        const baseColor = isDepleted ? '#3f262b' : slice.color || '#D92038';
        sliceGrad.addColorStop(0, baseColor);
        sliceGrad.addColorStop(0.82, baseColor);
        sliceGrad.addColorStop(1, isDepleted ? '#2a181c' : '#26040a');
        ctx.fillStyle = sliceGrad;
        ctx.fill();

        // 中心高光与边缘微暗，增加舞台聚光灯质感
        const gloss = ctx.createRadialGradient(0, 0, wheelRadius * 0.25, 0, 0, wheelRadius);
        gloss.addColorStop(0, 'rgba(255, 255, 255, 0.16)');
        gloss.addColorStop(0.65, 'rgba(255, 255, 255, 0.03)');
        gloss.addColorStop(1, 'rgba(0, 0, 0, 0.18)');
        ctx.fillStyle = gloss;
        ctx.fill();

        // 金色扇区分隔线
        ctx.strokeStyle = 'rgba(255, 236, 170, 0.65)';
        ctx.lineWidth = Math.max(1.5, wheelRadius * 0.007);
        ctx.stroke();

        // 绘制扇区 Emoji 与奖品名称（沿半径方向排布）
        ctx.save();
        ctx.rotate(midA);

        const lightBg = !isDepleted && isLightHex(baseColor);
        const textColor = isDepleted
          ? 'rgba(255, 230, 210, 0.45)'
          : lightBg
          ? '#4a0b12'
          : '#fff9e6';

        // 外侧 Emoji 图标
        const emojiSize = Math.max(16, Math.min(34, wheelRadius * (count > 10 ? 0.1 : 0.135)));
        ctx.font = `${emojiSize}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(slice.emoji || '🎁', wheelRadius * 0.78, 0);

        // 内侧奖品标题（超宽时自动省略号截断）
        const maxLabelWidth = wheelRadius * 0.43;
        const fontSize = Math.max(11, Math.min(20, wheelRadius * (count > 10 ? 0.056 : 0.072)));
        ctx.font = `800 ${fontSize}px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;

        let label = slice.name || this.labels.fallbackName;
        while (ctx.measureText(label).width > maxLabelWidth && label.length > 2) {
          label = label.slice(0, -1);
        }
        if (label !== slice.name && label.length > 1) {
          label = label.slice(0, -1) + '…';
        }

        ctx.fillStyle = textColor;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        if (!lightBg && !isDepleted) {
          ctx.shadowColor = 'rgba(40, 0, 8, 0.55)';
          ctx.shadowBlur = 4;
        }
        ctx.fillText(label, wheelRadius * 0.64, isDepleted ? -fontSize * 0.42 : 0);

        // 已抽完奖项附加醒目角标
        if (isDepleted) {
          ctx.font = `700 ${Math.max(10, fontSize * 0.76)}px -apple-system, "PingFang SC", sans-serif`;
          ctx.fillStyle = '#ff9aa2';
          ctx.fillText(this.labels.depletedText, wheelRadius * 0.64, fontSize * 0.68);
        }

        ctx.restore();
      }

      // 5. 扇区边界金色金属钉柱
      const pegR = Math.max(3, wheelRadius * 0.017);
      for (let i = 0; i < count; i++) {
        const a = i * sliceAngle;
        const px = Math.cos(a) * (wheelRadius - pegR * 1.4);
        const py = Math.sin(a) * (wheelRadius - pegR * 1.4);
        ctx.beginPath();
        ctx.arc(px, py, pegR, 0, TWO_PI);
        ctx.fillStyle = '#fff3b8';
        ctx.fill();
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = '#8b5106';
        ctx.stroke();
      }
    }

    // 中心按钮后方的柔和金色托盘光环
    ctx.beginPath();
    ctx.arc(0, 0, wheelRadius * 0.25, 0, TWO_PI);
    ctx.fillStyle = 'rgba(243, 193, 75, 0.22)';
    ctx.fill();

    ctx.restore();

    // 6. 顶部物理弹簧金色指针
    this.drawPointer(ctx, cx, cy - outerRadius + rimThickness * 0.22, size * 0.088);
  }

  /**
   * 绘制 12 点钟方向的金属金指针与红宝石轴心。
   * @param {CanvasRenderingContext2D} ctx
   * @param {number} pivotX 指针旋转支点 X
   * @param {number} pivotY 指针旋转支点 Y
   * @param {number} ptrSize 指针基准尺寸
   */
  drawPointer(ctx, pivotX, pivotY, ptrSize) {
    ctx.save();
    ctx.translate(pivotX, pivotY);
    ctx.rotate(this.pointerAngle);

    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 4;

    const grad = ctx.createLinearGradient(-ptrSize * 0.5, 0, ptrSize * 0.5, ptrSize * 1.15);
    grad.addColorStop(0, '#fff7c8');
    grad.addColorStop(0.45, '#f5c044');
    grad.addColorStop(1, '#b6710e');

    ctx.beginPath();
    ctx.moveTo(0, ptrSize * 1.18); // 向下指向轮盘扇区的尖端
    ctx.lineTo(-ptrSize * 0.48, -ptrSize * 0.12);
    ctx.quadraticCurveTo(0, -ptrSize * 0.42, ptrSize * 0.48, -ptrSize * 0.12);
    ctx.closePath();

    ctx.fillStyle = grad;
    ctx.fill();
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = '#5c2604';
    ctx.stroke();

    // 支点红宝石装饰盖
    ctx.shadowBlur = 0;
    ctx.beginPath();
    ctx.arc(0, ptrSize * 0.02, ptrSize * 0.18, 0, TWO_PI);
    ctx.fillStyle = '#e6273f';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#fff2b2';
    ctx.stroke();

    ctx.restore();
  }
}
