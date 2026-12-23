/**
 * @fileoverview 奖品数据结构定义、庆典配色盘与多语言场景模板工厂。
 *
 * 维护内置的「年会庆典 gala / 商场促销 mall / 派对聚会 party」三套奖品模板，
 * 并在切换语言时智能翻译未经过用户自定义的默认文案。
 */

import { LOCALIZED_PRESETS, detectDefaultLanguage, normalizeLanguage } from './i18n.js';

/**
 * 单个奖项的数据结构。
 * @typedef {Object} Prize
 * @property {string} id 奖项唯一标识
 * @property {string} name 奖项名称（显示在轮盘扇区、奖品池与中奖弹窗中）
 * @property {string} emoji 奖项图标 Emoji
 * @property {string} color 扇区填充色（十六进制颜色值，如 `#D92038`）
 * @property {number} weight 抽奖权重（非负整数；实际概率 = 自身权重 / 所有可中奖项总权重）
 * @property {number} totalStock 初始总库存（仅在 `unlimited === false` 时生效）
 * @property {number} stock 当前剩余库存（归 0 后自动退出中奖池）
 * @property {boolean} unlimited 是否不限库存（为 true 时每次中奖不扣减库存）
 * @property {boolean} isConsolation 是否为“谢谢参与/非奖品”（为 true 时跳过礼花与欢呼音效）
 */

/**
 * 单条中奖历史记录的数据结构。
 * @typedef {Object} HistoryEntry
 * @property {string} id 记录唯一标识
 * @property {string} prizeId 对应奖项 ID
 * @property {string} prizeName 中奖时的奖项名称快照
 * @property {string} emoji 中奖时的图标快照
 * @property {boolean} isConsolation 是否为非奖品/参与奖
 * @property {string} time 格式化的中奖时间字符串
 */

/**
 * 完整应用持久化状态（保存于 `localStorage`）。
 * @typedef {Object} AppState
 * @property {string} language 当前界面语言代码
 * @property {string} title 活动主标题
 * @property {string} subtitle 活动副标题
 * @property {boolean} soundEnabled 是否开启音效
 * @property {number} spinDuration 单次转盘旋转时长（毫秒）
 * @property {'dim' | 'hide'} outOfStockMode 库存归 0 奖项在转盘上的显示模式（变灰或隐藏）
 * @property {boolean} showProbabilityOnMain 是否在主界面奖品池展示实时概率
 * @property {boolean} celebrationEnabled 是否在中奖时播放漫天礼花特效
 * @property {string} adminUsername 管理员登录账号（默认 `'admin'`）
 * @property {string} adminPassword 管理员登录密码（默认 `'1234'`）
 * @property {Prize[]} prizes 奖项列表
 * @property {HistoryEntry[]} history 中奖历史记录（倒序，最新在前，最多保留 500 条）
 */

/**
 * 庆典红金主题推荐扇区配色表（新增奖项时按索引循环取色）。
 * @type {string[]}
 */
export const FESTIVE_PALETTE = [
  '#D92038', // 庆典朱红
  '#F2B632', // 耀眼流金
  '#9E162B', // 丝绒暗红
  '#F2741F', // 活力橙金
  '#C41E3A', // 绯红
  '#E09F1F', // 琥珀金
  '#7D1128', // 酒红
  '#D94E28', // 珊瑚红
];

/**
 * 生成轻量级本地唯一 ID（用于奖项 ID 与历史记录 ID）。
 * @returns {string}
 */
export function uid() {
  return 'p_' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-3);
}

/**
 * 三套内置场景模板的数值与样式骨架（不含文本，文本由 `LOCALIZED_PRESETS` 按语言注入）。
 */
