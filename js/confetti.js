/**
 * @fileoverview 高 DPI Canvas 庆典礼花粒子引擎。
 *
 * 中奖时从屏幕左、右、中三个发射点同时喷射红金配色纸屑，
 * 模拟重力下落、空气阻力减速及 3D 翻转飘落效果；粒子全部消失后自动停止渲染循环以节省电量。
 */

/** 礼花纸屑配色表（与庆典红金主题保持一致） */
const COLORS = [
  '#FFE999',
  '#F5C147',
  '#E6273F',
  '#FF6B57',
  '#FFF8DB',
  '#FA8231',
  '#FF4D79',
];

export class ConfettiEngine {
  /**
   * @param {HTMLCanvasElement} canvas 覆盖全屏的礼花图层 Canvas（需设置 `pointer-events: none`）
   */
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    /** @type {Array<Object>} 活跃粒子队列 */
    this.particles = [];
    /** @type {number | null} 当前 requestAnimationFrame 句柄 */
    this.rafId = null;

    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  /**
   * 根据视口尺寸和设备像素比（限制最大 2x 以保证平板流畅帧率）重设画布分辨率。
   */
  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /**
   * 触发一次三点齐发礼花喷射（约 185 枚纸屑粒子）。
   */
  burst() {
    const w = this.width;
    const h = this.height;
    // 左翼向右上喷射、右翼向左上喷射、中心向四周爆散
    const origins = [
      { x: w * 0.2, y: h * 0.62, angleMin: -Math.PI * 0.45, angleMax: -Math.PI * 0.12 },
      { x: w * 0.8, y: h * 0.62, angleMin: -Math.PI * 0.88, angleMax: -Math.PI * 0.55 },
      { x: w * 0.5, y: h * 0.48, angleMin: -Math.PI, angleMax: 0 },
    ];

    origins.forEach((o, idx) => {
      const count = idx === 2 ? 75 : 55;
      for (let i = 0; i < count; i++) {
        const angle = o.angleMin + Math.random() * (o.angleMax - o.angleMin);
        const speed = 7 + Math.random() * 12;
        this.particles.push({
          x: o.x,
          y: o.y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 3,
          w: 7 + Math.random() * 7,
          h: 4 + Math.random() * 5,
          color: COLORS[Math.floor(Math.random() * COLORS.length)],
          rot: Math.random() * Math.PI * 2,
          vRot: (Math.random() - 0.5) * 0.24,
          tilt: Math.random() * Math.PI * 2,
          vTilt: 0.08 + Math.random() * 0.12,
          alpha: 1,
          life: 0,
          maxLife: 110 + Math.random() * 70,
        });
      }
    });

    if (!this.rafId) {
      this.loop();
    }
  }

  /**
   * 逐帧更新粒子物理状态并重绘 Canvas；粒子清空后自动终止循环。
   */
  loop() {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life += 1;
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.26; // 重力加速度
      p.vx *= 0.988; // 水平空气阻力
      p.rot += p.vRot;
      p.tilt += p.vTilt;

      // 生命周期最后 30% 渐隐淡出
      if (p.life > p.maxLife * 0.7) {
        p.alpha = Math.max(0, 1 - (p.life - p.maxLife * 0.7) / (p.maxLife * 0.3));
      }

      if (p.life >= p.maxLife || p.y > this.height + 40) {
        this.particles.splice(i, 1);
        continue;
      }

      ctx.save();
      ctx.globalAlpha = p.alpha;
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      // 通过纵向余弦缩放模拟纸屑在空中翻转的伪 3D 效果
      ctx.scale(1, Math.cos(p.tilt));
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    }

    if (this.particles.length > 0) {
      this.rafId = requestAnimationFrame(() => this.loop());
    } else {
      this.rafId = null;
      ctx.clearRect(0, 0, this.width, this.height);
    }
  }
}
