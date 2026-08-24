/* WIHA BABY — render sản phẩm từ API + giỏ hàng + đặt hàng + menu mobile */

const CART_KEY = "bm_cart";
const PHONE_KEY = "bm_phone";
const UTM_KEY = "bm_utm_source";

/** Ghi nhớ nguồn khách bấm vào web, để gắn vào đơn hàng khi đặt (xem
 * "Nguồn" trên mỗi đơn trong Quản trị → Đơn hàng).
 *
 * - Link có gắn ?utm_source=... (dán vào link quảng cáo Facebook/TikTok/
 *   Zalo...) thì ưu tiên dùng, đè lên lần ghé trước — vì lần bấm quảng cáo
 *   gần nhất mới là cái quyết định đơn có ra hay không.
 * - Không có tag mà khách bấm từ trang khác tới (Facebook, Zalo, Google...)
 *   thì dùng luôn tên trang đó làm nguồn dự phòng, chỉ khi CHƯA từng ghi
 *   nhận nguồn nào (không muốn 1 lượt ghé lại từ chính web mình đè mất
 *   nguồn gốc đã ghi nhận trước đó).
 * Gọi ngay khi tải trang, chạy trên mọi trang bán hàng vì main.js dùng chung. */
function captureUtmSource() {
  const params = new URLSearchParams(location.search);
  const utmSource = params.get("utm_source");

  if (utmSource) {
    localStorage.setItem(
      UTM_KEY,
      JSON.stringify({
        source: utmSource.slice(0, 60),
        medium: (params.get("utm_medium") || "").slice(0, 60),
        campaign: (params.get("utm_campaign") || "").slice(0, 100),
      })
    );
    // Ghi nhận 1 lượt click cho link UTM này, để Quản trị thấy được lượt
    // click chưa chắc đã ra đơn (không phải quảng cáo nào cũng chuyển đổi).
    const body = JSON.stringify({ source: utmSource.slice(0, 60) });
    if (navigator.sendBeacon) {
      navigator.sendBeacon("/api/track/utm-click", new Blob([body], { type: "application/json" }));
    } else {
      fetch("/api/track/utm-click", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => {});
    }
    return;
  }

  if (!localStorage.getItem(UTM_KEY) && document.referrer && !document.referrer.includes(location.host)) {
    try {
      const refHost = new URL(document.referrer).hostname.replace(/^www\./, "");
      localStorage.setItem(UTM_KEY, JSON.stringify({ source: refHost, medium: "referral", campaign: "" }));
    } catch {
      // referrer không parse được thành URL hợp lệ thì bỏ qua, không có nguồn cũng không sao
    }
  }
}
captureUtmSource();

function getUtmSource() {
  try {
    return JSON.parse(localStorage.getItem(UTM_KEY) || "null");
  } catch {
    return null;
  }
}

function readCart() {
  try {
    return JSON.parse(localStorage.getItem(CART_KEY)) || [];
  } catch {
    return [];
  }
}

function saveCart(cart) {
  localStorage.setItem(CART_KEY, JSON.stringify(cart));
}

