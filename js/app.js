/**
 * @fileoverview 幸运大转盘主应用控制器（入口模块）。
 *
 * 职责划分：
 * 1. 应用状态加载、校验与 `localStorage` 持久化；
 * 2. 多语言 DOM 绑定与即时切换（顶部快捷栏 + 设置页双向同步）；
 * 3. 权重概率计算、库存过滤与单次抽奖流程编排（转盘动画 → 扣减库存 → 记录历史 → 庆祝弹窗）；
 * 4. 奖项配置编辑器（增删改、排序、权重与库存实时联动）、场景模板切换与管理员登录权限控制；
 * 5. 中奖记录 CSV 导出（带 UTF-8 BOM）、JSON 配置备份/导入、PWA 安装事件及 Service Worker 注册。
 */

import {
  FESTIVE_PALETTE,
  createDefaultState,
  getLocalizedPreset,
  translateUntouchedPresetContent,
  uid,
} from './presets.js';
import {
  LANGUAGES,
  detectDefaultLanguage,
  getLanguageMeta,
  normalizeLanguage,
  t,
} from './i18n.js';
import { SoundEngine } from './audio.js';
import { ConfettiEngine } from './confetti.js';
import { LuckyWheel } from './wheel.js';

/** `localStorage` 持久化存储键名 */
const STORAGE_KEY = 'lucky_wheel_festive_v1';
/** `sessionStorage` 管理员登录态键名（关闭标签页/App 后自动退出管理员模式） */
const ADMIN_SESSION_KEY = 'lucky_wheel_admin_session_v1';

/* ==========================================================================
   1. 状态加载与持久化
   ========================================================================== */

/**
 * 从 `localStorage` 读取并清洗应用状态；若数据缺失或损坏则回退到默认状态。
 * 会对每个奖项的权重、总库存与剩余库存做非负边界修正，防止脏数据破坏抽奖逻辑。
 * @returns {import('./presets.js').AppState}
 */
function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createDefaultState();
    const parsed = JSON.parse(raw);
    const language = normalizeLanguage(parsed.language || detectDefaultLanguage());
    const defaults = createDefaultState(language);
    return {
      ...defaults,
      ...parsed,
      language,
      adminUsername: String(parsed.adminUsername || 'admin').trim() || 'admin',
      adminPassword: String(parsed.adminPassword || parsed.pinCode || '1234'),
      prizes: Array.isArray(parsed.prizes) && parsed.prizes.length > 0
        ? parsed.prizes.map((p, idx) => ({
            id: p.id || uid(),
            name: String(p.name || t(language, 'newPrizeName', { n: idx + 1 })),
            emoji: String(p.emoji || '🎁'),
            color: p.color || FESTIVE_PALETTE[idx % FESTIVE_PALETTE.length],
            weight: Math.max(0, Number(p.weight) || 0),
            totalStock: Math.max(1, Number(p.totalStock) || Math.max(1, Number(p.stock) || 1)),
            stock: Math.max(0, Number(p.stock ?? p.totalStock ?? 1) || 0),
            unlimited: Boolean(p.unlimited),
            isConsolation: Boolean(p.isConsolation),
          }))
        : defaults.prizes,
      history: Array.isArray(parsed.history) ? parsed.history : [],
    };
  } catch {
    return createDefaultState();
  }
}

/** @type {import('./presets.js').AppState} 全局唯一应用状态 */
let state = loadState();
/** @type {BeforeInstallPromptEvent | null} 浏览器原生 PWA 安装提示事件缓存（Chrome/Edge） */
let deferredInstallPrompt = null;
/** @type {boolean} 当前是否已登录管理员（未登录时隐藏设置按钮、奖品池与中奖记录） */
let isAdminLoggedIn = (() => {
  try {
    return sessionStorage.getItem(ADMIN_SESSION_KEY) === '1';
  } catch {
    return false;
  }
})();

/**
 * 便捷翻译函数：使用当前 `state.language` 查询文案并插值。
 * @param {string} key
 * @param {Record<string, string | number>} [vars]
 */
const tr = (key, vars) => t(state.language, key, vars);

/**
 * 将当前状态序列化并写入 `localStorage`（隐私模式或容量满时安全忽略异常）。
 */
function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    console.warn('Failed to persist state:', err);
  }
}

/* ==========================================================================
   2. DOM 节点缓存与引擎实例化
   ========================================================================== */

const $ = (id) => document.getElementById(id);

