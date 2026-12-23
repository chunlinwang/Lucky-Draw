/**
 * @fileoverview PWA 离线缓存 Service Worker。
 *
 * 缓存策略：Network-First（网络优先，离线降级缓存）
 * - 在线时优先拉取最新版本并同步更新本地缓存，确保功能迭代可即时生效；
 * - 离线或弱网时自动命中本地 Cache Storage，保障展会/商场等断网场景正常抽奖。
 *
 * 维护提示：每次新增静态资源或发布重大更新时，请同步更新 `ASSETS` 列表并递增 `CACHE_NAME` 版本号。
 */

/** 缓存命名空间版本号（升级版本会在 activate 阶段自动清理旧缓存） */
const CACHE_NAME = 'lucky-wheel-festive-v3';

/** 首次安装时预缓存的核心静态资源清单 */
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './js/app.js',
  './js/i18n.js',
  './js/wheel.js',
  './js/audio.js',
  './js/confetti.js',
  './js/presets.js',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
];

// 安装阶段：预缓存所有静态资源并跳过等待，立即接管控制权
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

// 激活阶段：清理历史版本缓存，释放平板存储空间
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// 请求拦截：仅处理同源 GET 请求，在线优先取新并回写缓存，离线回退至本地缓存
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.status === 200) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return response;
      })
      .catch(() => caches.match(event.request).then((cached) => cached || caches.match('./index.html')))
  );
});