function formatVnd(n) {
  return n.toLocaleString("vi-VN") + "đ";
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

// Bí danh cho các trang khác dùng
const escHtml = esc;
const escAttr = esc;

/** Thêm nút 👁️ ẩn/hiện cho một ô mật khẩu. Gọi được nhiều lần trên cùng một ô
    mà không lặp nút — dùng cho mọi ô type="password" trên trang, kể cả những
    ô dựng bằng JS (modal đăng nhập/đăng ký…). */
function addPasswordToggle(input) {
  if (!input || input.dataset.pwToggle) return;
  input.dataset.pwToggle = "1";
  const wrap = document.createElement("div");
  wrap.className = "pw-field";
  input.parentNode.insertBefore(wrap, input);
  wrap.appendChild(input);
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "pw-toggle";
  btn.setAttribute("aria-label", "Hiện/ẩn mật khẩu");
  btn.textContent = "👁️";
  btn.addEventListener("click", () => {
    const showing = input.type === "text";
    input.type = showing ? "password" : "text";
    btn.textContent = showing ? "👁️" : "🙈";
  });
  wrap.appendChild(btn);
}

/** Quét toàn trang, gắn nút ẩn/hiện cho mọi ô mật khẩu đang có — gọi lại được
    an toàn sau khi có modal mới vừa dựng thêm ô mật khẩu. */
function addAllPasswordToggles() {
  document.querySelectorAll('input[type="password"]').forEach(addPasswordToggle);
}

/** Bỏ dấu + chữ thường, để gõ "bim sua" vẫn tìm ra "bỉm sữa". */
function noAccent(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    // đ/Đ không tách được bằng NFD nên đổi tay
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase();
}

/* Lấy mã video từ mọi kiểu link YouTube (watch, youtu.be, shorts, embed) */
function youtubeId(url) {
  if (!url) return "";
  const m = String(url).match(
    /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/
  );
  return m ? m[1] : "";
}

/* Dựng nội dung có ảnh chèn giữa chữ.
   Trong đoạn văn, viết [anh1] [anh2]… để đặt ảnh đúng chỗ mình muốn.
   Ảnh nào không được nhắc tới thì xếp thành lưới ở cuối. */
function richTextHtml(text, images = []) {
  const used = new Set();

  const body = String(text || "")
    .split(/\n\s*\n/)
    .filter((b) => b.trim())
    .map((block) => {
      const inner = block
        .split(/(\[anh\d+\])/g)
        .map((part) => {
          const m = part.match(/^\[anh(\d+)\]$/);
          if (!m) return esc(part).replace(/\n/g, "<br>");
          const i = Number(m[1]) - 1;
          if (!images[i]) return ""; // Nhắc ảnh không tồn tại thì bỏ qua
          used.add(i);
          return `<img class="content-img" src="${esc(images[i])}" alt="" loading="lazy" />`;
        })
        .join("");

      // Đoạn chỉ có ảnh thì không bọc trong <p>
      return /^(\s*<img[^>]*>\s*)+$/.test(inner) ? inner : `<p>${inner}</p>`;
    })
    .join("");

  const rest = images.filter((_, i) => !used.has(i));
  const restHtml = rest.length
    ? `<div class="content-images">${rest
        .map((src) => `<img src="${esc(src)}" alt="" loading="lazy" />`)
        .join("")}</div>`
    : "";

  return body + restHtml;
}

/* ---------- Render thẻ sản phẩm ---------- */

/** Nhãn giá của thẻ: "Từ 245.000đ" khi chưa chọn, "320.000đ 350.000đ" khi đã chọn. */
function cardPriceHtml(price, oldPrice, prefix = "") {
  const old = oldPrice ? ` <small>${formatVnd(oldPrice)}</small>` : "";
  return prefix + formatVnd(price) + old;
}

/** Còn bán được không? stock rỗng nghĩa là shop không theo dõi tồn -> bán thoải mái. */
function inStock(x) {
  return (x?.stock ?? null) !== 0;
}

/** Sản phẩm hết hàng hẳn: có phân loại thì mọi phân loại đều hết. */
function productSoldOut(p) {
  const variants = p.variants || [];
  return variants.length ? variants.every((v) => !inStock(v)) : !inStock(p);
}

/**
 * Các ô trên dải phân loại của thẻ sản phẩm.
 *  - Có nhóm (2 tầng kiểu Shopee): mỗi ô là một lựa chọn của tầng 1 (VD từng
 *    màu), giá là mức thấp nhất trong các tổ hợp của màu đó.
 *  - Không có nhóm: mỗi ô là một phân loại phẳng (dữ liệu cũ).
 */
function cardVariantChoices(p) {
  const variants = p.variants || [];
  const tier1 = (p.variantGroups || [])[0];

  if (!tier1) {
    return variants.map((v) => ({
      param: `v=${encodeURIComponent(v.id)}`,
      label: v.name,
      image: v.image || "",
      price: v.price,
      oldPrice: v.oldPrice || null,
      from: false,
      soldOut: !inStock(v),
    }));
  }

  return tier1.options
    .map((o) => {
      const combos = variants.filter((v) => (v.optIds || [])[0] === o.id);
      if (!combos.length) return null; // Lựa chọn chưa điền giá tổ hợp nào
      const prices = combos.map((v) => v.price);
      const low = Math.min(...prices);
      return {
        param: `o=${encodeURIComponent(o.id)}`,
        label: o.name,
        image: o.image || "",
        price: low,
        // Nhiều size cùng một màu mà giá khác nhau thì hiện "Từ …"
        oldPrice: combos.length === 1 ? combos[0].oldPrice || null : null,
        from: Math.max(...prices) !== low,
        soldOut: combos.every((v) => !inStock(v)),
      };
    })
    .filter(Boolean);
}

function productCardHtml(p) {
  const link = `san-pham-chi-tiet.html?id=${encodeURIComponent(p.id)}`;
  const cover = (p.images || [])[0];

  const thumbInner = cover
    ? `<img src="${esc(cover)}" alt="${esc(p.name)}" loading="lazy" />`
    : p.bag
      ? `<svg style="--bag:${esc(p.bag)}"><use href="#bag"/></svg>`
      : esc(p.emoji || "🛍️");

  // Có phân loại (màu/size…) thì hiện giá thấp nhất kiểu "Từ 245.000đ"
  const variants = p.variants || [];
  const lowest = variants.length ? Math.min(...variants.map((v) => v.price)) : 0;
  const priceHtml = variants.length
    ? cardPriceHtml(lowest, null, "Từ ")
    : cardPriceHtml(p.price, p.oldPrice);

  const tag = p.tag ? `<div class="product-tag">${esc(p.tag)}</div>` : "";
  const hasVideo = youtubeId(p.video) ? '<span class="card-video-badge">🎥</span>' : "";

  // Dải phân loại ngay trên thẻ — bấm để xem nhanh giá & ảnh của từng loại mà
  // không phải mở trang chi tiết. Loại chưa có ảnh riêng thì hiện nhãn chữ, để
  // dải không thành mấy ô ảnh bìa giống hệt nhau.
  const choices = cardVariantChoices(p);
  const variantStrip = choices.length
    ? `<div class="card-variants" role="group" aria-label="Phân loại">
         ${choices
           .map((c) => {
             const inner = c.image
               ? `<img src="${esc(c.image)}" alt="" loading="lazy" />`
               : `<span>${esc(c.label)}</span>`;
             const title = c.soldOut ? `${c.label} — hết hàng` : c.label;
             return `<button type="button" class="card-variant${c.image ? "" : " is-text"}${c.soldOut ? " sold-out" : ""}"
                       data-param="${escAttr(c.param)}" data-img="${escAttr(c.image)}"
                       data-price="${c.price}" data-old="${c.oldPrice || ""}"
                       data-from="${c.from ? "1" : ""}" data-vname="${escAttr(c.label)}"
                       data-soldout="${c.soldOut ? "1" : ""}"
                       title="${escAttr(title)}" aria-label="${escAttr(title)}">${inner}</button>`;
           })
           .join("")}
       </div>`
    : "";

  // Có phân loại thì bắt khách vào trang chi tiết để chọn màu/size trước,
  // không cho thêm giỏ thẳng từ lưới (không biết chọn cái nào)
  const soldOut = productSoldOut(p);
  const actionBtn = soldOut
    ? `<span class="card-soldout">Hết hàng</span>`
    : variants.length
      ? `<a class="choose-variant" href="${link}">Chọn phân loại</a>`
      : `<div class="card-actions">
           <button class="add-cart">Thêm vào giỏ</button>
           <button type="button" class="buy-now">Đặt ngay</button>
         </div>`;

  // Gộp sẵn phần chữ để lọc lúc tìm kiếm — đã bỏ dấu nên gõ không dấu vẫn ra
  const searchText = noAccent(
    [p.name, p.tag, p.shortDesc, ...(p.variants || []).map((v) => v.name)].filter(Boolean).join(" ")
  );

  return `
    <div class="product-card${soldOut ? " is-soldout" : ""}" data-cat="${esc(p.cat)}" data-id="${esc(p.id)}"
         data-name="${esc(p.name)}" data-price="${p.price}" data-emoji="${esc(p.emoji || "🛍️")}"
         data-cover="${escAttr(cover || "")}" data-link="${escAttr(link)}"
         data-search="${escAttr(searchText)}"
         data-from="${lowest || ""}">
      <a class="product-thumb thumb-${esc(p.thumb || "cream")}${cover ? " has-photo" : ""}" href="${link}">
        ${thumbInner}${hasVideo}
        ${soldOut ? '<span class="soldout-badge">Hết hàng</span>' : ""}
      </a>
      <div class="product-info">
        ${tag}
        <h3><a href="${link}">${esc(p.name)}</a></h3>
        <div class="product-price">${priceHtml}</div>
        ${variantStrip}
        ${actionBtn}
      </div>
    </div>`;
}

/* Chọn nhanh phân loại ngay trên thẻ: đổi ảnh + giá, và mang lựa chọn đó
   sang trang chi tiết. Bấm lại loại đang chọn thì bỏ chọn, về "Từ …". */
document.addEventListener("click", (e) => {
  const btn = e.target.closest(".card-variant");
  if (!btn) return;

  const card = btn.closest(".product-card");
  const strip = btn.closest(".card-variants");
  const priceEl = card.querySelector(".product-price");
  const mainImg = card.querySelector(".product-thumb img");
  const cta = card.querySelector(".choose-variant");
  const cover = card.dataset.cover;

  const wasActive = btn.classList.contains("active");
  strip.querySelectorAll(".card-variant").forEach((b) => b.classList.remove("active"));

  if (wasActive) {
    priceEl.innerHTML = cardPriceHtml(Number(card.dataset.from), null, "Từ ");
    if (mainImg && cover) mainImg.src = cover;
    if (cta) {
      cta.href = card.dataset.link;
      cta.textContent = "Chọn phân loại";
    }
    return;
  }

  btn.classList.add("active");
  priceEl.innerHTML = cardPriceHtml(
    Number(btn.dataset.price),
    Number(btn.dataset.old) || null,
    btn.dataset.from ? "Từ " : ""
  );
  if (mainImg && btn.dataset.img) mainImg.src = btn.dataset.img;
  else if (mainImg && cover) mainImg.src = cover;
  if (cta) {
    cta.href = `${card.dataset.link}&${btn.dataset.param}`;
    // Còn tầng 2 phải chọn (giá còn dải "Từ …") thì đừng hứa "Mua" ngay
    cta.textContent = btn.dataset.from ? `Chọn tiếp — ${btn.dataset.vname}` : `Mua ${btn.dataset.vname}`;
  }
});

/** Nạp danh mục từ server và vẽ chip lọc trên trang sản phẩm (nếu có). */
async function loadCategoryChips() {
  const filterBar = document.getElementById("filter-bar");
  if (!filterBar) return;
  try {
    const cats = await (await fetch("/api/categories")).json();
    filterBar.insertAdjacentHTML(
      "beforeend",
      cats
        .map((c) => `<button class="chip" data-cat="${esc(c.id)}">${esc(c.icon)} ${esc(c.label)}</button>`)
        .join("")
    );
  } catch {
    // Nạp lỗi thì chỉ còn chip "Tất cả" có sẵn trong HTML, vẫn dùng được
  }
}

/* ================== CÁC PHẦN TRÊN TRANG CHỦ ==================
   Shop tự bật/tắt và sửa chữ từng phần ở tab 🏠 Trang chủ trong quản trị.
   Nạp lỗi thì giữ nguyên nội dung tĩnh có sẵn trong index.html. */

let homeCfg = null;

/** Đặt chữ cho một thẻ, bỏ qua nếu trang này không có thẻ đó. */
function setText(id, value) {
  const el = document.getElementById(id);
  if (el && value) el.textContent = value;
}

function showSection(id, on) {
  const el = document.getElementById(id);
  if (el) el.style.display = on ? "" : "none";
}

function hideSectionIfEmpty(id, count) {
  if (!count) showSection(id, false);
}

async function loadHomeConfig() {
  if (!document.getElementById("sec-usp")) return; // Không phải trang chủ
  try {
    homeCfg = await (await fetch("/api/homepage")).json();
  } catch {
    /* Giữ nội dung tĩnh sẵn có */
  }
}

function applyHomeConfig() {
  if (!homeCfg) return;
  const c = homeCfg;

  // 4 ô cam kết. {freeship} tự thay bằng mức miễn phí ship shop đang đặt.
  showSection("sec-usp", c.usp.on);
  if (c.usp.on && (c.usp.items || []).length) {
    document.getElementById("usp-grid").innerHTML = c.usp.items
      .map(
        (it) => `
        <div class="usp-item">
          <span class="usp-icon">${esc(it.icon || "")}</span>
          <div>
            <b>${esc(String(it.title || "").replace(/\{freeship\}/g, freeshipBadge()))}</b>
            ${it.sub ? `<small>${esc(it.sub)}</small>` : ""}
          </div>
        </div>`
      )
      .join("");
  }

  showSection("danh-muc", c.cats.on);
  setText("cats-title", c.cats.title);
  setText("cats-sub", c.cats.sub);

  showSection("noi-bat", c.featured.on);
  setText("featured-title", c.featured.title);
  setText("featured-sub", c.featured.sub);

  showSection("live", c.live.on);
  setText("live-badge", c.live.badge);
  setText("live-title", c.live.title);
  setText("live-text", c.live.text);
  const liveBtn = document.getElementById("live-btn");
  if (liveBtn) {
    liveBtn.textContent = c.live.btnText || liveBtn.textContent;
    if (c.live.btnLink) liveBtn.href = c.live.btnLink;
    liveBtn.style.display = c.live.btnText ? "" : "none";
  }

  showSection("combo", c.combo.on);
  setText("combo-title", c.combo.title);
  setText("combo-sub", c.combo.sub);

  showSection("cam-nang", c.guide.on);
  setText("guide-title", c.guide.title);
  setText("guide-text", c.guide.text);
  setText("guide-card-title", c.guide.cardTitle);
  const guideBtn = document.getElementById("guide-btn");
  if (guideBtn) {
    guideBtn.textContent = c.guide.btnText || guideBtn.textContent;
    if (c.guide.btnLink) guideBtn.href = c.guide.btnLink;
    guideBtn.style.display = c.guide.btnText ? "" : "none";
  }
  if ((c.guide.items || []).length) {
    document.getElementById("guide-items").innerHTML = c.guide.items
      .map((x) => `<li>${esc(x)}</li>`)
      .join("");
  }

  showSection("join", c.join.on);
  setText("join-icon", c.join.icon);
  setText("join-title", c.join.title);
  setText("join-text", c.join.text);
  const joinBtn = document.getElementById("join-btn");
  if (joinBtn) {
    joinBtn.textContent = c.join.btnText || joinBtn.textContent;
    if (c.join.btnLink) joinBtn.href = c.join.btnLink;
    joinBtn.style.display = c.join.btnText ? "" : "none";
  }

  setText("reviews-title", c.reviews.title);
  setText("reviews-sub", c.reviews.sub);
}

/** Lưới danh mục ở trang chủ — lấy đúng danh mục shop đang có, không ghi cứng. */
async function loadHomeCats() {
  const grid = document.getElementById("cat-grid");
  if (!grid) return;
  let cats = [];
  try {
    cats = await (await fetch("/api/categories")).json();
  } catch {
    /* Bỏ qua, khối danh mục sẽ tự ẩn bên dưới */
  }
  grid.innerHTML = cats
    .map(
      (c) => `
      <a class="cat-card" href="san-pham.html?cat=${encodeURIComponent(c.id)}">
        <div class="cat-icon">${esc(c.icon)}</div>
        <h3>${esc(c.label)}</h3>
      </a>`
    )
    .join("");
  // Luôn có lối vào cẩm nang như trước
  grid.insertAdjacentHTML(
    "beforeend",
    `<a class="cat-card" href="cam-nang.html">
       <div class="cat-icon">📖</div>
       <h3>Cẩm nang mẹ</h3>
       <small>Checklist &amp; kinh nghiệm thật</small>
     </a>`
  );
}

/** Đánh giá thật của khách (đã được duyệt). Chưa có thì ẩn hẳn phần này. */
async function loadHomeReviews() {
  const grid = document.getElementById("home-review-grid");
  if (!grid) return;
  if (homeCfg && !homeCfg.reviews.on) return; // Đang tắt, giữ display:none sẵn

  let reviews = [];
  try {
    reviews = await (await fetch("/api/reviews")).json();
  } catch {
    return;
  }
  if (!reviews.length) return;

  grid.innerHTML = reviews
    .slice(0, 3)
    .map(
      (r) => `
      <div class="review-card">
        <div class="review-stars">${"★".repeat(r.stars || 5)}</div>
        <p>${esc(r.content)}</p>
        <div class="review-author">
          <span class="review-avatar">👩</span>
          <div><b>${esc(r.name)}</b><small>${esc((r.ts || "").slice(0, 10))}</small></div>
        </div>
      </div>`
    )
    .join("");
  showSection("reviews", true);
}

/** Tên sản phẩm chỉ hiện 2 dòng (xem CSS .product-info h3), tên dài bị cắt
 * thì thêm lớp mờ dần ở cuối — chỉ mờ đúng những thẻ thật sự bị cắt, tên
 * ngắn vừa 1-2 dòng thì để nguyên, không mờ oan. */
function markTruncatedTitles(grid) {
  grid.querySelectorAll(".product-info h3").forEach((h3) => {
    // -webkit-line-clamp luôn lệch vài px dù không cắt chữ (bo tròn dòng),
    // nên phải chừa dư hẳn nửa dòng chữ mới coi là thật sự bị cắt.
    const lineHeight = parseFloat(getComputedStyle(h3).lineHeight) || 20;
    h3.classList.toggle("is-truncated", h3.scrollHeight > h3.clientHeight + lineHeight / 2);
  });
}

async function loadProducts() {
  // Trang không có lưới sản phẩm nào thì khỏi gọi API cho nhẹ
  if (!document.querySelector("#featured-grid, #combo-grid, #product-grid")) return;

  await loadCategoryChips();

  let products = [];
  try {
    const res = await fetch("/api/products");
    products = await res.json();
  } catch {
    console.error("Không tải được danh sách sản phẩm");
  }

  // Trang chủ: sản phẩm nổi bật + combo, theo cấu hình shop đặt ở tab 🏠
  const featuredGrid = document.getElementById("featured-grid");
  if (featuredGrid) {
    const cfg = homeCfg?.featured || {};
    const chosen = (cfg.ids || [])
      .map((id) => products.find((p) => p.id === id))
      .filter(Boolean);
    // Chưa chọn tay sản phẩm nào thì lấy các sản phẩm có tick "Hiện ở trang chủ"
    const list = chosen.length ? chosen : products.filter((p) => p.featured);
    featuredGrid.innerHTML = list.slice(0, cfg.limit || 4).map(productCardHtml).join("");
    markTruncatedTitles(featuredGrid);
    hideSectionIfEmpty("noi-bat", list.length);
  }

  const comboGrid = document.getElementById("combo-grid");
  if (comboGrid) {
    const cfg = homeCfg?.combo || {};
    const cat = cfg.cat ?? "combo";
    const list = products.filter((p) => p.cat === cat);
    comboGrid.innerHTML = list.slice(0, cfg.limit || 3).map(productCardHtml).join("");
    markTruncatedTitles(comboGrid);
    // Danh mục đã bị xoá / chưa có sản phẩm nào thì ẩn hẳn, khỏi để khối trống
    hideSectionIfEmpty("combo", list.length);
  }

  // Trang sản phẩm: toàn bộ + lọc
  const productGrid = document.getElementById("product-grid");
  if (productGrid) {
    productGrid.innerHTML = products.map(productCardHtml).join("");
    markTruncatedTitles(productGrid);
    initFilter();
  }
}

/* ---------- Slide trang chủ ---------- */
function slideHtml(s, index) {
  const bg = s.image
    ? `<div class="slide-photo" style="background-image:url('${esc(s.image)}')"></div><div class="slide-shade"></div>`
    : `<div class="hero-walls"></div>`;

  const btns = [
    s.btnText && s.btnLink ? `<a class="btn btn-primary" href="${esc(s.btnLink)}">${esc(s.btnText)}</a>` : "",
    s.btn2Text && s.btn2Link ? `<a class="btn btn-outline" href="${esc(s.btn2Link)}">${esc(s.btn2Text)}</a>` : "",
  ].filter(Boolean).join("");

  return `
    <div class="hero-slide${index === 0 ? " active" : ""}${s.image ? " has-photo" : ""}"
         data-i="${index}" ${index === 0 ? "" : 'aria-hidden="true"'}>
      ${bg}
      <div class="hero-inner">
        ${s.image ? "" : '<div class="hero-garland">☁️ ☁️ ☁️</div>'}
        ${s.title ? `<h1 class="hero-neon">${esc(s.title)}${s.subtitle ? `<small>${esc(s.subtitle)}</small>` : ""}</h1>` : ""}
        ${s.text ? `<p class="lead">${esc(s.text)}</p>` : ""}
        ${btns ? `<div class="hero-ctas">${btns}</div>` : ""}
      </div>
    </div>`;
}

async function loadSlides() {
  const hero = document.getElementById("hero");
  if (!hero) return;

  let slides = [];
  try {
    slides = await (await fetch("/api/slides")).json();
  } catch {
    return; // Giữ nội dung dự phòng đang có sẵn trong HTML
  }
  if (!slides.length) return;

  const dots = slides.length > 1
    ? `<div class="slider-dots">${slides
        .map((_, i) => `<button class="slider-dot${i === 0 ? " active" : ""}" data-go="${i}"
                        aria-label="Slide ${i + 1}"></button>`)
        .join("")}</div>`
    : "";

  const arrows = slides.length > 1
    ? `<button class="slider-arrow prev" data-step="-1" aria-label="Slide trước">‹</button>
       <button class="slider-arrow next" data-step="1" aria-label="Slide sau">›</button>`
    : "";

  hero.innerHTML = `
    <div class="hero-slider">
      ${slides.map(slideHtml).join("")}
      ${arrows}
      ${dots}
    </div>`;

  if (slides.length < 2) return;

  const slideEls = [...hero.querySelectorAll(".hero-slide")];
  const dotEls = [...hero.querySelectorAll(".slider-dot")];
  let current = 0;
  let timer;

  function show(i) {
    current = (i + slideEls.length) % slideEls.length;
    slideEls.forEach((el, n) => {
      const on = n === current;
      el.classList.toggle("active", on);
      el.toggleAttribute("aria-hidden", !on);
    });
    dotEls.forEach((d, n) => d.classList.toggle("active", n === current));
  }

  // Người dùng tắt hiệu ứng chuyển động thì không tự chạy
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function play() {
    if (reduceMotion) return;
    stop();
    timer = setInterval(() => show(current + 1), 6000);
  }
  function stop() {
    clearInterval(timer);
  }

  hero.addEventListener("click", (e) => {
    const arrow = e.target.closest("[data-step]");
    const dot = e.target.closest("[data-go]");
    if (arrow) show(current + Number(arrow.dataset.step));
    else if (dot) show(Number(dot.dataset.go));
    else return;
    play(); // Bấm tay thì đếm lại từ đầu
  });

  // Dừng khi mẹ đang đọc, chạy lại khi rời chuột
  hero.addEventListener("mouseenter", stop);
  hero.addEventListener("mouseleave", play);

  play();
}

/* ---------- Phí vận chuyển ---------- */
// Mặc định dùng tạm trong lúc chờ tải cấu hình từ server
let shipCfg = { fee: 30000, freeFrom: 399000, note: "" };

function shipFeeFor(subtotal) {
  const fee = Number(shipCfg.fee) || 0;
  const freeFrom = Number(shipCfg.freeFrom) || 0;
  if (fee <= 0) return 0;
  if (freeFrom > 0 && subtotal >= freeFrom) return 0;
  return fee;
}

/** 399000 -> "399k" · 1290000 -> "1,29tr" — dùng cho dòng cam kết ở trang chủ */
function formatShort(n) {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(2).replace(/\.?0+$/, "").replace(".", ",") + "tr";
  if (n >= 1000) return Math.round(n / 1000) + "k";
  return String(n);
}

/** Câu ngắn về chính sách ship, dùng cho các nhãn cam kết trên web. */
function freeshipBadge() {
  const fee = Number(shipCfg.fee) || 0;
  const freeFrom = Number(shipCfg.freeFrom) || 0;
  if (fee <= 0) return "Freeship mọi đơn";
  if (freeFrom > 0) return `Freeship từ ${formatShort(freeFrom)}`;
  return `Phí giao ${formatShort(fee)}`;
}

/** Cập nhật mọi nhãn "Freeship từ …" trên trang cho khớp cấu hình thật.
    Gọi được nhiều lần — trang nào render động thì gọi lại sau khi render. */
function updateFreeshipLabels() {
  const label = freeshipBadge();

  // Ô cam kết ở trang chủ (có thêm dòng phụ)
  const usp = document.getElementById("usp-freeship");
  if (usp) usp.innerHTML = `<b>${label}</b><small>Giao nhanh toàn quốc</small>`;

  // Các nhãn nhỏ ở trang khác, ví dụ trang chi tiết sản phẩm
  document.querySelectorAll("[data-freeship]").forEach((el) => {
    el.textContent = `🚚 ${label}`;
  });
}

async function loadShipping() {
  try {
    shipCfg = { ...shipCfg, ...(await (await fetch("/api/shipping")).json()) };
  } catch {
    /* Giữ mặc định, giỏ hàng vẫn chạy */
  }
  updateFreeshipLabels();
  renderCart();
}

/* ---------- Logo thương hiệu (tuỳ chọn — mặc định dùng emoji 🧸) ---------- */
async function loadLogo() {
  let logo = "";
  try {
    ({ logo } = await (await fetch("/api/branding")).json());
  } catch {
    return; // Giữ logo emoji mặc định đang có sẵn trong HTML
  }
  if (!logo) return;
  document.querySelectorAll(".logo .logo-badge").forEach((el) => {
    el.innerHTML = `<img src="${esc(logo)}" alt="" />`;
  });
}

/* ---------- Giỏ hàng ---------- */
const cartItemsEl = document.getElementById("cart-items");
const cartTotalEl = document.getElementById("cart-total");
const cartShipEl = document.getElementById("cart-ship");
const cartGrandEl = document.getElementById("cart-grand");
const freeshipHintEl = document.getElementById("freeship-hint");
const cartCountEl = document.getElementById("cart-count");
const cartDiscountLineEl = document.getElementById("cart-discount-line");
const cartDiscountEl = document.getElementById("cart-discount");
const couponBoxEl = document.getElementById("coupon-box");

function cartTotal() {
  return readCart().reduce((s, it) => s + it.price * it.qty, 0);
}

/** Cập nhật các dòng tiền + lời nhắc mua thêm để được freeship. */
function renderMoneyLines(subtotal, empty) {
  cartTotalEl.textContent = formatVnd(subtotal);

  if (empty) {
    if (cartShipEl) cartShipEl.textContent = "—";
    if (cartGrandEl) cartGrandEl.textContent = "0đ";
    if (freeshipHintEl) freeshipHintEl.classList.add("hidden");
    if (couponBoxEl) couponBoxEl.classList.add("hidden");
    if (cartDiscountLineEl) cartDiscountLineEl.classList.add("hidden");
    return;
  }
  if (couponBoxEl) couponBoxEl.classList.remove("hidden");

  const ship = shipFeeFor(subtotal);
  const discount = Math.min((couponInfo && couponInfo.discount) || 0, subtotal);

  if (cartShipEl) {
    cartShipEl.innerHTML = ship === 0
      ? '<span class="free-ship">Miễn phí 🎉</span>'
      : formatVnd(ship);
  }
  if (cartDiscountLineEl) cartDiscountLineEl.classList.toggle("hidden", !discount);
  if (cartDiscountEl) cartDiscountEl.textContent = "−" + formatVnd(discount);
  if (cartGrandEl) cartGrandEl.textContent = formatVnd(Math.max(0, subtotal - discount) + ship);

  // Chưa được miễn phí thì ghi rõ mốc miễn phí là bao nhiêu
  if (freeshipHintEl) {
    freeshipHintEl.innerHTML = freeshipNote(ship);
    freeshipHintEl.classList.toggle("hidden", !freeshipNote(ship));
  }
}

/** Câu trong ngoặc nói mốc miễn phí — chỉ hiện khi đơn đang phải trả phí ship. */
function freeshipNote(ship) {
  const freeFrom = Number(shipCfg.freeFrom) || 0;
  if (ship <= 0 || freeFrom <= 0) return "";
  return `(Miễn phí giao hàng cho đơn hàng từ ${formatVnd(freeFrom)})`;
}

function renderCart() {
  const cart = readCart();

  cartCountEl.textContent = cart.reduce((s, it) => s + it.qty, 0);

  if (cart.length === 0) {
    cartItemsEl.innerHTML =
      '<div class="cart-empty"><div class="big">🧺</div>Giỏ còn trống —<br>mẹ chọn món đầu tiên cho bé nhé!</div>';
    renderMoneyLines(0, true);
    return;
  }

  cartItemsEl.innerHTML = cart
    .map(
      (it) => `
      <div class="cart-item" data-id="${esc(it.id)}">
        <span class="cart-item-thumb">${esc(it.emoji)}</span>
        <div class="cart-item-info">
          <b>${esc(it.name)}</b>
          <small>${formatVnd(it.price)}</small>
        </div>
        <div class="qty-controls">
          <button class="qty-minus" aria-label="Giảm">−</button>
          <span>${it.qty}</span>
          <button class="qty-plus" aria-label="Tăng">+</button>
        </div>
      </div>`
    )
    .join("");

  renderMoneyLines(cartTotal(), false);
  syncCoupon();
}

/* ---------- Mã giảm giá ---------- */
const COUPON_KEY = "bm_coupon";
let couponInfo = null; // {ok, code, type, value, discount} — kết quả xác thực gần nhất từ server
let couponSyncSeq = 0;

function readCouponCode() {
  return localStorage.getItem(COUPON_KEY) || "";
}

function saveCouponCode(code) {
  if (code) localStorage.setItem(COUPON_KEY, code);
  else localStorage.removeItem(COUPON_KEY);
}

function couponMsg(text, isError) {
  const el = document.getElementById("coupon-msg");
  if (!el) return;
  el.textContent = text || "";
  el.classList.toggle("hidden", !text);
  el.classList.toggle("err", !!isError);
}

function renderCouponUI() {
  const row = document.getElementById("coupon-row");
  const applied = document.getElementById("coupon-applied");
  const codeEl = document.getElementById("coupon-applied-code");
  if (!row || !applied) return;
  if (couponInfo && couponInfo.ok) {
    row.classList.add("hidden");
    applied.classList.remove("hidden");
    if (codeEl) codeEl.textContent = couponInfo.code;
  } else {
    row.classList.remove("hidden");
    applied.classList.add("hidden");
  }
}

/** Xác thực lại mã đang lưu mỗi khi giỏ hàng đổi (subtotal thay đổi có thể
    làm mã không còn đủ điều kiện, hoặc mã đã hết hạn/hết lượt lúc nào đó).
    Chạy nền, không chặn renderCart(). */
async function syncCoupon() {
  const code = readCouponCode();
  if (!code) {
    couponInfo = null;
    renderCouponUI();
    return;
  }
  const seq = ++couponSyncSeq;
  try {
    const res = await fetch("/api/coupons/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, subtotal: cartTotal() }),
    });
    const data = await res.json().catch(() => ({}));
    if (seq !== couponSyncSeq) return; // giỏ hàng đã đổi tiếp trong lúc chờ, bỏ kết quả cũ
    if (!res.ok) throw new Error(data.detail || "Mã không hợp lệ");
    couponInfo = data;
  } catch {
    if (seq !== couponSyncSeq) return;
    couponInfo = null;
    saveCouponCode("");
  }
  renderCouponUI();
  if (readCart().length) renderMoneyLines(cartTotal(), false);
}