const els = {
  eventTitle: $('eventTitle'),
  eventSubtitle: $('eventSubtitle'),
  quickLangSelect: $('quickLangSelect'),
  soundToggleBtn: $('soundToggleBtn'),
  soundIcon: $('soundIcon'),
  fullscreenBtn: $('fullscreenBtn'),
  installBtn: $('installBtn'),
  adminLoginBtn: $('adminLoginBtn'),
  settingsBtn: $('settingsBtn'),
  adminLogoutBtn: $('adminLogoutBtn'),
  wheelFrame: $('wheelFrame'),
  wheelCanvas: $('wheelCanvas'),
  spinBtn: $('spinBtn'),
  statusDot: $('statusDot'),
  statusText: $('statusText'),

  // 右侧奖品池与中奖记录面板
  prizeRemainingBadge: $('prizeRemainingBadge'),
  historyCountBadge: $('historyCountBadge'),
  poolSummaryText: $('poolSummaryText'),
  quickRestockBtn: $('quickRestockBtn'),
  prizeList: $('prizeList'),
  historySummaryText: $('historySummaryText'),
  exportCsvBtn: $('exportCsvBtn'),
  clearHistoryBtn: $('clearHistoryBtn'),
  historyList: $('historyList'),

  // 中奖庆祝弹窗
  winnerModal: $('winnerModal'),
  winnerRibbon: $('winnerRibbon'),
  winnerEmoji: $('winnerEmoji'),
  winnerPrizeName: $('winnerPrizeName'),
  winnerMeta: $('winnerMeta'),
  winnerContinueBtn: $('winnerContinueBtn'),

  // 管理员登录弹窗
  adminLoginModal: $('adminLoginModal'),
  adminLoginForm: $('adminLoginForm'),
  adminLoginUsername: $('adminLoginUsername'),
  adminLoginPassword: $('adminLoginPassword'),
  adminLoginError: $('adminLoginError'),

  // 奖项与活动设置弹窗
  settingsModal: $('settingsModal'),
  prizeEditorList: $('prizeEditorList'),
  addPrizeBtn: $('addPrizeBtn'),
  restockAllBtn: $('restockAllBtn'),
  selectLanguage: $('selectLanguage'),
  inputTitle: $('inputTitle'),
  inputSubtitle: $('inputSubtitle'),
  selectSpinDuration: $('selectSpinDuration'),
  selectOutOfStockMode: $('selectOutOfStockMode'),
  toggleShowProbability: $('toggleShowProbability'),
  toggleCelebration: $('toggleCelebration'),
  inputAdminUsername: $('inputAdminUsername'),
  inputAdminPassword: $('inputAdminPassword'),
  exportJsonBtn: $('exportJsonBtn'),
  importJsonInput: $('importJsonInput'),
  resetAllBtn: $('resetAllBtn'),
  saveSettingsBtn: $('saveSettingsBtn'),

  // 平板安装指引弹窗
  installModal: $('installModal'),
  nativeInstallBanner: $('nativeInstallBanner'),
  triggerNativeInstallBtn: $('triggerNativeInstallBtn'),
  ipadInstallSteps: $('ipadInstallSteps'),
  androidInstallSteps: $('androidInstallSteps'),

  // 全局提示与礼花图层
  toast: $('toast'),
  confettiCanvas: $('confettiCanvas'),
};

const sound = new SoundEngine();
sound.setEnabled(state.soundEnabled);
const confetti = new ConfettiEngine(els.confettiCanvas);
const wheel = new LuckyWheel(els.wheelCanvas, {
  onTick: (vel) => sound.playTick(vel),
});

/* ==========================================================================
   3. 多语言初始化与切换
   ========================================================================== */

/**
 * 使用 `LANGUAGES` 填充顶栏和设置页两个语言下拉选择器。
 */
function initLanguageSelectors() {
  const optionsHtml = LANGUAGES.map(
    (lang) => `<option value="${lang.code}">${lang.label}</option>`
  ).join('');
  els.quickLangSelect.innerHTML = optionsHtml;
  els.selectLanguage.innerHTML = optionsHtml;
}

/**
 * 遍历页面中的 `data-i18n*` 声明式属性，同步更新全部静态 UI 文本、安装指南及 Canvas 标签。
 */
function applyLanguageToDOM() {
  document.documentElement.lang = state.language;

  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.dataset.i18n;
    const val = tr(key);
    if (typeof val === 'string') el.textContent = val;
  });

  document.querySelectorAll('[data-i18n-title]').forEach((el) => {
    el.title = tr(el.dataset.i18nTitle);
  });

  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.placeholder = tr(el.dataset.i18nPlaceholder);
  });

  document.querySelectorAll('[data-i18n-aria]').forEach((el) => {
    el.setAttribute('aria-label', tr(el.dataset.i18nAria));
  });

  // 渲染 iPad / Android 安装指引步骤列表
  const ipadSteps = tr('ipadSteps');
  if (Array.isArray(ipadSteps)) {
    els.ipadInstallSteps.innerHTML = ipadSteps.map((s) => `<li>${s}</li>`).join('');
  }
  const androidSteps = tr('androidSteps');
  if (Array.isArray(androidSteps)) {
    els.androidInstallSteps.innerHTML = androidSteps.map((s) => `<li>${s}</li>`).join('');
  }

  els.quickLangSelect.value = state.language;
  els.selectLanguage.value = state.language;

  wheel.setLabels({
    emptyText: tr('wheelEmpty'),
    depletedText: tr('soldOut'),
    fallbackName: tr('wheelFallbackName'),
  });
}

/**
 * 切换界面语言，持久化设置，并自动翻译未手动改写过的默认标题与模板奖项。
 * @param {string} newLang 目标语言代码
 * @param {{ silent?: boolean }} [options] `silent: true` 时不弹出 Toast 提示
 */
function switchLanguage(newLang, { silent = false } = {}) {
  const safeNew = normalizeLanguage(newLang);
  const oldLang = state.language;
  if (safeNew === oldLang) return;

  translateUntouchedPresetContent(state, oldLang, safeNew);
  state.language = safeNew;
  saveState();

  applyLanguageToDOM();
  if (!els.settingsModal.classList.contains('hidden')) {
    els.inputTitle.value = state.title;
    els.inputSubtitle.value = state.subtitle;
    renderPrizeEditor();
  }
  renderAll();

  if (!silent) {
    const meta = getLanguageMeta(safeNew);
    showToast(tr('toastLanguageSwitched', { lang: meta.label }));
  }
}

/* ==========================================================================
   4. 通用辅助工具 & 权重概率算法
   ========================================================================== */

