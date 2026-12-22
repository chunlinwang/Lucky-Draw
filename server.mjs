/**
 * @fileoverview 零依赖本地静态文件与局域网调试服务器。
 *
 * 用于在开发机上快速预览，并打印同一 Wi-Fi 下的局域网 IP，
 * 方便 iPad 和 Android 平板直接通过局域网访问体验。
 *
 * 启动方式：
 *   node server.mjs
 *   PORT=3000 node server.mjs   # 自定义监听端口
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8080;

/** 静态资源扩展名到 HTTP Content-Type 映射表 */
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/**
 * 枚举本机所有非回环 IPv4 局域网地址，便于在终端打印平板访问链接。
 * @returns {string[]}
 */
function getLanAddresses() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push(net.address);
      }
    }
  }
  return ips;
}

const server = http.createServer((req, res) => {
  const reqUrl = new URL(req.url || '/', `http://localhost:${PORT}`);
  let relPath = decodeURIComponent(reqUrl.pathname);
  if (relPath === '/') relPath = '/index.html';

  // 规范化路径并阻断目录穿越攻击（如 `../../etc/passwd`）
  const safePath = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
  const fullPath = path.join(__dirname, safePath);

  if (!fullPath.startsWith(__dirname)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(fullPath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }

    const ext = path.extname(fullPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      // HTML 与 JS 禁止强缓存以便本地修改实时生效，图标等资源缓存 1 小时
      'Cache-Control': ext === '.html' || ext === '.js' ? 'no-cache' : 'public, max-age=3600',
    });
    fs.createReadStream(fullPath).pipe(res);
  });
});

// 监听 0.0.0.0 以允许同局域网内的 iPad / Android 平板接入
server.listen(PORT, '0.0.0.0', () => {
  console.log('\n🎊 幸运大转盘 · 庆典抽奖服务已启动！\n');
  console.log(`  本机访问:   http://localhost:${PORT}`);
  const ips = getLanAddresses();
  if (ips.length > 0) {
    ips.forEach((ip) => {
      console.log(`  平板访问:   http://${ip}:${PORT}  (iPad / 安卓平板连同一 Wi-Fi 打开)`);
    });
  }
  console.log('\n按 Ctrl+C 可停止服务。\n');
});