async function applyCouponCode(rawCode) {
  const code = String(rawCode || "").trim().toUpperCase();
  if (!code) return;
  const btn = document.getElementById("coupon-apply-btn");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Đang kiểm tra…";
  }
  try {
    const res = await fetch("/api/coupons/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, subtotal: cartTotal() }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || "Mã không hợp lệ");
    couponInfo = data;
    saveCouponCode(data.code);
    couponMsg(`Áp dụng thành công, giảm ${formatVnd(data.discount)} 🎉`, false);
    renderCouponUI();
    renderMoneyLines(cartTotal(), false);
    const input = document.getElementById("coupon-input");
    if (input) input.value = "";
  } catch (err) {
    couponMsg(err.message || "Mã không hợp lệ", true);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Áp dụng";
    }
  }
}

function removeCoupon() {
  couponInfo = null;
  saveCouponCode("");
  couponMsg("", false);
  renderCouponUI();
  renderMoneyLines(cartTotal(), false);
}

document.getElementById("coupon-apply-btn")?.addEventListener("click", () => {
  applyCouponCode(document.getElementById("coupon-input").value);
});
document.getElementById("coupon-input")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    applyCouponCode(e.target.value);
  }
});
document.getElementById("coupon-remove-btn")?.addEventListener("click", removeCoupon);

