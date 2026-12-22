/**
 * @fileoverview 基于 Web Audio API 的纯程序合成音效引擎。
 *
 * 无需加载任何外部 MP3/WAV 文件，完全离线可用，且无音频解码延迟。
 * 针对 iPadOS Safari / Android Chrome 的自动播放限制，会在首次用户点击时自动唤醒 AudioContext。
 */

export class SoundEngine {
  constructor() {
    /** @type {AudioContext | null} */
    this.ctx = null;
    /** @type {boolean} 音效总开关 */
    this.enabled = true;
  }

  /**
   * 开关音效。
   * @param {boolean} enabled
   */
  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
  }

  /**
   * 懒初始化并在需要时恢复 `AudioContext`（需在用户手势事件内调用以兼容 iOS Safari）。
   * @returns {AudioContext | null}
   */
  ensureContext() {
    if (!this.enabled) return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  /**
   * 播放转盘拨片撞击钉柱的清脆“咔哒”声。
   * 转速越快，初始基频略高，减速阶段音调回落，增强真实机械手感。
   *
   * @param {number} [velocityFactor=0.5] 归一化角速度系数（0~1）
   */
  playTick(velocityFactor = 0.5) {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    // 使用三角波配合快速频率下扫模拟木质/金属拨片弹击声
    const baseFreq = 720 + Math.min(1, Math.max(0, velocityFactor)) * 380;
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(190, now + 0.036);

    // 极短起音 + 指数衰减包络，避免爆音
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.22, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.042);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + 0.045);
  }

  /**
   * 播放点击「开始抽奖」时的上行三音提示音效（A4 → C#5 → E5）。
   */
  playStart() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = [440, 554.37, 659.25];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + i * 0.045);
      gain.gain.setValueAtTime(0.001, now + i * 0.045);
      gain.gain.linearRampToValueAtTime(0.12, now + i * 0.045 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.045 + 0.18);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + i * 0.045);
      osc.stop(now + i * 0.045 + 0.2);
    });
  }

  /**
   * 播放中奖时的庆典号角琶音与和弦（C 大调上行琶音 + 高音闪耀音）。
   */
  playWin() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const melody = [
      { f: 523.25, t: 0.0, d: 0.22, v: 0.16 },   // C5
      { f: 659.25, t: 0.09, d: 0.22, v: 0.16 },  // E5
      { f: 783.99, t: 0.18, d: 0.24, v: 0.18 },  // G5
      { f: 1046.5, t: 0.28, d: 0.72, v: 0.2 },   // C6 主音
      { f: 783.99, t: 0.28, d: 0.65, v: 0.12 },  // G5 和声
      { f: 659.25, t: 0.28, d: 0.65, v: 0.1 },   // E5 和声
      { f: 1318.5, t: 0.44, d: 0.55, v: 0.12 },  // E6 高音点缀
    ];

    melody.forEach((n) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = n.f > 900 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(n.f, now + n.t);
      gain.gain.setValueAtTime(0.001, now + n.t);
      gain.gain.linearRampToValueAtTime(n.v, now + n.t + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + n.t + n.d);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + n.t);
      osc.stop(now + n.t + n.d + 0.04);
    });
  }

  /**
   * 播放抽中「谢谢参与/非奖品」时的柔和双音提示（A4 → G4）。
   */
  playConsolation() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = [
      { f: 440, t: 0, d: 0.18 },
      { f: 392, t: 0.14, d: 0.28 },
    ];
    notes.forEach((n) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(n.f, now + n.t);
      gain.gain.setValueAtTime(0.001, now + n.t);
      gain.gain.linearRampToValueAtTime(0.13, now + n.t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + n.t + n.d);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + n.t);
      osc.stop(now + n.t + n.d + 0.03);
    });
  }
}