let toastTimer = null;

/**
 * 在屏幕底部居中显示轻提示消息（2.4 秒后自动消失）。
 * @param {string} msg
 */
function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2400);
}

/**
 * 判断某个奖项当前是否仍可被抽中（不限量，或剩余库存大于 0）。
 * @param {import('./presets.js').Prize} prize
 * @returns {boolean}
 */
function isEligible(prize) {
  return prize.unlimited || prize.stock > 0;
}

/**
 * 计算每个奖项的实时中奖概率（百分比 0~100）。
 * - 已抽完奖项概率恒为 0；
 * - 若所有可中奖项权重之和为 0，则降级为等概率分配，防止除零异常。
 *
 * @param {import('./presets.js').Prize[]} prizes
 * @returns {Map<string, number>} 奖项 ID → 实时中奖概率（%）
 */
function getProbabilities(prizes) {
  const eligible = prizes.filter(isEligible);
  const totalWeight = eligible.reduce((sum, p) => sum + Math.max(0, Number(p.weight) || 0), 0);
  const map = new Map();

  prizes.forEach((p) => {
    if (!isEligible(p)) {
      map.set(p.id, 0);
    } else if (totalWeight > 0) {
      map.set(p.id, (Math.max(0, Number(p.weight) || 0) / totalWeight) * 100);
    } else {
      map.set(p.id, 100 / eligible.length);
    }
  });
  return map;
}

/**
 * 根据 `outOfStockMode` 返回当前应绘制在轮盘上的扇区数组。
 * @returns {import('./presets.js').Prize[]}
 */
function getVisibleSlices() {
  if (state.outOfStockMode === 'hide') {
    return state.prizes.filter(isEligible);
  }
  return state.prizes;
}

/**
 * 按权重从当前可中奖项中执行一次随机抽取（轮盘赌算法 / Fitness Proportionate Selection）。
 * @param {import('./presets.js').Prize[]} visibleSlices
 * @returns {import('./presets.js').Prize | null} 抽中的奖项对象；若库存全空则返回 null
 */
function pickWeightedPrize(visibleSlices) {
  const eligible = visibleSlices.filter(isEligible);
  if (eligible.length === 0) return null;

  const totalWeight = eligible.reduce((sum, p) => sum + Math.max(0, Number(p.weight) || 0), 0);
  if (totalWeight <= 0) {
    return eligible[Math.floor(Math.random() * eligible.length)];
  }

  let roll = Math.random() * totalWeight;
  for (const prize of eligible) {
    roll -= Math.max(0, Number(prize.weight) || 0);
    if (roll <= 0) return prize;
  }
  return eligible[eligible.length - 1];
}

/**
 * 格式化概率显示：大于等于 10% 保留 1 位小数，小于 10% 保留 2 位小数。
 * @param {number} val
 * @returns {string}
 */
function formatProb(val) {
  if (val <= 0) return '0%';
  if (val >= 10) return `${val.toFixed(1)}%`;
  return `${val.toFixed(2)}%`;
}

/**
 * 转义 HTML 特殊字符，防止自定义奖项名称触发 XSS 或破坏 DOM 结构。
 * @param {string} str
 * @returns {string}
 */
function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ==========================================================================
   5. 主舞台与右侧信息面板渲染
   ========================================================================== */

/**
 * 同步刷新主界面所有视图：顶部标题、音效状态、轮盘扇区、底部状态栏、奖品池与中奖记录。
 */
function renderAll() {
  const fallbackPreset = getLocalizedPreset('gala', state.language);
  const displayTitle = state.title || fallbackPreset.title;
  const displaySubtitle = state.subtitle || fallbackPreset.subtitle;

  els.eventTitle.textContent = displayTitle;
  els.eventSubtitle.textContent = displaySubtitle;
  document.title = `${displayTitle} · ${tr('appDocSuffix')}`;

  els.soundIcon.textContent = state.soundEnabled ? '🔊' : '🔇';
  els.soundToggleBtn.setAttribute('aria-pressed', String(state.soundEnabled));
  sound.setEnabled(state.soundEnabled);

  const visibleSlices = getVisibleSlices();
  wheel.setSlices(visibleSlices);

  const eligibleCount = state.prizes.filter(isEligible).length;
  const hasUnlimited = state.prizes.some((p) => p.unlimited);
  const limitedRemaining = state.prizes
    .filter((p) => !p.unlimited)
    .reduce((sum, p) => sum + Math.max(0, p.stock), 0);

  if (wheel.isSpinning) {
    els.statusDot.className = 'status-dot busy';
    els.statusText.textContent = tr('statusSpinning');
  } else if (eligibleCount === 0) {
    els.statusDot.className = 'status-dot empty';
    els.statusText.textContent = tr('statusEmpty');
  } else {
    els.statusDot.className = 'status-dot';
    els.statusText.textContent = isAdminLoggedIn && limitedRemaining > 0
      ? tr('statusReadyLimited', { count: limitedRemaining })
      : tr('statusReady');
  }

  els.spinBtn.disabled = wheel.isSpinning || eligibleCount === 0;
  els.spinBtn.classList.toggle('spinning', wheel.isSpinning);

  els.prizeRemainingBadge.textContent = hasUnlimited && limitedRemaining === 0
    ? '∞'
    : `${limitedRemaining}${hasUnlimited ? '+' : ''}`;
  els.historyCountBadge.textContent = String(state.history.length);

  renderPrizePool(limitedRemaining, hasUnlimited);
  renderHistory();
}