function addToCart(item, qty = 1) {
  const cart = readCart();
  const add = Math.max(1, Number(qty) || 1);
  const found = cart.find((it) => it.id === item.id);
  if (found) found.qty += add;
  else cart.push({ ...item, qty: add });
  saveCart(cart);
  renderCart();
}

function changeQty(id, delta) {
  let cart = readCart();
  const found = cart.find((it) => it.id === id);
  if (!found) return;
  found.qty += delta;
  if (found.qty <= 0) cart = cart.filter((it) => it.id !== id);
  saveCart(cart);
  renderCart();
}

/* ---------- Toast ---------- */
const toastEl = document.getElementById("toast");
let toastTimer;

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("show"), 2200);
}

/* ---------- Drawer ---------- */
const drawer = document.getElementById("cart-drawer");
const overlay = document.getElementById("cart-overlay");

function openCart() {
  drawer.classList.add("open");
  overlay.classList.add("open");
}

function closeCart() {
  drawer.classList.remove("open");
  overlay.classList.remove("open");
}

document.getElementById("cart-open").addEventListener("click", openCart);
document.getElementById("cart-close").addEventListener("click", closeCart);
overlay.addEventListener("click", closeCart);

/* ---------- Thêm vào giỏ (uỷ quyền sự kiện vì thẻ render động) ---------- */
document.addEventListener("click", (e) => {
  const btn = e.target.closest(".add-cart");
  if (!btn) return;
  const card = btn.closest(".product-card");
  addToCart({
    id: card.dataset.id,
    name: card.dataset.name,
    price: parseInt(card.dataset.price, 10),
    emoji: card.dataset.emoji || "🛍️",
  });
  btn.textContent = "Đã thêm ✓";
  btn.classList.add("added");
  setTimeout(() => {
    btn.textContent = "Thêm vào giỏ";
    btn.classList.remove("added");
  }, 1400);
  showToast("Đã thêm vào giỏ 🧡");
});

/* ---------- Đặt ngay (chỉ đặt đúng 1 sản phẩm này, không đụng giỏ hàng) ---------- */
document.addEventListener("click", (e) => {
  const btn = e.target.closest(".buy-now");
  if (!btn) return;
  const card = btn.closest(".product-card");
  openBuyNow({ id: card.dataset.id, price: parseInt(card.dataset.price, 10), qty: 1 });
});

/* ---------- Nút +/− trong giỏ ---------- */
cartItemsEl.addEventListener("click", (e) => {
  const row = e.target.closest(".cart-item");
  if (!row) return;
  if (e.target.classList.contains("qty-plus")) changeQty(row.dataset.id, 1);
  if (e.target.classList.contains("qty-minus")) changeQty(row.dataset.id, -1);
});

/* ---------- Tài khoản khách hàng (đăng ký/đăng nhập) ---------- */
const CUSTOMER_TOKEN_KEY = "bm_customer_token";
let currentCustomer = null;
let pendingAuthAction = null; // Hàm chạy tiếp sau khi đăng nhập/đăng ký thành công (VD: quay tiếp)

function renderAccountUI() {
  const btn = document.getElementById("account-btn");
  if (btn) btn.classList.toggle("logged-in", !!currentCustomer);
  // Vòng quay & modal đặt hàng tự cập nhật giao diện theo sự kiện này,
  // khỏi phải gọi thẳng qua lại giữa các phần
  document.dispatchEvent(new CustomEvent("bm-account-changed"));
}

async function fetchCustomerMe() {
  const token = localStorage.getItem(CUSTOMER_TOKEN_KEY);
  if (!token) {
    currentCustomer = null;
    renderAccountUI();
    return;
  }
  try {
    const res = await fetch("/api/customers/me", { headers: { "x-customer-token": token } });
    if (!res.ok) throw new Error();
    currentCustomer = await res.json();
  } catch {
    currentCustomer = null;
    localStorage.removeItem(CUSTOMER_TOKEN_KEY);
  }
  renderAccountUI();
}

function setCustomerSession(token, customer) {
  localStorage.setItem(CUSTOMER_TOKEN_KEY, token);
  if (customer) {
    currentCustomer = customer;
    renderAccountUI();
  } else {
    fetchCustomerMe();
  }
}

function clearCustomerSession() {
  const token = localStorage.getItem(CUSTOMER_TOKEN_KEY);
  localStorage.removeItem(CUSTOMER_TOKEN_KEY);
  currentCustomer = null;
  renderAccountUI();
  if (token) {
    fetch("/api/customers/logout", { method: "POST", headers: { "x-customer-token": token } }).catch(() => {});
  }
}