const PRESET_TEMPLATES = {
  gala: [
    { emoji: '🏆', color: '#D92038', weight: 2, totalStock: 1, stock: 1, unlimited: false, isConsolation: false },
    { emoji: '🎧', color: '#F2B632', weight: 6, totalStock: 2, stock: 2, unlimited: false, isConsolation: false },
    { emoji: '🧧', color: '#9E162B', weight: 15, totalStock: 5, stock: 5, unlimited: false, isConsolation: false },
    { emoji: '🎁', color: '#F2741F', weight: 25, totalStock: 10, stock: 10, unlimited: false, isConsolation: false },
    { emoji: '✨', color: '#C41E3A', weight: 32, totalStock: 20, stock: 20, unlimited: false, isConsolation: false },
    { emoji: '🍀', color: '#7D1128', weight: 20, totalStock: 99, stock: 99, unlimited: true, isConsolation: true },
  ],
  mall: [
    { emoji: '👑', color: '#D92038', weight: 2, totalStock: 1, stock: 1, unlimited: false, isConsolation: false },
    { emoji: '💳', color: '#F2B632', weight: 8, totalStock: 5, stock: 5, unlimited: false, isConsolation: false },
    { emoji: '🎫', color: '#9E162B', weight: 18, totalStock: 15, stock: 15, unlimited: false, isConsolation: false },
    { emoji: '🧋', color: '#F2741F', weight: 28, totalStock: 30, stock: 30, unlimited: false, isConsolation: false },
    { emoji: '🛍️', color: '#C41E3A', weight: 26, totalStock: 50, stock: 50, unlimited: false, isConsolation: false },
    { emoji: '🎈', color: '#7D1128', weight: 18, totalStock: 99, stock: 99, unlimited: true, isConsolation: true },
  ],
  party: [
    { emoji: '🎉', color: '#D92038', weight: 10, totalStock: 99, stock: 99, unlimited: true, isConsolation: false },
    { emoji: '🎁', color: '#F2B632', weight: 15, totalStock: 99, stock: 99, unlimited: true, isConsolation: false },
    { emoji: '🥂', color: '#9E162B', weight: 20, totalStock: 99, stock: 99, unlimited: true, isConsolation: false },
    { emoji: '🎤', color: '#F2741F', weight: 15, totalStock: 99, stock: 99, unlimited: true, isConsolation: false },
    { emoji: '🧧', color: '#C41E3A', weight: 20, totalStock: 99, stock: 99, unlimited: true, isConsolation: false },
    { emoji: '🎲', color: '#7D1128', weight: 20, totalStock: 99, stock: 99, unlimited: true, isConsolation: false },
  ],
};

/**
 * 根据场景标识与语言代码组装一套完整的本地化奖品模板。
 * @param {'gala' | 'mall' | 'party'} key 模板标识
 * @param {string} [lang='zh-CN'] 目标语言代码
 * @returns {{ title: string, subtitle: string, prizes: Prize[] }}
 */
export function getLocalizedPreset(key, lang = 'zh-CN') {
  const safeLang = normalizeLanguage(lang);
  const template = PRESET_TEMPLATES[key] || PRESET_TEMPLATES.gala;
  const pack = (LOCALIZED_PRESETS[safeLang] || LOCALIZED_PRESETS['zh-CN'])[key] || LOCALIZED_PRESETS['zh-CN'].gala;

  return {
    title: pack.title,
    subtitle: pack.subtitle,
    prizes: template.map((item, idx) => ({
      id: uid(),
      name: pack.names[idx] || `Prize ${idx + 1}`,
      ...item,
    })),
  };
}

/**
 * 切换语言时，智能翻译尚未被用户手动修改过的默认标题、副标题和模板奖品名。
 * 任何用户自定义过的文本都会完整保留，不会被覆盖。
 *
 * @param {AppState} state 当前应用状态（就地更新）
 * @param {string} oldLang 切换前的语言代码
 * @param {string} newLang 切换后的语言代码
 */
export function translateUntouchedPresetContent(state, oldLang, newLang) {
  const fromPack = LOCALIZED_PRESETS[normalizeLanguage(oldLang)];
  const toPack = LOCALIZED_PRESETS[normalizeLanguage(newLang)];
  if (!fromPack || !toPack || oldLang === newLang) return;

  for (const key of Object.keys(PRESET_TEMPLATES)) {
    const src = fromPack[key];
    const dst = toPack[key];
    if (!src || !dst) continue;

    if (state.title === src.title) {
      state.title = dst.title;
    }
    if (state.subtitle === src.subtitle) {
      state.subtitle = dst.subtitle;
    }
    state.prizes.forEach((p) => {
      const idx = src.names.indexOf(p.name);
      if (idx !== -1 && dst.names[idx]) {
        p.name = dst.names[idx];
      }
    });
  }
}

/**
 * 创建首次启动或恢复出厂设置时的默认应用状态。
 * @param {string} [lang] 指定语言代码；缺省时自动探测系统语言
 * @returns {AppState}
 */
export function createDefaultState(lang) {
  const language = normalizeLanguage(lang || detectDefaultLanguage());
  const base = getLocalizedPreset('gala', language);
  return {
    language,
    title: base.title,
    subtitle: base.subtitle,
    soundEnabled: true,
    spinDuration: 5800,
    outOfStockMode: 'dim',
    showProbabilityOnMain: false,
    celebrationEnabled: true,
    adminUsername: 'admin',
    adminPassword: '1234',
    prizes: base.prizes,
    history: [],
  };
}