/**
 * 渲染右侧「奖品池」列表与库存进度条。
 * @param {number} limitedRemaining 限量奖品剩余总件数
 * @param {boolean} hasUnlimited 是否包含不限量奖项
 */
function renderPrizePool(limitedRemaining, hasUnlimited) {
  const probs = getProbabilities(state.prizes);
  els.poolSummaryText.textContent = tr('poolSummary', {
    total: state.prizes.length,
    remaining: limitedRemaining,
    unlimitedNote: hasUnlimited ? tr('unlimitedNote') : '',
  });

  if (state.prizes.length === 0) {
    els.prizeList.innerHTML = `<li class="empty-state"><span>🎁</span>${escapeHtml(tr('emptyPrizes'))}</li>`;
    return;
  }

  els.prizeList.innerHTML = state.prizes
    .map((p) => {
      const depleted = !p.unlimited && p.stock <= 0;
      const pct = p.unlimited
        ? 100
        : Math.max(0, Math.min(100, (p.stock / Math.max(1, p.totalStock)) * 100));
      const stockText = p.unlimited
        ? tr('unlimited')
        : depleted
        ? tr('soldOut')
        : tr('stockLeft', { stock: p.stock, total: p.totalStock });
      const probBadge = state.showProbabilityOnMain
        ? `<span class="prize-prob">${formatProb(probs.get(p.id) || 0)}</span>`
        : '';

      return `
        <li class="prize-card ${depleted ? 'depleted' : ''}">
          <div class="prize-swatch" style="background:${escapeHtml(p.color)}"></div>
          <div class="prize-emoji-box">${escapeHtml(p.emoji || '🎁')}</div>
          <div class="prize-info">
            <div class="prize-name-row">
              <span class="prize-name">${escapeHtml(p.name)}</span>
              ${probBadge}
            </div>
            <div class="prize-stock-row">
              <div class="stock-bar-track">
                <div class="stock-bar-fill" style="width:${pct}%"></div>
              </div>
              <span class="stock-pill ${depleted ? 'empty' : ''}">${escapeHtml(stockText)}</span>
            </div>
          </div>
        </li>
      `;
    })
    .join('');
}

/**
 * 渲染右侧「中奖记录」列表（界面最多展示最近 100 条以保持流畅滚动，导出 CSV 时导出全部记录）。
 */
function renderHistory() {
  els.historySummaryText.textContent = tr('historySummary', { count: state.history.length });

  if (state.history.length === 0) {
    els.historyList.innerHTML = `<li class="empty-state"><span>🏆</span>${tr('emptyHistory')}</li>`;
    return;
  }

  const total = state.history.length;
  els.historyList.innerHTML = state.history
    .slice(0, 100)
    .map((item, idx) => `
      <li class="history-item">
        <span class="history-rank">#${total - idx}</span>
        <span class="history-emoji">${escapeHtml(item.emoji || '🎁')}</span>
        <div class="history-meta">
          <div class="history-prize">${escapeHtml(item.prizeName)}</div>
          <div class="history-time">${escapeHtml(item.time)}</div>
        </div>
      </li>
    `)
    .join('');
}

/* ==========================================================================
   6. 抽奖执行与中奖庆祝弹窗
   ========================================================================== */

/**
 * 执行一轮完整抽奖：
 * 1. 按权重确定中奖奖项与对应轮盘索引；
 * 2. 唤醒 Web Audio 并锁定按钮；
 * 3. 等待 `wheel.spinToIndex()` 旋转动画结束；
 * 4. 扣减限量库存、写入历史记录并持久化；
 * 5. 展示中奖庆祝弹窗与礼花/音效。
 */