function buildAuthModal() {
  const wrap = document.createElement("div");
  wrap.className = "modal-overlay";
  wrap.id = "auth-modal";
  wrap.innerHTML = `
    <div class="modal">
      <div class="modal-head">
        <h3>Tài khoản của mẹ 🧡</h3>
        <button class="cart-close" id="auth-close" aria-label="Đóng">✕</button>
      </div>
      <div class="auth-tabs">
        <button type="button" class="auth-tab active" data-mode="login">Đăng nhập</button>
        <button type="button" class="auth-tab" data-mode="register">Tạo tài khoản</button>
      </div>
      <form id="auth-login-form">
        <label>SĐT / Email / Username <input name="identifier" required autocomplete="username" /></label>
        <label>Mật khẩu <input name="password" type="password" required autocomplete="current-password" /></label>
        <button type="submit" class="btn btn-primary" style="width:100%">Đăng nhập</button>
        <button type="button" class="auth-link-btn" id="auth-forgot-link">Quên mật khẩu?</button>
        <p class="form-msg hidden" id="auth-login-msg"></p>
      </form>
      <form id="auth-forgot-form" class="hidden">
        <p style="color:var(--ink-soft); font-size:0.88rem; margin:-6px 0 14px">Nhập email đã đăng ký, mẹ sẽ nhận được link đặt lại mật khẩu.</p>
        <label>Email <input name="email" type="email" required /></label>
        <button type="submit" class="btn btn-primary" style="width:100%">Gửi link đặt lại mật khẩu</button>
        <button type="button" class="auth-link-btn" id="auth-back-to-login">← Quay lại đăng nhập</button>
        <p class="form-msg hidden" id="auth-forgot-msg"></p>
      </form>
      <form id="auth-register-form" class="hidden">
        <label>Họ tên <input name="name" required /></label>
        <label>Số điện thoại <input name="phone" type="tel" required pattern="[0-9 +().\-]{9,20}" placeholder="09xx xxx xxx" /></label>
        <label>Email <input name="email" type="email" required /></label>
        <label>Username <input name="username" required pattern="[A-Za-z0-9_]{3,20}" placeholder="không phân biệt hoa/thường" /></label>
        <label>Mật khẩu <input name="password" type="password" required minlength="6" placeholder="Ít nhất 6 ký tự" /></label>
        <button type="submit" class="btn btn-primary" style="width:100%">Tạo tài khoản</button>
        <p class="form-msg hidden" id="auth-register-msg"></p>
      </form>
    </div>`;
  document.body.appendChild(wrap);

  const loginForm = wrap.querySelector("#auth-login-form");
  const registerForm = wrap.querySelector("#auth-register-form");
  const forgotForm = wrap.querySelector("#auth-forgot-form");
  const tabs = wrap.querySelectorAll(".auth-tab");

  function switchMode(mode) {
    tabs.forEach((t) => t.classList.toggle("active", t.dataset.mode === mode));
    loginForm.classList.toggle("hidden", mode !== "login");
    registerForm.classList.toggle("hidden", mode !== "register");
    forgotForm.classList.add("hidden");
  }
  tabs.forEach((t) => t.addEventListener("click", () => switchMode(t.dataset.mode)));

  wrap.querySelector("#auth-forgot-link").addEventListener("click", () => {
    tabs.forEach((t) => t.classList.remove("active"));
    loginForm.classList.add("hidden");
    registerForm.classList.add("hidden");
    forgotForm.classList.remove("hidden");
  });
  wrap.querySelector("#auth-back-to-login").addEventListener("click", () => switchMode("login"));

  wrap.addEventListener("click", (e) => {
    if (e.target === wrap) wrap.classList.remove("open");
  });
  wrap.querySelector("#auth-close").addEventListener("click", () => wrap.classList.remove("open"));

  function runPendingAction() {
    const cb = pendingAuthAction;
    pendingAuthAction = null;
    if (cb) cb();
  }

  loginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target;
    const data = Object.fromEntries(new FormData(form));
    const msgEl = wrap.querySelector("#auth-login-msg");
    const btn = form.querySelector('button[type="submit"]');
    msgEl.classList.add("hidden");
    btn.disabled = true;
    btn.textContent = "Đang đăng nhập…";
    try {
      const res = await fetch("/api/customers/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(result.detail || "Sai thông tin đăng nhập");
      setCustomerSession(result.token, result.customer);
      wrap.classList.remove("open");
      form.reset();
      showToast(`Chào mừng ${result.customer.name} quay lại 🧡`);
      runPendingAction();
    } catch (err) {
      msgEl.textContent = err.message || "Đăng nhập chưa được, thử lại nhé";
      msgEl.classList.remove("hidden");
    } finally {
      btn.disabled = false;
      btn.textContent = "Đăng nhập";
    }
  });

  forgotForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target;
    const data = Object.fromEntries(new FormData(form));
    const msgEl = wrap.querySelector("#auth-forgot-msg");
    const btn = form.querySelector('button[type="submit"]');
    msgEl.classList.add("hidden");
    btn.disabled = true;
    btn.textContent = "Đang gửi…";
    try {
      await fetch("/api/customers/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      // Server luôn báo thành công dù email có tài khoản hay không, tránh lộ
      // email nào đã đăng ký — chỉ báo lỗi khi thật sự không kết nối được
      msgEl.textContent = "Nếu email này có tài khoản, mẹ sẽ nhận được link đặt lại mật khẩu trong ít phút. Nhớ kiểm tra cả mục Spam nhé.";
      msgEl.classList.remove("hidden");
      msgEl.classList.add("ok");
      form.reset();
    } catch {
      msgEl.textContent = "Không kết nối được, mẹ kiểm tra mạng rồi thử lại nhé";
      msgEl.classList.remove("hidden", "ok");
    } finally {
      btn.disabled = false;
      btn.textContent = "Gửi link đặt lại mật khẩu";
    }
  });

  registerForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target;
    const data = Object.fromEntries(new FormData(form));
    const msgEl = wrap.querySelector("#auth-register-msg");
    const btn = form.querySelector('button[type="submit"]');
    msgEl.classList.add("hidden");
    btn.disabled = true;
    btn.textContent = "Đang tạo…";
    try {
      const res = await fetch("/api/customers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(result.detail || "Tạo tài khoản chưa được, thử lại nhé");
      setCustomerSession(result.token, result.customer);
      wrap.classList.remove("open");
      form.reset();
      showToast(`Chào mừng ${result.name} đến với WIHA BABY 🎉`);
      runPendingAction();
    } catch (err) {
      msgEl.textContent = err.message || "Tạo tài khoản chưa được, thử lại nhé";
      msgEl.classList.remove("hidden");
    } finally {
      btn.disabled = false;
      btn.textContent = "Tạo tài khoản";
    }
  });

  return wrap;
}

const authModal = buildAuthModal();

/** Mở modal đăng nhập/đăng ký. Truyền onSuccess để chạy tiếp một hành động
    ngay sau khi khách đăng nhập/đăng ký xong (VD: quay vòng quay). */
function openAuthModal(mode, onSuccess) {
  pendingAuthAction = onSuccess || null;
  authModal.querySelectorAll(".auth-tab").forEach((t) => t.classList.toggle("active", t.dataset.mode === mode));
  authModal.querySelector("#auth-login-form").classList.toggle("hidden", mode !== "login");
  authModal.querySelector("#auth-register-form").classList.toggle("hidden", mode !== "register");
  authModal.querySelector("#auth-forgot-form").classList.add("hidden");
  authModal.classList.add("open");
}

/* ---------- Đổi mật khẩu (khách đã đăng nhập) ---------- */
function buildChangePasswordModal() {
  const wrap = document.createElement("div");
  wrap.className = "modal-overlay";
  wrap.id = "change-pw-modal";
  wrap.innerHTML = `
    <div class="modal">
      <div class="modal-head">
        <h3>Đổi mật khẩu 🔑</h3>
        <button class="cart-close" id="change-pw-close" aria-label="Đóng">✕</button>
      </div>
      <form id="change-pw-form">
        <label>Mật khẩu hiện tại <input name="current" type="password" required autocomplete="current-password" /></label>
        <label>Mật khẩu mới <input name="new" type="password" required minlength="6" placeholder="Ít nhất 6 ký tự" autocomplete="new-password" /></label>
        <button type="submit" class="btn btn-primary" style="width:100%">Đổi mật khẩu</button>
        <button type="button" class="auth-link-btn" id="change-pw-forgot-link">Quên mật khẩu hiện tại?</button>
        <p class="form-msg hidden" id="change-pw-msg"></p>
      </form>
    </div>`;
  document.body.appendChild(wrap);

  const form = wrap.querySelector("#change-pw-form");
  const msgEl = wrap.querySelector("#change-pw-msg");

  wrap.addEventListener("click", (e) => {
    if (e.target === wrap) wrap.classList.remove("open");
  });
  wrap.querySelector("#change-pw-close").addEventListener("click", () => wrap.classList.remove("open"));

  wrap.querySelector("#change-pw-forgot-link").addEventListener("click", () => {
    wrap.classList.remove("open");
    openAuthModal("login");
    authModal.querySelector("#auth-forgot-link").click();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    const btn = form.querySelector('button[type="submit"]');
    msgEl.classList.add("hidden");
    btn.disabled = true;
    btn.textContent = "Đang lưu…";
    try {
      const res = await fetch("/api/customers/change-password", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-customer-token": localStorage.getItem(CUSTOMER_TOKEN_KEY) || "",
        },
        body: JSON.stringify(data),
      });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(result.detail || "Đổi mật khẩu chưa được, thử lại nhé");
      wrap.classList.remove("open");
      form.reset();
      showToast("Đã đổi mật khẩu ✓");
    } catch (err) {
      msgEl.textContent = err.message || "Đổi mật khẩu chưa được, thử lại nhé";
      msgEl.classList.remove("hidden");
    } finally {
      btn.disabled = false;
      btn.textContent = "Đổi mật khẩu";
    }
  });

  return wrap;
}

const changePwModal = buildChangePasswordModal();

/* ---------- Lịch sử đơn hàng (khách đã đăng nhập) ---------- */
const ORDER_STATUS_LABELS = {
  moi: "Mới",
  "xac-nhan": "Đã xác nhận",
  "da-gui": "Đã gửi hàng",
  "da-nhan": "Đã giao xong",
  huy: "Đã huỷ",
};

function buildOrderHistoryModal() {
  const wrap = document.createElement("div");
  wrap.className = "modal-overlay";
  wrap.id = "order-history-modal";
  wrap.innerHTML = `
    <div class="modal" style="width:min(560px,100%)">
      <div class="modal-head">
        <h3>Lịch sử đơn hàng 🧾</h3>
        <button class="cart-close" id="order-history-close" aria-label="Đóng">✕</button>
      </div>
      <div class="order-history-list" id="order-history-list"></div>
    </div>`;
  document.body.appendChild(wrap);

  wrap.addEventListener("click", (e) => {
    if (e.target === wrap) wrap.classList.remove("open");
  });
  wrap.querySelector("#order-history-close").addEventListener("click", () => wrap.classList.remove("open"));

  return wrap;
}

const orderHistoryModal = buildOrderHistoryModal();

async function openOrderHistory() {
  if (!currentCustomer) return;
  const listEl = orderHistoryModal.querySelector("#order-history-list");
  listEl.innerHTML = '<div class="order-history-empty">Đang tải…</div>';
  orderHistoryModal.classList.add("open");
  try {
    const res = await fetch("/api/orders/mine", {
      headers: { "x-customer-token": localStorage.getItem(CUSTOMER_TOKEN_KEY) || "" },
    });
    const orders = await res.json();
    if (!res.ok || !Array.isArray(orders) || !orders.length) {
      listEl.innerHTML = '<div class="order-history-empty">Mẹ chưa có đơn hàng nào đặt qua tài khoản này.</div>';
      return;
    }
    listEl.innerHTML = orders
      .map((o) => {
        const itemsText = (o.items || []).map((it) => `${esc(it.name)} × ${it.qty}`).join(", ");
        return `
        <div class="order-history-item">
          <div class="order-history-top">
            <b>${esc(o.id)}</b>
            <span class="order-status status-${esc(o.status)}">${esc(ORDER_STATUS_LABELS[o.status] || o.status)}</span>
          </div>
          <div class="order-history-date">${esc(o.ts)}</div>
          <div class="order-history-items">${itemsText}</div>
          ${o.discount ? `<div class="order-history-items">Giảm giá: −${formatVnd(o.discount)}${o.couponCode ? ` (${esc(o.couponCode)})` : ""}</div>` : ""}
          <div class="order-history-total">Tổng: <b>${formatVnd(o.total)}</b></div>
        </div>`;
      })
      .join("");
  } catch {
    listEl.innerHTML = '<div class="order-history-empty">Tải lịch sử chưa được, thử lại sau nhé.</div>';
  }
}

/* ---------- Nút tài khoản trên header ---------- */
const accountBtn = document.getElementById("account-btn");
let accountMenuEl = null;

function closeAccountMenu() {
  accountMenuEl?.remove();
  accountMenuEl = null;
}

accountBtn?.addEventListener("click", () => {
  if (!currentCustomer) {
    openAuthModal("login");
    return;
  }
  if (accountMenuEl) {
    closeAccountMenu();
    return;
  }
  accountMenuEl = document.createElement("div");
  accountMenuEl.className = "account-menu open";
  accountMenuEl.innerHTML = `
    <div class="who">👋 ${esc(currentCustomer.name)}</div>
    <div class="sub">@${esc(currentCustomer.username)}</div>
    <button type="button" id="account-order-history-btn">Lịch sử đơn hàng</button>
    <button type="button" id="account-change-pw-btn">Đổi mật khẩu</button>
    <button type="button" id="account-logout-btn">Đăng xuất</button>`;
  document.body.appendChild(accountMenuEl);
  const r = accountBtn.getBoundingClientRect();
  accountMenuEl.style.top = `${r.bottom + 8}px`;
  accountMenuEl.style.right = `${window.innerWidth - r.right}px`;
  accountMenuEl.querySelector("#account-order-history-btn").addEventListener("click", () => {
    closeAccountMenu();
    openOrderHistory();
  });
  accountMenuEl.querySelector("#account-change-pw-btn").addEventListener("click", () => {
    closeAccountMenu();
    changePwModal.querySelector("#change-pw-form").reset();
    changePwModal.querySelector("#change-pw-msg").classList.add("hidden");
    changePwModal.classList.add("open");
  });
  accountMenuEl.querySelector("#account-logout-btn").addEventListener("click", () => {
    clearCustomerSession();
    closeAccountMenu();
    showToast("Đã đăng xuất");
  });
});

