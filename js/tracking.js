/* WIHA HOME — nạp mã theo dõi (pixel) từ phần Cài đặt trong quản trị.
   File này chỉ chạy trên các trang công khai, KHÔNG chạy ở trang quản trị
   để không đếm nhầm lượt xem của chính nhân viên. */

(async () => {
  let cfg;
  try {
    cfg = await (await fetch("/api/tracking")).json();
  } catch {
    return; // Không lấy được cấu hình thì thôi, web vẫn chạy bình thường
  }
  if (!cfg || !cfg.enabled) return;

  /* ---------- Google Analytics 4 ---------- */
  if (cfg.ga4) {
    const s = document.createElement("script");
    s.async = true;
    s.src = "https://www.googletagmanager.com/gtag/js?id=" + encodeURIComponent(cfg.ga4);
    document.head.appendChild(s);

    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    window.gtag("js", new Date());
    window.gtag("config", cfg.ga4);
  }

  /* ---------- Google Tag Manager ---------- */
  if (cfg.gtm) {
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({ "gtm.start": new Date().getTime(), event: "gtm.js" });
    const s = document.createElement("script");
    s.async = true;
    s.src = "https://www.googletagmanager.com/gtm.js?id=" + encodeURIComponent(cfg.gtm);
    document.head.appendChild(s);

    const noscript = document.createElement("noscript");
    const iframe = document.createElement("iframe");
    iframe.src = "https://www.googletagmanager.com/ns.html?id=" + encodeURIComponent(cfg.gtm);
    iframe.height = "0";
    iframe.width = "0";
    iframe.style.display = "none";
    iframe.style.visibility = "hidden";
    noscript.appendChild(iframe);
    document.body.insertBefore(noscript, document.body.firstChild);
  }

  /* ---------- Meta (Facebook) Pixel ---------- */
  if (cfg.facebook) {
    !(function (f, b, e, v, n, t, s) {
      if (f.fbq) return;
      n = f.fbq = function () {
        n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments);
      };
      if (!f._fbq) f._fbq = n;
      n.push = n; n.loaded = !0; n.version = "2.0"; n.queue = [];
      t = b.createElement(e); t.async = !0; t.src = v;
      s = b.getElementsByTagName(e)[0];
      s.parentNode.insertBefore(t, s);
    })(window, document, "script", "https://connect.facebook.net/en_US/fbevents.js");

    window.fbq("init", cfg.facebook);
    window.fbq("track", "PageView");
  }

  /* ---------- TikTok Pixel ---------- */
  if (cfg.tiktok) {
    !(function (w, d, t) {
      w.TiktokAnalyticsObject = t;
      const ttq = (w[t] = w[t] || []);
      ttq.methods = ["page","track","identify","instances","debug","on","off","once","ready","alias","group","enableCookie","disableCookie"];
      ttq.setAndDefer = function (obj, method) {
        obj[method] = function () {
          obj.push([method].concat(Array.prototype.slice.call(arguments, 0)));
        };
      };
      for (let i = 0; i < ttq.methods.length; i++) ttq.setAndDefer(ttq, ttq.methods[i]);
      ttq.instance = function (id) {
        const inst = ttq._i[id] || [];
        for (let i = 0; i < ttq.methods.length; i++) ttq.setAndDefer(inst, ttq.methods[i]);
        return inst;
      };
      ttq.load = function (id, opts) {
        const url = "https://analytics.tiktok.com/i18n/pixel/events.js";
        ttq._i = ttq._i || {}; ttq._i[id] = []; ttq._i[id]._u = url;
        ttq._t = ttq._t || {}; ttq._t[id] = +new Date();
        ttq._o = ttq._o || {}; ttq._o[id] = opts || {};
        const script = d.createElement("script");
        script.type = "text/javascript"; script.async = true;
        script.src = url + "?sdkid=" + id + "&lib=" + t;
        const first = d.getElementsByTagName("script")[0];
        first.parentNode.insertBefore(script, first);
      };
      ttq.load(cfg.tiktok);
      ttq.page();
    })(window, document, "ttq");
  }

  /* ---------- Mã tự dán ---------- */
  // innerHTML không tự chạy <script>, nên phải tạo lại thẻ script thủ công
  function injectHtml(html, target, atTop = false) {
    if (!html) return;
    const tpl = document.createElement("template");
    tpl.innerHTML = html;
    const nodes = [...tpl.content.childNodes];
    const frag = document.createDocumentFragment();

    nodes.forEach((node) => {
      if (node.tagName === "SCRIPT") {
        const s = document.createElement("script");
        [...node.attributes].forEach((a) => s.setAttribute(a.name, a.value));
        s.textContent = node.textContent;
        frag.appendChild(s);
      } else {
        frag.appendChild(node.cloneNode(true));
      }
    });

    if (atTop && target.firstChild) target.insertBefore(frag, target.firstChild);
    else target.appendChild(frag);
  }

  injectHtml(cfg.headCode, document.head);
  injectHtml(cfg.bodyCode, document.body, true);
})();