async function handleSpin() {
  if (wheel.isSpinning) return;

  const visibleSlices = getVisibleSlices();
  const winner = pickWeightedPrize(visibleSlices);
  if (!winner) {
    showToast(tr('toastSoldOut'));
    return;
  }

  const targetIndex = visibleSlices.findIndex((s) => s.id === winner.id);
  if (targetIndex < 0) return;

  sound.ensureContext();
  sound.playStart();

  els.spinBtn.disabled = true;
  els.spinBtn.classList.add('spinning');
  els.statusDot.className = 'status-dot busy';
  els.statusText.textContent = tr('statusSpinning');

  await wheel.spinToIndex(targetIndex, Number(state.spinDuration) || 5800);

  // 停稳后再扣减库存，避免中途刷新导致库存异常丢失
  const statePrize = state.prizes.find((p) => p.id === winner.id);
  if (statePrize && !statePrize.unlimited && statePrize.stock > 0) {
    statePrize.stock -= 1;
  }

  const nowStr = new Date().toLocaleString(state.language, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  state.history.unshift({
    id: uid(),
    prizeId: winner.id,
    prizeName: winner.name,
    emoji: winner.emoji || '🎁',
    isConsolation: Boolean(winner.isConsolation),
    time: nowStr,
  });
  if (state.history.length > 500) {
    state.history.length = 500;
  }

  saveState();
  renderAll();
  showWinnerModal(statePrize || winner);
}

/**
 * 弹出中奖结果卡片并根据奖项类型决定播放欢呼礼花或柔和参与奖提示音。
 * @param {import('./presets.js').Prize} prize
 */
function showWinnerModal(prize) {
  const isConsolation = Boolean(prize.isConsolation);
  els.winnerRibbon.textContent = isConsolation ? tr('consolationRibbon') : tr('winnerRibbon');
  els.winnerEmoji.textContent = prize.emoji || '🎁';
  els.winnerPrizeName.textContent = prize.name;

  if (prize.unlimited) {
    els.winnerMeta.textContent = isConsolation ? tr('winnerMetaConsolation') : tr('winnerMetaUnlimited');
  } else if (!isAdminLoggedIn) {
    els.winnerMeta.textContent = isConsolation ? tr('winnerMetaConsolation') : tr('winnerMetaPublic');
  } else {
    els.winnerMeta.textContent = prize.stock > 0
      ? tr('winnerMetaStock', { stock: prize.stock, total: prize.totalStock })
      : tr('winnerMetaLast');
  }

  openModal('winnerModal');

  if (isConsolation) {
    sound.playConsolation();
  } else {
    sound.playWin();
    if (state.celebrationEnabled) {
      confetti.burst();
    }
  }
}

/* ==========================================================================
   7. 弹窗管理、管理员登录权限与设置编辑器
   ========================================================================== */

/**
 * 同步管理员登录态至 DOM 类名与 `sessionStorage`，并在布局切换后重算轮盘画布尺寸。
 * - 已登录（`body.is-admin`）：显示「⚙️ 奖项设置」「🔓 退出管理」及右侧「奖品池 / 中奖记录」；
 * - 未登录（观众视图）：隐藏上述管理元素，转盘自动居中放大。
 *
 * @param {boolean} loggedIn
 */
function setAdminSession(loggedIn) {
  isAdminLoggedIn = Boolean(loggedIn);
  try {
    if (isAdminLoggedIn) {
      sessionStorage.setItem(ADMIN_SESSION_KEY, '1');
    } else {
      sessionStorage.removeItem(ADMIN_SESSION_KEY);
    }
  } catch {
    // 隐私模式下忽略 sessionStorage 写入异常
  }

  document.body.classList.toggle('is-admin', isAdminLoggedIn);
  if (!isAdminLoggedIn) {
    closeModal('settingsModal');
  }
  renderAll();
  // 等待 CSS 布局（单栏居中 ↔ 双栏带侧边面板）生效后重新适配高 DPI Canvas 分辨率
  requestAnimationFrame(() => wheel.resize());
}

/**
 * 打开管理员登录弹窗，默认预填管理员账号并聚焦密码框。
 */
function openAdminLoginModal() {
  if (wheel.isSpinning) {
    showToast(tr('toastSpinBusy'));
    return;
  }
  els.adminLoginUsername.value = state.adminUsername || 'admin';
  els.adminLoginPassword.value = '';
  els.adminLoginError.textContent = '';
  openModal('adminLoginModal');
  setTimeout(() => els.adminLoginPassword.focus(), 60);
}

/** @param {string} id 弹窗容器元素 ID */
function openModal(id) {
  const el = $(id);
  if (el) el.classList.remove('hidden');
}

/** @param {string} id 弹窗容器元素 ID */
function closeModal(id) {
  const el = $(id);
  if (el) el.classList.add('hidden');
  if (id === 'winnerModal') {
    wheel.setCelebrating(false);
  }
}

document.querySelectorAll('[data-close-modal]').forEach((btn) => {
  btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
});

['installModal', 'adminLoginModal', 'winnerModal'].forEach((id) => {
  $(id).addEventListener('click', (e) => {
    if (e.target === $(id)) closeModal(id);
  });
});

/**
 * 打开设置入口：仅管理员登录后允许访问；未登录时重定向至管理员登录弹窗。
 */
function openSettingsFlow() {
  if (wheel.isSpinning) {
    showToast(tr('toastSpinBusy'));
    return;
  }
  if (!isAdminLoggedIn) {
    openAdminLoginModal();
    return;
  }
  openSettingsModal();
}

/**
 * 将当前状态回填至设置弹窗表单并打开设置面板。
 */
function openSettingsModal() {
  if (!isAdminLoggedIn) {
    openAdminLoginModal();
    return;
  }
  els.selectLanguage.value = state.language;
  els.inputTitle.value = state.title;
  els.inputSubtitle.value = state.subtitle;
  els.selectSpinDuration.value = String(state.spinDuration);
  els.selectOutOfStockMode.value = state.outOfStockMode;
  els.toggleShowProbability.checked = state.showProbabilityOnMain;
  els.toggleCelebration.checked = state.celebrationEnabled;
  els.inputAdminUsername.value = state.adminUsername || 'admin';
  els.inputAdminPassword.value = state.adminPassword || '1234';

  renderPrizeEditor();
  openModal('settingsModal');
}

/**
 * 渲染设置页「奖项与库存」可编辑卡片列表。
 */
function renderPrizeEditor() {
  const probs = getProbabilities(state.prizes);

  els.prizeEditorList.innerHTML = state.prizes
    .map((p, idx) => {
      const probStr = formatProb(probs.get(p.id) || 0);
      return `
        <div class="editor-row" data-id="${p.id}">
          <div class="editor-row-top">
            <input class="editor-input emoji-input" data-field="emoji" type="text" maxlength="4" value="${escapeHtml(p.emoji)}" title="${escapeHtml(tr('emojiTitle'))}" />
            <input class="color-input" data-field="color" type="color" value="${escapeHtml(p.color)}" title="${escapeHtml(tr('colorTitle'))}" />
            <input class="editor-input" data-field="name" type="text" maxlength="28" value="${escapeHtml(p.name)}" placeholder="${escapeHtml(tr('prizeNamePlaceholder'))}" />
            <div class="row-actions">
              <button class="mini-icon-btn" data-act="up" type="button" title="${escapeHtml(tr('moveUp'))}" ${idx === 0 ? 'disabled' : ''}>↑</button>
              <button class="mini-icon-btn" data-act="down" type="button" title="${escapeHtml(tr('moveDown'))}" ${idx === state.prizes.length - 1 ? 'disabled' : ''}>↓</button>
              <button class="mini-icon-btn danger" data-act="del" type="button" title="${escapeHtml(tr('deleteItem'))}">✕</button>
            </div>
          </div>

          <div class="editor-row-bottom">
            <label class="field-mini">
              <span>${escapeHtml(tr('fieldWeight'))}</span>
              <input class="editor-input num-input" data-field="weight" type="number" min="0" max="9999" step="1" value="${p.weight}" />
            </label>
            <span class="prob-pill" data-prob-for="${p.id}">${escapeHtml(tr('liveProb', { prob: probStr }))}</span>

            <label class="field-mini">
              <span>${escapeHtml(tr('fieldStock'))}</span>
              <input class="editor-input num-input" data-field="stock" type="number" min="0" max="99999" step="1" value="${p.stock}" ${p.unlimited ? 'disabled' : ''} />
            </label>

            <label class="field-mini">
              <span>${escapeHtml(tr('fieldTotalStock'))}</span>
              <input class="editor-input num-input" data-field="totalStock" type="number" min="1" max="99999" step="1" value="${p.totalStock}" ${p.unlimited ? 'disabled' : ''} />
            </label>

            <label class="field-mini">
              <input data-field="unlimited" type="checkbox" ${p.unlimited ? 'checked' : ''} />
              <span>${escapeHtml(tr('fieldUnlimited'))}</span>
            </label>

            <label class="field-mini">
              <input data-field="isConsolation" type="checkbox" ${p.isConsolation ? 'checked' : ''} />
              <span>${escapeHtml(tr('fieldConsolation'))}</span>
            </label>
          </div>
        </div>
      `;
    })
    .join('');
}

/**
 * 局部刷新设置页中每行奖项的「实时概率」徽章，避免整表重绘导致输入框失焦。
 */
function updateEditorProbPills() {
  const probs = getProbabilities(state.prizes);
  state.prizes.forEach((p) => {
    const el = els.prizeEditorList.querySelector(`[data-prob-for="${p.id}"]`);
    if (el) {
      el.textContent = tr('liveProb', { prob: formatProb(probs.get(p.id) || 0) });
    }
  });
}

// 奖项编辑区事件委托：文本、颜色、权重与库存实时双向联动
els.prizeEditorList.addEventListener('input', (e) => {
  const row = e.target.closest('.editor-row');
  if (!row) return;
  const prize = state.prizes.find((p) => p.id === row.dataset.id);
  if (!prize) return;

  const field = e.target.dataset.field;
  if (!field) return;

  if (field === 'name' || field === 'emoji' || field === 'color') {
    prize[field] = e.target.value;
  } else if (field === 'weight') {
    prize.weight = Math.max(0, Number(e.target.value) || 0);
  } else if (field === 'stock') {
    prize.stock = Math.max(0, Math.floor(Number(e.target.value) || 0));
    if (prize.stock > prize.totalStock) {
      prize.totalStock = prize.stock;
      const totalInput = row.querySelector('[data-field="totalStock"]');
      if (totalInput) totalInput.value = String(prize.totalStock);
    }
  } else if (field === 'totalStock') {
    prize.totalStock = Math.max(1, Math.floor(Number(e.target.value) || 1));
    if (prize.stock > prize.totalStock) {
      prize.stock = prize.totalStock;
      const stockInput = row.querySelector('[data-field="stock"]');
      if (stockInput) stockInput.value = String(prize.stock);
    }
  }

  saveState();
  updateEditorProbPills();
  renderAll();
});

// 奖项编辑区事件委托：复选框（不限量 / 非奖品）
els.prizeEditorList.addEventListener('change', (e) => {
  const row = e.target.closest('.editor-row');
  if (!row) return;
  const prize = state.prizes.find((p) => p.id === row.dataset.id);
  if (!prize) return;

  const field = e.target.dataset.field;
  if (field === 'unlimited') {
    prize.unlimited = e.target.checked;
    const stockInput = row.querySelector('[data-field="stock"]');
    const totalInput = row.querySelector('[data-field="totalStock"]');
    if (stockInput) stockInput.disabled = prize.unlimited;
    if (totalInput) totalInput.disabled = prize.unlimited;
    saveState();
    updateEditorProbPills();
    renderAll();
  } else if (field === 'isConsolation') {
    prize.isConsolation = e.target.checked;
    saveState();
  }
});

// 奖项编辑区事件委托：上移、下移、删除
els.prizeEditorList.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const row = btn.closest('.editor-row');
  const idx = state.prizes.findIndex((p) => p.id === row.dataset.id);
  if (idx < 0) return;

  const act = btn.dataset.act;
  if (act === 'up' && idx > 0) {
    [state.prizes[idx - 1], state.prizes[idx]] = [state.prizes[idx], state.prizes[idx - 1]];
  } else if (act === 'down' && idx < state.prizes.length - 1) {
    [state.prizes[idx], state.prizes[idx + 1]] = [state.prizes[idx + 1], state.prizes[idx]];
  } else if (act === 'del') {
    if (state.prizes.length <= 2) {
      showToast(tr('toastMinPrizes'));
      return;
    }
    state.prizes.splice(idx, 1);
  }
  saveState();
  renderPrizeEditor();
  renderAll();
});

