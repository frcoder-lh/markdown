/**
 * Markdown Online 离线缓存（替代已废弃的 AppCache）
 *
 * 修改任何静态资源后，请把 cacheName 的版本号加 1，否则用户会继续用旧缓存。
 */
var cacheName = "markdown-online-v11";

var precacheUrls = [
    "index.html",
    "out.html",
    "manifest.json",
    "css/fr-markdown.css",
    "js/fr-markdown.js",
    "js/ace.js",
    "js/ext-language_tools.js",
    "js/jquery-4.1.0.min.js",
    "js/marked.min.js",
    "js/highlight.min.js",
    "image/favicon.ico",
    "image/favicon-gray.png",
    "image/icon-192.png",
    "image/icon-512.png",
    "welcome.md"
];

// 安装：预缓存全部静态资源
self.addEventListener("install", function (event) {
    event.waitUntil(
        caches.open(cacheName).then(function (cache) {
            return cache.addAll(precacheUrls);
        }).then(function () {
            return self.skipWaiting();
        })
    );
});

// 激活：清掉旧版本缓存
self.addEventListener("activate", function (event) {
    event.waitUntil(
        caches.keys().then(function (keys) {
            return Promise.all(keys.map(function (key) {
                if (key !== cacheName) return caches.delete(key);
            }));
        }).then(function () {
            return self.clients.claim();
        })
    );
});

self.addEventListener("fetch", function (event) {
    var request = event.request;
    if (request.method !== "GET") return;

    var url = new URL(request.url);
    if (url.origin !== self.location.origin) return; // 跨域请求（如导入的文档地址）不拦截

    // 页面本身优先走网络，保证部署后刷新即可见到新版本
    if (request.mode === "navigate") {
        event.respondWith(networkFirst(request));
        return;
    }
    event.respondWith(cacheFirst(request));
});

function networkFirst(request) {
    return fetch(request).then(function (response) {
        if (response && response.ok) {
            var copy = response.clone();
            caches.open(cacheName).then(function (cache) {
                cache.put(request, copy);
            });
        }
        return response;
    }).catch(function () {
        return caches.match(request).then(function (cached) {
            return cached || caches.match("index.html");
        });
    });
}

function cacheFirst(request) {
    return caches.match(request).then(function (cached) {
        if (cached) return cached;
        return fetch(request).then(function (response) {
            if (response && response.ok) {
                var copy = response.clone();
                caches.open(cacheName).then(function (cache) {
                    cache.put(request, copy);
                });
            }
            return response;
        });
    });
}