document.addEventListener("click", (e) => {
  if (accountMenuEl && !accountMenuEl.contains(e.target) && e.target !== accountBtn) closeAccountMenu();
});

/* ---------- Form đặt hàng ---------- */
function buildCheckoutModal() {
  const wrap = document.createElement("div");
  wrap.className = "modal-overlay";
  wrap.id = "checkout-modal";
  wrap.innerHTML = `
    <div class="modal">
      <div class="modal-head">
        <h3>Đặt hàng 🧡</h3>
        <button class="cart-close" id="modal-close" aria-label="Đóng">✕</button>
      </div>
      <div class="checkout-account-row" id="checkout-account-row"></div>
      <form id="order-form">
        <label>Tên của mẹ/bố *<input name="name" required placeholder="VD: Mẹ Bống" /></label>
        <label>Số điện thoại *<input name="phone" required placeholder="09xx xxx xxx" pattern="[0-9 +().-]{8,15}" /></label>
        <label>Địa chỉ nhận hàng *<input name="address" required placeholder="Số nhà, đường, phường, tỉnh/thành" /></label>
        <label>Ghi chú<textarea name="note" rows="2" placeholder="VD: Giao giờ hành chính"></textarea></label>
        <div class="modal-money">
          <div class="cart-line"><span>Tạm tính</span><span id="modal-sub"></span></div>
          <div class="cart-line"><span>Phí giao hàng</span><span id="modal-ship"></span></div>
          <div class="freeship-hint hidden" id="modal-ship-note"></div>
          <div class="cart-line discount-line hidden" id="modal-discount-line"><span>Giảm giá<span class="coupon-code-tag" id="modal-coupon-code"></span></span><span id="modal-discount"></span></div>
          <div class="cart-total" style="margin:6px 0 0"><span>Tổng cộng</span><span id="modal-total"></span></div>
        </div>
        <button type="submit" class="btn btn-primary" style="width:100%">Xác nhận đặt hàng</button>
        <div class="cart-note">Nhận hàng kiểm tra rồi mới thanh toán (COD).</div>
      </form>
    </div>`;
  document.body.appendChild(wrap);

  wrap.addEventListener("click", (e) => {
    if (e.target === wrap) {
      wrap.classList.remove("open");
      buyNowItems = null;
    }
  });
  wrap.querySelector("#modal-close").addEventListener("click", () => {
    wrap.classList.remove("open");
    buyNowItems = null;
  });

  const accountRow = wrap.querySelector("#checkout-account-row");
  const form = wrap.querySelector("#order-form");

  function renderCheckoutAccountRow() {
    if (currentCustomer) {
      accountRow.innerHTML = `👋 Xin chào, <b>${esc(currentCustomer.name)}</b> <button type="button" id="checkout-logout-link">(không phải mẹ? Đăng xuất)</button>`;
      accountRow.querySelector("#checkout-logout-link").addEventListener("click", () => clearCustomerSession());
      if (!form.name.value) form.name.value = currentCustomer.name;
      if (!form.phone.value) form.phone.value = currentCustomer.phone;
    } else {
      accountRow.innerHTML = `Có tài khoản? <button type="button" id="checkout-login-link">Đăng nhập</button> để lưu thông tin — không bắt buộc, đặt hàng luôn cũng được`;
      accountRow.querySelector("#checkout-login-link").addEventListener("click", () => openAuthModal("login"));
    }
  }
  renderCheckoutAccountRow();
  document.addEventListener("bm-account-changed", renderCheckoutAccountRow);
  wrap.renderCheckoutAccountRow = renderCheckoutAccountRow;

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    // "Đặt ngay" đặt đúng 1 món đó thôi, không đụng tới giỏ hàng đang có sẵn
    const isBuyNow = !!buyNowItems;
    const items = isBuyNow ? buyNowItems : readCart().map((it) => ({ id: it.id, qty: it.qty }));
    const couponCode = !isBuyNow && couponInfo && couponInfo.ok ? couponInfo.code : "";
    const customerToken = localStorage.getItem(CUSTOMER_TOKEN_KEY);
    const utm = getUtmSource();

    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    submitBtn.textContent = "Đang gửi đơn…";

    try {
      const res = await fetch("/api/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(customerToken ? { "x-customer-token": customerToken } : {}),
        },
        body: JSON.stringify({
          ...data,
          items,
          couponCode,
          ...(utm ? { utmSource: utm.source, utmMedium: utm.medium, utmCampaign: utm.campaign } : {}),
        }),
      });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(result.detail || "Gửi đơn chưa được, mẹ thử lại giúp mình nhé 🙏");
      if (data.phone) localStorage.setItem(PHONE_KEY, data.phone);
      if (!isBuyNow) {
        localStorage.removeItem(CART_KEY);
        saveCouponCode("");
        couponInfo = null;
        renderCart();
        closeCart();
      }
      buyNowItems = null;
      wrap.classList.remove("open");
      form.reset();
      showToast(`Đã nhận đơn ${result.id} 🎉 Tụi mình sẽ gọi xác nhận sớm!`);
    } catch (err) {
      showToast(err.message || "Gửi đơn chưa được, mẹ thử lại giúp mình nhé 🙏");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Xác nhận đặt hàng";
    }
  });

  return wrap;
}

const checkoutModal = buildCheckoutModal();

// "Đặt ngay" đặt đúng 1 sản phẩm, không đụng tới giỏ hàng đang có sẵn — khác
// null nghĩa là đang ở chế độ này, submit sẽ chỉ gửi đúng món này lên
let buyNowItems = null;

/** Đổ số tiền (tạm tính/ship/giảm giá/tổng) vào modal rồi mở lên. Dùng chung
 * cho cả "Đặt hàng" (từ giỏ, có áp mã) và "Đặt ngay" (1 món, không áp mã vì
 * không có ô nhập mã trong luồng này). */
function openCheckoutModal(sub, { allowCoupon = true } = {}) {
  checkoutModal.renderCheckoutAccountRow();
  const ship = shipFeeFor(sub);
  const discount = allowCoupon ? Math.min((couponInfo && couponInfo.discount) || 0, sub) : 0;
  document.getElementById("modal-sub").textContent = formatVnd(sub);
  document.getElementById("modal-ship").innerHTML =
    ship === 0 ? '<span class="free-ship">Miễn phí 🎉</span>' : formatVnd(ship);
  const noteEl = document.getElementById("modal-ship-note");
  noteEl.innerHTML = freeshipNote(ship);
  noteEl.classList.toggle("hidden", !freeshipNote(ship));
  const discLine = document.getElementById("modal-discount-line");
  discLine.classList.toggle("hidden", !discount);
  document.getElementById("modal-discount").textContent = "−" + formatVnd(discount);
  document.getElementById("modal-coupon-code").textContent = discount ? `(${couponInfo.code})` : "";
  document.getElementById("modal-total").textContent = formatVnd(Math.max(0, sub - discount) + ship);
  checkoutModal.classList.add("open");
}

document.getElementById("checkout-btn").addEventListener("click", () => {
  if (readCart().length === 0) {
    showToast("Giỏ đang trống, mẹ chọn món trước nhé 🧺");
    return;
  }
  buyNowItems = null;
  openCheckoutModal(cartTotal());
});

/** Gọi từ nút "Đặt ngay" — mở thẳng form đặt hàng cho đúng 1 sản phẩm này,
 * không thêm vào giỏ, không đụng tới các món khác đang có sẵn trong giỏ. */
function openBuyNow(item) {
  const qty = Math.max(1, Number(item.qty) || 1);
  buyNowItems = [{ id: item.id, qty }];
  openCheckoutModal(item.price * qty, { allowCoupon: false });
}

/* ---------- Lọc danh mục (trang sản phẩm) ---------- */
/* Lọc theo danh mục + tìm kiếm theo tên. Hai cái này áp dụng cùng lúc: đang ở
   danh mục nào thì tìm trong danh mục đó. Địa chỉ ?cat=… và ?q=… đều dùng được
   để chia sẻ link. */
function initFilter() {
  const filterBar = document.getElementById("filter-bar");
  if (!filterBar) return;

  const chips = filterBar.querySelectorAll(".chip");
  const searchBox = document.getElementById("product-search");
  const clearBtn = document.getElementById("search-clear");
  const emptyMsg = document.getElementById("search-empty");
  let cat = "all";

  function apply() {
    const typed = (searchBox?.value || "").trim();
    const q = noAccent(typed);
    let shown = 0;

    document.querySelectorAll("#product-grid .product-card").forEach((card) => {
      const okCat = cat === "all" || card.dataset.cat === cat;
      const okQuery = !q || (card.dataset.search || "").includes(q);
      const show = okCat && okQuery;
      card.style.display = show ? "" : "none";
      if (show) shown++;
    });

    chips.forEach((c) => c.classList.toggle("active", c.dataset.cat === cat));
    clearBtn?.classList.toggle("hidden", !typed);

    if (emptyMsg) {
      emptyMsg.classList.toggle("hidden", shown > 0);
      // textContent nên chữ khách gõ vào không thể thành thẻ HTML
      emptyMsg.textContent = typed
        ? `Không có sản phẩm nào khớp “${typed}”. Mẹ thử từ khác nhé!`
        : "Danh mục này chưa có sản phẩm nào.";
    }
  }

  chips.forEach((chip) =>
    chip.addEventListener("click", () => {
      cat = chip.dataset.cat;
      apply();
    })
  );

  searchBox?.addEventListener("input", apply);
  clearBtn?.addEventListener("click", () => {
    searchBox.value = "";
    apply();
    searchBox.focus();
  });

  const params = new URLSearchParams(location.search);
  const urlCat = params.get("cat");
  if (urlCat && filterBar.querySelector(`.chip[data-cat="${urlCat}"]`)) cat = urlCat;
  if (searchBox && params.get("q")) searchBox.value = params.get("q");
  apply();
}

/* ---------- Chân trang ----------
   Shop tự sửa ở tab ⚙️ Cài đặt. Trang chi tiết sản phẩm và trang bài viết chỉ
   có dòng cuối, không có 3 cột — nên phần nào không có thì bỏ qua. */