// 新增奖项
els.addPrizeBtn.addEventListener('click', () => {
  const nextIdx = state.prizes.length;
  state.prizes.push({
    id: uid(),
    name: tr('newPrizeName', { n: nextIdx + 1 }),
    emoji: '🎁',
    color: FESTIVE_PALETTE[nextIdx % FESTIVE_PALETTE.length],
    weight: 10,
    totalStock: 5,
    stock: 5,
    unlimited: false,
    isConsolation: false,
  });
  saveState();
  renderPrizeEditor();
  renderAll();
  els.prizeEditorList.lastElementChild?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
});

/**
 * 将所有限量奖项的剩余库存恢复至其总库存 `totalStock`。
 */
function restockAllPrizes() {
  if (wheel.isSpinning) return;
  state.prizes.forEach((p) => {
    if (!p.unlimited) {
      p.stock = Math.max(1, p.totalStock);
    }
  });
  saveState();
  renderPrizeEditor();
  renderAll();
  showToast(tr('toastRestocked'));
}

els.restockAllBtn.addEventListener('click', restockAllPrizes);
els.quickRestockBtn.addEventListener('click', () => {
  if (wheel.isSpinning) return;
  if (confirm(tr('confirmRestock'))) {
    restockAllPrizes();
  }
});

// 顶栏与设置页语言下拉框实时联动
els.quickLangSelect.addEventListener('change', (e) => {
  switchLanguage(e.target.value);
});

els.selectLanguage.addEventListener('change', (e) => {
  switchLanguage(e.target.value);
});

/**
 * 校验并应用「活动与显示」及「管理员账号密码」表单配置。
 * @returns {boolean} 校验通过并成功保存时返回 true
 */
function applyFormSettings() {
  const fallbackPreset = getLocalizedPreset('gala', state.language);
  state.title = els.inputTitle.value.trim() || fallbackPreset.title;
  state.subtitle = els.inputSubtitle.value.trim() || fallbackPreset.subtitle;
  state.spinDuration = Number(els.selectSpinDuration.value) || 5800;
  state.outOfStockMode = els.selectOutOfStockMode.value === 'hide' ? 'hide' : 'dim';
  state.showProbabilityOnMain = els.toggleShowProbability.checked;
  state.celebrationEnabled = els.toggleCelebration.checked;

  const newUser = els.inputAdminUsername.value.trim();
  const newPass = els.inputAdminPassword.value;
  if (!newUser || newPass.length < 4) {
    showToast(tr('toastAdminCredInvalid'));
    return false;
  }
  state.adminUsername = newUser;
  state.adminPassword = newPass;

  saveState();
  renderAll();
  return true;
}

els.saveSettingsBtn.addEventListener('click', () => {
  if (applyFormSettings()) {
    closeModal('settingsModal');
    showToast(tr('toastSaved'));
  }
});

// 套用多语言场景模板
document.querySelectorAll('[data-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const key = btn.dataset.preset;
    const preset = getLocalizedPreset(key, state.language);
    if (!preset) return;
    if (!confirm(tr('confirmPreset', { title: preset.title }))) return;

    state.title = preset.title;
    state.subtitle = preset.subtitle;
    state.prizes = preset.prizes;
    els.inputTitle.value = state.title;
    els.inputSubtitle.value = state.subtitle;
    saveState();
    renderPrizeEditor();
    renderAll();
    showToast(tr('toastPresetApplied', { title: preset.title }));
  });
});

// 管理员登录表单提交校验
els.adminLoginForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const enteredUser = els.adminLoginUsername.value.trim();
  const enteredPass = els.adminLoginPassword.value;

  if (enteredUser === state.adminUsername && enteredPass === state.adminPassword) {
    els.adminLoginError.textContent = '';
    closeModal('adminLoginModal');
    setAdminSession(true);
    showToast(tr('toastAdminLoginSuccess'));
  } else {
    els.adminLoginError.textContent = tr('adminLoginError');
    els.adminLoginPassword.select();
  }
});

/* ==========================================================================
   8. 选项卡切换、数据导入导出与快捷键
   ========================================================================== */

// 右侧面板 Tab 切换（奖品池 / 中奖记录）
document.querySelectorAll('.panel-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    const target = tab.dataset.panel;
    document.querySelectorAll('.panel-tab').forEach((t) => {
      const active = t === tab;
      t.classList.toggle('active', active);
      t.setAttribute('aria-selected', String(active));
    });
    $('prizesPanel').classList.toggle('active', target === 'prizes');
    $('historyPanel').classList.toggle('active', target === 'history');
  });
});

// 设置弹窗 Tab 切换
document.querySelectorAll('.settings-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    const target = tab.dataset.stab;
    document.querySelectorAll('.settings-tab').forEach((t) => t.classList.toggle('active', t === tab));
    document.querySelectorAll('.stab-pane').forEach((p) => p.classList.toggle('active', p.id === `stab-${target}`));
  });
});

// 导出 CSV 中奖记录（添加 UTF-8 BOM `\uFEFF`，保证 Excel / Numbers 打开中文不乱码）
els.exportCsvBtn.addEventListener('click', () => {
  if (state.history.length === 0) {
    showToast(tr('toastNoHistory'));
    return;
  }
  const headers = tr('csvHeaders');
  const rows = [Array.isArray(headers) ? headers : ['#', 'Time', 'Prize', 'Type']];
  const total = state.history.length;
  state.history.forEach((h, i) => {
    rows.push([
      String(total - i),
      h.time,
      h.prizeName,
      h.isConsolation ? tr('csvTypeConsolation') : tr('csvTypeWin'),
    ]);
  });
  const csv = '\uFEFF' + rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
  downloadBlob(
    new Blob([csv], { type: 'text/csv;charset=utf-8' }),
    `${tr('csvFilename')}_${new Date().toISOString().slice(0, 10)}.csv`
  );
  showToast(tr('toastCsvExported'));
});