async function loadFooter() {
  const grid = document.getElementById("footer-grid");
  const bottom = document.getElementById("footer-bottom");
  if (!grid && !bottom) return;

  let cfg;
  try {
    cfg = await (await fetch("/api/footer")).json();
  } catch {
    return; // Giữ nguyên nội dung tĩnh có sẵn
  }

  if (bottom && cfg.bottom) bottom.textContent = cfg.bottom;
  if (!grid) return;

  // Cột đầu (logo + giới thiệu) giữ nguyên, chỉ thay đoạn chữ
  const gioiThieu = grid.querySelector("div:first-child p");
  if (gioiThieu && cfg.about) gioiThieu.textContent = cfg.about;

  // Xoá các cột cũ rồi dựng lại theo cấu hình
  [...grid.children].slice(1).forEach((el) => el.remove());
  grid.insertAdjacentHTML(
    "beforeend",
    (cfg.cols || [])
      .map(
        (c) => `
        <div>
          ${c.title ? `<h4>${esc(c.title)}</h4>` : ""}
          ${(c.links || []).map((l) => `<a href="${escAttr(l.url || "#")}">${esc(l.text)}</a>`).join("")}
        </div>`
      )
      .join("")
  );
}

/* ---------- Nút liên hệ nổi ----------
   Nút tròn nổi trên mọi trang bán hàng, bấm bung ra các kênh liên hệ.
   Khách kéo được sang chỗ khác nếu thấy vướng, chỗ đã kéo nhớ cho lần sau. */

const CONTACT_POS_KEY = "wh_contact_pos";

async function loadContactWidget() {
  let cfg;
  try {
    cfg = await (await fetch("/api/contact")).json();
  } catch {
    return; // Không lấy được thì thôi, web vẫn chạy bình thường
  }
  if (!cfg?.on) return;

  const kenh = [
    cfg.phone && { href: `tel:${cfg.phone}`, icon: "📞", ten: "Gọi điện", cls: "goi" },
    cfg.messenger && { href: cfg.messenger, icon: "💬", ten: "Messenger", cls: "mess", moiTab: true },
    cfg.zalo && { href: cfg.zalo, icon: "Z", ten: "Zalo", cls: "zalo", moiTab: true },
  ].filter(Boolean);
  if (!kenh.length) return; // Chưa khai kênh nào thì khỏi hiện nút rỗng

  const fab = document.createElement("div");
  fab.className = "contact-fab";
  fab.innerHTML = `
    <div class="contact-items">
      ${kenh
        .map(
          (k) => `
        <a class="contact-item ${k.cls}" href="${esc(k.href)}"
           ${k.moiTab ? 'target="_blank" rel="noopener"' : ""}>
          <span class="ci-icon">${esc(k.icon)}</span><span>${esc(k.ten)}</span>
        </a>`
        )
        .join("")}
    </div>
    <button class="contact-toggle" type="button" aria-expanded="false" aria-label="Liên hệ với shop">
      <span class="ct-mo">📞</span><span class="ct-dong">✕</span>
    </button>`;
  document.body.appendChild(fab);

  const nut = fab.querySelector(".contact-toggle");

  /** Đặt nút vào toạ độ, luôn kéo lại cho nằm trong màn hình. */
  function datViTri(left, top) {
    const r = fab.getBoundingClientRect();
    const maxL = Math.max(8, window.innerWidth - r.width - 8);
    const maxT = Math.max(8, window.innerHeight - r.height - 8);
    const l = Math.min(Math.max(8, left), maxL);
    const t = Math.min(Math.max(8, top), maxT);
    fab.style.left = `${l}px`;
    fab.style.top = `${t}px`;
    // Nút nằm nửa dưới thì menu bung lên trên cho khỏi lọt khỏi màn hình
    fab.classList.toggle("bung-len", t + r.height / 2 > window.innerHeight / 2);
  }

  function viTriMacDinh() {
    const r = fab.getBoundingClientRect();
    datViTri(window.innerWidth - r.width - 18, window.innerHeight - r.height - 18);
  }

  let daLuu = null;
  try {
    daLuu = JSON.parse(localStorage.getItem(CONTACT_POS_KEY));
  } catch {
    /* Chỗ cũ hỏng thì dùng chỗ mặc định */
  }
  if (daLuu && Number.isFinite(daLuu.left) && Number.isFinite(daLuu.top)) datViTri(daLuu.left, daLuu.top);
  else viTriMacDinh();

  /* ---- Kéo thả ---- */
  let dangKeo = false;
  let daDiChuyen = false;
  let batX = 0;
  let batY = 0;
  let goc = { left: 0, top: 0 };

  /** Bắt/nhả con trỏ có thể ném lỗi (chuột nhả ngoài cửa sổ, id lạ…). Ném ở đây
      mà không bọc thì đoạn bên dưới không chạy, bấm nút không ra menu. */
  function batConTro(fn, id) {
    try {
      nut[fn]?.(id);
    } catch {
      /* Không bắt được thì kéo vẫn chạy bằng toạ độ, bỏ qua */
    }
  }

  nut.addEventListener("pointerdown", (e) => {
    dangKeo = true;
    daDiChuyen = false;
    batX = e.clientX;
    batY = e.clientY;
    const r = fab.getBoundingClientRect();
    goc = { left: r.left, top: r.top };
    batConTro("setPointerCapture", e.pointerId);
  });

  nut.addEventListener("pointermove", (e) => {
    if (!dangKeo) return;
    const dx = e.clientX - batX;
    const dy = e.clientY - batY;
    // Ngón tay rung vài pixel vẫn tính là bấm, không phải kéo
    if (!daDiChuyen && Math.hypot(dx, dy) < 6) return;
    if (!daDiChuyen) {
      daDiChuyen = true;
      fab.classList.add("dang-keo");
      fab.classList.remove("open"); // Đang kéo thì thu menu lại
    }
    datViTri(goc.left + dx, goc.top + dy);
  });

  function ketThucKeo(e) {
    if (!dangKeo) return;
    dangKeo = false;
    batConTro("releasePointerCapture", e.pointerId);
    fab.classList.remove("dang-keo");

    if (daDiChuyen) {
      const r = fab.getBoundingClientRect();
      localStorage.setItem(CONTACT_POS_KEY, JSON.stringify({ left: r.left, top: r.top }));
      return; // Vừa kéo xong thì đừng bung menu ra
    }
    const mo = fab.classList.toggle("open");
    nut.setAttribute("aria-expanded", String(mo));
  }

  nut.addEventListener("pointerup", ketThucKeo);
  nut.addEventListener("pointercancel", ketThucKeo);

  // Bấm ra ngoài thì thu menu lại
  document.addEventListener("click", (e) => {
    if (!fab.contains(e.target)) {
      fab.classList.remove("open");
      nut.setAttribute("aria-expanded", "false");
    }
  });

  // Xoay ngang màn hình / đổi cỡ cửa sổ thì kéo nút về lại trong màn
  window.addEventListener("resize", () => {
    const r = fab.getBoundingClientRect();
    datViTri(r.left, r.top);
  });
}

/* ---------- Menu mobile ---------- */
document.getElementById("menu-toggle").addEventListener("click", () => {
  document.getElementById("nav").classList.toggle("open");
  // Menu và ô tìm bung ra cùng chỗ (ngay dưới thanh đầu trang) nên chỉ mở một cái
  document.getElementById("header-search")?.classList.remove("open");
});

/* ---------- Tìm kiếm trên thanh đầu trang (có ở mọi trang) ----------
   Máy tính: ô tìm hiện luôn trong thanh đầu trang.
   Điện thoại: chỉ hiện nút 🔎, bấm mới mở ô ra cho khỏi chật thanh trên. */
const headerSearch = document.getElementById("header-search");
if (headerSearch) {
  const headerInput = document.getElementById("header-search-input");

  // Vào bằng link ?q=… thì điền sẵn để khách thấy mình đang tìm từ gì
  const urlQuery = new URLSearchParams(location.search).get("q");
  if (urlQuery) headerInput.value = urlQuery;

  document.getElementById("search-toggle").addEventListener("click", () => {
    const opened = headerSearch.classList.toggle("open");
    if (opened) headerInput.focus();
    // Mở ô tìm thì đóng menu, hai cái cùng bung ra sẽ che nhau
    document.getElementById("nav").classList.remove("open");
  });

  headerSearch.addEventListener("submit", (e) => {
    e.preventDefault();
    const q = headerInput.value.trim();
    if (!q) {
      headerInput.focus();
      return;
    }

    // Đang ở trang sản phẩm thì lọc ngay tại chỗ, khỏi tải lại trang
    const pageSearch = document.getElementById("product-search");
    if (pageSearch) {
      pageSearch.value = q;
      pageSearch.dispatchEvent(new Event("input"));
      headerSearch.classList.remove("open");
      document.querySelector(".filter-bar")?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    location.href = `san-pham.html?q=${encodeURIComponent(q)}`;
  });
}

/* ---------- Tra cứu mã đã lưu (chỉ khách đã đăng nhập mới có mã để tra) ---------- */
function buildLookupModal() {
  const wrap = document.createElement("div");
  wrap.className = "modal-overlay";
  wrap.id = "lookup-modal";
  wrap.innerHTML = `
    <div class="modal">
      <div class="modal-head">
        <h3>Mã đã lưu của mẹ 🎁</h3>
        <button class="cart-close" id="lookup-close" aria-label="Đóng">✕</button>
      </div>
      <div class="lookup-results" id="lookup-results"></div>
    </div>`;
  document.body.appendChild(wrap);

  wrap.addEventListener("click", (e) => {
    if (e.target === wrap) wrap.classList.remove("open");
  });
  wrap.querySelector("#lookup-close").addEventListener("click", () => wrap.classList.remove("open"));

  wrap.querySelector("#lookup-results").addEventListener("click", async (e) => {
    const btn = e.target.closest(".lookup-use-btn");
    if (!btn) return;
    saveCouponCode(btn.dataset.code);
    wrap.classList.remove("open");
    await syncCoupon();
    openCart();
    if (couponInfo && couponInfo.ok) couponMsg(`Đã áp dụng mã ${couponInfo.code} 🎉`, false);
  });

  return wrap;
}

const lookupModal = buildLookupModal();

/** Tra cứu thẳng theo SĐT tài khoản đang đăng nhập — không hỏi lại số điện
    thoại nữa vì web đã biết. Chỉ gọi được khi đã đăng nhập (nút gọi tới đây
    đã ẩn sẵn với khách chưa có tài khoản, xem updateCouponLookupVisibility). */
async function openLookupModal() {
  if (!currentCustomer) return;
  const resultsEl = lookupModal.querySelector("#lookup-results");
  resultsEl.innerHTML = '<div class="lookup-empty">Đang tra…</div>';
  lookupModal.classList.add("open");
  try {
    const res = await fetch("/api/coupons/lookup", {
      headers: { "x-customer-token": localStorage.getItem(CUSTOMER_TOKEN_KEY) || "" },
    });
    const list = await res.json();
    if (!res.ok || !Array.isArray(list) || !list.length) {
      resultsEl.innerHTML = '<div class="lookup-empty">Mẹ chưa có mã nào được lưu.</div>';
      return;
    }
    resultsEl.innerHTML = list
      .map((c) => {
        const gia = c.type === "percent" ? `${c.value}%` : formatVnd(c.value);
        return `
        <div class="lookup-item">
          <div><b>${esc(c.code)}</b><br><small>Giảm ${gia}${c.expiresAt ? ` — hạn ${esc(c.expiresAt)}` : ""}</small></div>
          <button type="button" class="lookup-use-btn" data-code="${esc(c.code)}">Dùng mã</button>
        </div>`;
      })
      .join("");
  } catch {
    resultsEl.innerHTML = '<div class="lookup-empty">Tra cứu chưa được, thử lại sau nhé.</div>';
  }
}

document.getElementById("coupon-lookup-btn")?.addEventListener("click", openLookupModal);

/** Nút "Tra cứu" trong giỏ hàng chỉ có ý nghĩa khi đã đăng nhập — khách vãng
    lai không có tài khoản thì cũng không có mã nào để tra (vòng quay bắt
    buộc đăng nhập mới quay được), nên ẩn hẳn cho đỡ rối. */
function updateCouponLookupVisibility() {
  document.getElementById("coupon-lookup-btn")?.classList.toggle("hidden", !currentCustomer);
}
document.addEventListener("bm-account-changed", updateCouponLookupVisibility);

/** Pháo hoa bắn ra từ tâm vòng quay lúc trúng thưởng — thuần trang trí,
    tự dọn sạch DOM sau khi bay xong, không tồn lại làm nặng trang. */
function fireWheelConfetti(container) {
  if (!container) return;
  const bits = ["🎆", "✨", "🎉", "⭐", "💥", "🎊"];
  const frag = document.createDocumentFragment();
  const spawned = [];
  for (let i = 0; i < 26; i++) {
    const angle = Math.random() * 360;
    const dist = 70 + Math.random() * 100;
    const el = document.createElement("span");
    el.className = "wheel-confetti";
    el.textContent = bits[Math.floor(Math.random() * bits.length)];
    el.style.setProperty("--tx", `${Math.cos((angle * Math.PI) / 180) * dist}px`);
    el.style.setProperty("--ty", `${Math.sin((angle * Math.PI) / 180) * dist}px`);
    el.style.setProperty("--rot", `${Math.random() * 480 - 240}deg`);
    el.style.animationDelay = `${Math.random() * 0.15}s`;
    frag.appendChild(el);
    spawned.push(el);
  }
  container.appendChild(frag);
  setTimeout(() => spawned.forEach((el) => el.remove()), 1500);
}

/* ---------- Vòng quay may mắn (nhúng ngay trong trang, không hiện popup, bắt buộc đăng nhập mới quay được) ---------- */
async function loadWheel() {
  const section = document.getElementById("wheel-section");
  const mount = document.getElementById("wheel-inline");
  if (!section || !mount) return; // Trang này không có chỗ nhúng vòng quay

  let cfg;
  try {
    cfg = await (await fetch("/api/wheel")).json();
  } catch {
    return; // Không lấy được thì thôi, web vẫn chạy bình thường
  }
  if (!cfg?.enabled || !Array.isArray(cfg.slots) || cfg.slots.length < 2) return;

  const step = 360 / cfg.slots.length;
  const stops = cfg.slots.map((s, i) => `${s.color} ${i * step}deg ${(i + 1) * step}deg`).join(", ");
  const labelsHtml = cfg.slots
    .map((s, i) => {
      const angle = i * step + step / 2;
      return `<span class="wheel-slot-label" data-angle="${angle}">${esc(s.label)}</span>`;
    })
    .join("");
  // Dãy đèn nhấp nháy quanh vòng quay cho có không khí hội chợ — thuần trang
  // trí, không liên quan số ô phần thưởng nên cố định 16 bóng cho đều đẹp
  const lightsHtml = Array.from({ length: 16 }, (_, i) => `<span class="wheel-light" data-angle="${(360 / 16) * i}"></span>`).join("");

  mount.innerHTML = `
    <span class="wheel-deco wheel-deco-1">✨</span>
    <span class="wheel-deco wheel-deco-2">🎊</span>
    <span class="wheel-deco wheel-deco-3">🎉</span>
    <h2>${esc(cfg.title || "Quay là trúng 🎡")}</h2>
    ${cfg.subtitle ? `<p class="wheel-subtitle">${esc(cfg.subtitle)}</p>` : ""}
    <div class="wheel-stage">
      ${lightsHtml}
      <div class="wheel-pointer">▼</div>
      <div class="wheel-circle" id="wheel-circle" style="background:${stops ? `conic-gradient(${stops})` : "var(--sage-soft)"}">
        ${labelsHtml}
        <div class="wheel-hub">🎁</div>
      </div>
    </div>
    <button class="btn btn-primary wheel-spin-btn" id="wheel-spin-btn" type="button">QUAY NGAY 🎉</button>
    <div class="wheel-result hidden" id="wheel-result">
      <div class="wheel-result-text" id="wheel-result-text"></div>
      <div class="wheel-result-actions hidden" id="wheel-result-actions">
        <button class="btn btn-primary" id="wheel-use-now" type="button">Dùng mã này ngay</button>
        <button class="btn btn-sage" id="wheel-view-saved" type="button">Xem mã đã lưu</button>
        <small class="wheel-save-note">Mã đã được lưu theo số điện thoại tài khoản của mẹ — xem lại bất cứ lúc nào bằng nút "Có mã đã lưu? Tra cứu" trong giỏ hàng.</small>
      </div>
    </div>`;
  section.classList.remove("hidden");

  const circle = mount.querySelector("#wheel-circle");

  function layoutWheelLabels() {
    const r = circle.clientWidth / 2 - 26;
    mount.querySelectorAll(".wheel-slot-label").forEach((el) => {
      const angle = Number(el.dataset.angle) || 0;
      el.style.transform = `translate(-50%, -50%) rotate(${angle}deg) translateY(${-r}px) rotate(${-angle}deg)`;
    });
    const lightR = circle.clientWidth / 2 + 9;
    mount.querySelectorAll(".wheel-light").forEach((el) => {
      const angle = Number(el.dataset.angle) || 0;
      el.style.transform = `translate(-50%, -50%) rotate(${angle}deg) translateY(${-lightR}px)`;
    });
  }
  layoutWheelLabels();
  window.addEventListener("resize", layoutWheelLabels);

  const spinBtn = mount.querySelector("#wheel-spin-btn");
  const resultBox = mount.querySelector("#wheel-result");
  const resultText = mount.querySelector("#wheel-result-text");
  const resultActions = mount.querySelector("#wheel-result-actions");
  let spinning = false;
  let wonPrize = false; // Đã trúng mã thì khoá nút quay lại, tránh bấm "Quay tiếp"
  // lỡ tay làm mất luôn mã vừa hiện trên màn hình

  function refreshSpinBtnState() {
    if (spinning || wonPrize) return; // Đang quay hoặc đã trúng thì đừng đụng vào label
    spinBtn.disabled = false;
    spinBtn.textContent = currentCustomer ? "QUAY NGAY 🎉" : "Đăng nhập để quay 🔒";
  }
  refreshSpinBtnState();
  document.addEventListener("bm-account-changed", refreshSpinBtnState);

  spinBtn.addEventListener("click", async () => {
    if (spinning || wonPrize) return;
    if (!currentCustomer) {
      openAuthModal("login", () => spinBtn.click());
      return;
    }
    spinning = true;
    spinBtn.disabled = true;
    spinBtn.textContent = "Đang quay…";
    resultBox.classList.add("hidden");
    resultActions.classList.add("hidden");

    let outOfTurns = false;
    let needRelogin = false;
    try {
      const res = await fetch("/api/wheel/spin", {
        method: "POST",
        headers: { "x-customer-token": localStorage.getItem(CUSTOMER_TOKEN_KEY) || "" },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        needRelogin = res.status === 401;
        outOfTurns = /hết lượt/.test(data.detail || "");
        throw new Error(data.detail || "Chưa quay được, thử lại sau nhé");
      }

      const idx = cfg.slots.findIndex((s) => s.id === data.slotId);
      const centerAngle = idx >= 0 ? idx * step + step / 2 : 0;
      const jitter = (Math.random() - 0.5) * step * 0.6;
      const target = 360 * 6 - centerAngle + jitter;
      circle.style.transition = "none";
      circle.style.transform = "rotate(0deg)";
      // Ép trình duyệt vẽ lại khung ở góc 0 trước khi bắt animation, không thì bị nhảy cóc
      void circle.offsetHeight;
      circle.style.transition = "transform 4.2s cubic-bezier(0.15,0.6,0.1,1)";
      circle.style.transform = `rotate(${target}deg)`;

      await new Promise((r) => setTimeout(r, 4300));

      resultBox.classList.remove("hidden");
      if (data.prize) {
        const gia = data.prize.type === "percent" ? `${data.prize.value}%` : formatVnd(data.prize.value);
        resultText.innerHTML = `🎉 Chúc mừng! Mẹ trúng <b>${esc(data.label)}</b><br>Mã: <span class="wheel-code">${esc(data.prize.code)}</span> — giảm ${gia}<br><small>Hạn dùng: ${esc(data.prize.expiresAt)}</small>`;
        resultActions.classList.remove("hidden");
        resultActions.dataset.code = data.prize.code;
        // Tài khoản "không giới hạn" thì cứ để quay tiếp thoải mái, khỏi khoá nút
        if (!currentCustomer?.unlimitedSpins) wonPrize = true;
        fireWheelConfetti(mount.querySelector(".wheel-stage"));
      } else {
        resultText.innerHTML = esc(data.label || "Chúc mẹ may mắn lần sau 💛");
        delete resultActions.dataset.code;
      }
    } catch (err) {
      resultBox.classList.remove("hidden");
      resultText.textContent = err.message || "Chưa quay được, thử lại sau nhé";
    } finally {
      spinning = false;
      if (needRelogin) {
        clearCustomerSession();
        spinBtn.disabled = false;
        spinBtn.textContent = "Đăng nhập để quay 🔒";
      } else {
        spinBtn.disabled = wonPrize || outOfTurns;
        spinBtn.textContent = wonPrize ? "Đã nhận quà 🎁" : outOfTurns ? "Hẹn mai quay tiếp nhé" : "Quay tiếp";
      }
    }
  });

  mount.querySelector("#wheel-use-now").addEventListener("click", async () => {
    const code = resultActions.dataset.code;
    if (!code) return;
    saveCouponCode(code);
    await syncCoupon();
    openCart();
    if (couponInfo && couponInfo.ok) couponMsg(`Đã áp dụng mã ${couponInfo.code} 🎉`, false);
  });

  mount.querySelector("#wheel-view-saved").addEventListener("click", () => openLookupModal());
}

/* ---------- Khởi tạo ---------- */
renderCart();
loadSlides();
loadLogo();
loadFooter();
loadContactWidget();
fetchCustomerMe();
loadWheel();
addAllPasswordToggles();

/* ---------- Hiện dần lên khi cuộn tới các phần trang chủ ---------- */
(() => {
  const els = document.querySelectorAll(".reveal");
  if (!els.length) return;
  if (!("IntersectionObserver" in window)) {
    els.forEach((el) => el.classList.add("is-visible"));
    return;
  }
  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          io.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.12, rootMargin: "0px 0px -60px 0px" }
  );
  els.forEach((el) => io.observe(el));
})();

(async () => {
  // Phí ship phải có trước để nhãn {freeship} trong ô cam kết hiện đúng số,
  // và cấu hình trang chủ phải có trước khi vẽ lưới sản phẩm nổi bật/combo.
  await Promise.all([loadShipping(), loadHomeConfig()]);
  applyHomeConfig();
  await Promise.all([loadProducts(), loadHomeCats(), loadHomeReviews()]);
})();