els.clearHistoryBtn.addEventListener('click', () => {
  if (state.history.length === 0) return;
  if (!confirm(tr('confirmClearHistory'))) return;
  state.history = [];
  saveState();
  renderAll();
  showToast(tr('toastHistoryCleared'));
});

// 导出 / 导入 JSON 配置与恢复出厂默认
els.exportJsonBtn.addEventListener('click', () => {
  applyFormSettings();
  const payload = JSON.stringify(state, null, 2);
  downloadBlob(
    new Blob([payload], { type: 'application/json' }),
    `${tr('jsonFilename')}_${new Date().toISOString().slice(0, 10)}.json`
  );
  showToast(tr('toastJsonExported'));
});

els.importJsonInput.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result));
      if (!Array.isArray(parsed.prizes) || parsed.prizes.length < 2) {
        throw new Error('Invalid prizes');
      }
      const lang = normalizeLanguage(parsed.language || state.language);
      state = {
        ...createDefaultState(lang),
        ...parsed,
        language: lang,
      };
      saveState();
      applyLanguageToDOM();
      openSettingsModal();
      renderAll();
      showToast(tr('toastImportSuccess'));
    } catch {
      showToast(tr('toastImportFailed'));
    }
    e.target.value = '';
  };
  reader.readAsText(file);
});

els.resetAllBtn.addEventListener('click', () => {
  if (!confirm(tr('confirmResetAll'))) return;
  const currentLang = state.language;
  state = createDefaultState(currentLang);
  saveState();
  applyLanguageToDOM();
  openSettingsModal();
  renderAll();
  showToast(tr('toastResetDone'));
});

/**
 * 触发浏览器本地文件下载，并在短延迟后释放临时 Blob URL。
 * @param {Blob} blob
 * @param {string} filename
 */
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// 顶栏工具与抽奖触发事件
els.spinBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  handleSpin();
});

els.wheelFrame.addEventListener('click', () => {
  handleSpin();
});

els.winnerContinueBtn.addEventListener('click', () => {
  closeModal('winnerModal');
});

els.soundToggleBtn.addEventListener('click', () => {
  state.soundEnabled = !state.soundEnabled;
  saveState();
  renderAll();
  showToast(state.soundEnabled ? tr('toastSoundOn') : tr('toastSoundOff'));
});

els.fullscreenBtn.addEventListener('click', () => {
  if (!document.fullscreenElement && !document.webkitFullscreenElement) {
    const req = document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen;
    if (req) {
      req.call(document.documentElement).catch(() => showToast(tr('toastFullscreenUnsupported')));
    } else {
      showToast(tr('toastFullscreenHint'));
    }
  } else {
    const exit = document.exitFullscreen || document.webkitExitFullscreen;
    if (exit) exit.call(document).catch(() => {});
  }
});

els.adminLoginBtn.addEventListener('click', openAdminLoginModal);
els.settingsBtn.addEventListener('click', openSettingsFlow);
els.adminLogoutBtn.addEventListener('click', () => {
  if (wheel.isSpinning) {
    showToast(tr('toastSpinBusy'));
    return;
  }
  setAdminSession(false);
  showToast(tr('toastAdminLogout'));
});
els.installBtn.addEventListener('click', () => openModal('installModal'));

// 全局键盘快捷键：Space 抽奖、Enter/Space 关闭中奖弹窗、Esc 关闭模态框
window.addEventListener('keydown', (e) => {
  const anyModalOpen =
    !els.adminLoginModal.classList.contains('hidden') ||
    !els.settingsModal.classList.contains('hidden') ||
    !els.installModal.classList.contains('hidden');

  if (e.key === 'Escape') {
    closeModal('adminLoginModal');
    closeModal('winnerModal');
    closeModal('settingsModal');
    closeModal('installModal');
    return;
  }

  if (!els.winnerModal.classList.contains('hidden') && (e.key === ' ' || e.key === 'Enter')) {
    e.preventDefault();
    closeModal('winnerModal');
    return;
  }

  if (
    !anyModalOpen &&
    e.key === ' ' &&
    document.activeElement?.tagName !== 'INPUT' &&
    document.activeElement?.tagName !== 'SELECT'
  ) {
    e.preventDefault();
    handleSpin();
  }
});

/* ==========================================================================
   9. PWA 原生安装提示与离线 Service Worker 注册
   ========================================================================== */

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  els.nativeInstallBanner.classList.remove('hidden');
});

els.triggerNativeInstallBtn.addEventListener('click', async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  const choice = await deferredInstallPrompt.userChoice;
  if (choice.outcome === 'accepted') {
    showToast(tr('toastInstalling'));
    closeModal('installModal');
  }
  deferredInstallPrompt = null;
  els.nativeInstallBanner.classList.add('hidden');
});

window.addEventListener('appinstalled', () => {
  showToast(tr('toastInstalled'));
  els.nativeInstallBanner.classList.add('hidden');
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.warn('SW registration skipped:', err);
    });
  });
}

// 启动渲染（初始化语言、恢复管理员会话态并同步画布尺寸）
initLanguageSelectors();
applyLanguageToDOM();
setAdminSession(isAdminLoggedIn);
