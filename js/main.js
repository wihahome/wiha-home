/* WIHA HOME — render sản phẩm từ API + giỏ hàng + đặt hàng + menu mobile */

const CART_KEY = "bm_cart";
const PHONE_KEY = "bm_phone";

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
      : `<button class="add-cart">Thêm vào giỏ</button>`;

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
    hideSectionIfEmpty("noi-bat", list.length);
  }

  const comboGrid = document.getElementById("combo-grid");
  if (comboGrid) {
    const cfg = homeCfg?.combo || {};
    const cat = cfg.cat ?? "combo";
    const list = products.filter((p) => p.cat === cat);
    comboGrid.innerHTML = list.slice(0, cfg.limit || 3).map(productCardHtml).join("");
    // Danh mục đã bị xoá / chưa có sản phẩm nào thì ẩn hẳn, khỏi để khối trống
    hideSectionIfEmpty("combo", list.length);
  }

  // Trang sản phẩm: toàn bộ + lọc
  const productGrid = document.getElementById("product-grid");
  if (productGrid) {
    productGrid.innerHTML = products.map(productCardHtml).join("");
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

/* ---------- Nút +/− trong giỏ ---------- */
cartItemsEl.addEventListener("click", (e) => {
  const row = e.target.closest(".cart-item");
  if (!row) return;
  if (e.target.classList.contains("qty-plus")) changeQty(row.dataset.id, 1);
  if (e.target.classList.contains("qty-minus")) changeQty(row.dataset.id, -1);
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
    if (e.target === wrap) wrap.classList.remove("open");
  });
  wrap.querySelector("#modal-close").addEventListener("click", () => wrap.classList.remove("open"));

  wrap.querySelector("#order-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target;
    const data = Object.fromEntries(new FormData(form));
    const items = readCart().map((it) => ({ id: it.id, qty: it.qty }));
    const couponCode = couponInfo && couponInfo.ok ? couponInfo.code : "";

    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    submitBtn.textContent = "Đang gửi đơn…";

    try {
      const res = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...data, items, couponCode }),
      });
      if (!res.ok) throw new Error();
      const result = await res.json();
      if (data.phone) localStorage.setItem(PHONE_KEY, data.phone);
      localStorage.removeItem(CART_KEY);
      saveCouponCode("");
      couponInfo = null;
      renderCart();
      closeCart();
      wrap.classList.remove("open");
      form.reset();
      showToast(`Đã nhận đơn ${result.id} 🎉 Tụi mình sẽ gọi xác nhận sớm!`);
    } catch {
      showToast("Gửi đơn chưa được, mẹ thử lại giúp mình nhé 🙏");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Xác nhận đặt hàng";
    }
  });

  return wrap;
}

const checkoutModal = buildCheckoutModal();

document.getElementById("checkout-btn").addEventListener("click", () => {
  if (readCart().length === 0) {
    showToast("Giỏ đang trống, mẹ chọn món trước nhé 🧺");
    return;
  }
  const sub = cartTotal();
  const ship = shipFeeFor(sub);
  const discount = Math.min((couponInfo && couponInfo.discount) || 0, sub);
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
});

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

/* ---------- Tra cứu mã đã lưu theo số điện thoại ---------- */
function buildLookupModal() {
  const wrap = document.createElement("div");
  wrap.className = "modal-overlay";
  wrap.id = "lookup-modal";
  wrap.innerHTML = `
    <div class="modal">
      <div class="modal-head">
        <h3>Tra cứu mã đã lưu 🔍</h3>
        <button class="cart-close" id="lookup-close" aria-label="Đóng">✕</button>
      </div>
      <form id="lookup-form">
        <label>Số điện thoại đã dùng để lưu mã
          <input type="tel" name="phone" required placeholder="09xx xxx xxx" pattern="[0-9 +().-]{8,15}" />
        </label>
        <button type="submit" class="btn btn-primary" style="width:100%">Tra cứu</button>
      </form>
      <div class="lookup-results" id="lookup-results"></div>
    </div>`;
  document.body.appendChild(wrap);

  wrap.addEventListener("click", (e) => {
    if (e.target === wrap) wrap.classList.remove("open");
  });
  wrap.querySelector("#lookup-close").addEventListener("click", () => wrap.classList.remove("open"));

  wrap.querySelector("#lookup-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const phone = new FormData(e.target).get("phone");
    const resultsEl = wrap.querySelector("#lookup-results");
    resultsEl.innerHTML = '<div class="lookup-empty">Đang tra…</div>';
    try {
      const list = await (await fetch(`/api/coupons/lookup?phone=${encodeURIComponent(phone)}`)).json();
      if (!Array.isArray(list) || !list.length) {
        resultsEl.innerHTML = '<div class="lookup-empty">Chưa có mã nào lưu theo số này.</div>';
        return;
      }
      localStorage.setItem(PHONE_KEY, phone);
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
  });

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
document.getElementById("coupon-lookup-btn")?.addEventListener("click", () => {
  const phoneInput = lookupModal.querySelector('input[name="phone"]');
  if (phoneInput) phoneInput.value = localStorage.getItem(PHONE_KEY) || "";
  lookupModal.querySelector("#lookup-results").innerHTML = "";
  lookupModal.classList.add("open");
});

/* ---------- Vòng quay may mắn ---------- */
const WHEEL_DEVICE_KEY = "bm_wheel_device";
const WHEEL_LAST_AUTO_KEY = "bm_wheel_last_auto";

/** Định danh trình duyệt ngẫu nhiên, không phải tài khoản thật — chỉ đủ để
    server chặn quay spam trong ngày (xem chú thích trong server.py). */
function wheelDevice() {
  let t = localStorage.getItem(WHEEL_DEVICE_KEY);
  if (t && /^[A-Za-z0-9_-]{16,64}$/.test(t)) return t;
  t = (
    window.crypto?.randomUUID?.() ||
    Array.from({ length: 4 }, () => Math.random().toString(36).slice(2)).join("-")
  ).slice(0, 64);
  localStorage.setItem(WHEEL_DEVICE_KEY, t);
  return t;
}

function ngayHomNay() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function loadWheel() {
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

  const overlay = document.createElement("div");
  overlay.className = "modal-overlay wheel-overlay";
  overlay.id = "wheel-overlay";
  overlay.innerHTML = `
    <div class="modal wheel-modal">
      <div class="modal-head">
        <h3>${esc(cfg.title || "Quay là trúng 🎡")}</h3>
        <button class="cart-close" id="wheel-close" aria-label="Đóng">✕</button>
      </div>
      ${cfg.subtitle ? `<p class="wheel-subtitle">${esc(cfg.subtitle)}</p>` : ""}
      <div class="wheel-stage">
        <div class="wheel-pointer">▼</div>
        <div class="wheel-circle" id="wheel-circle" style="background:${stops ? `conic-gradient(${stops})` : "var(--sage-soft)"}">
          ${labelsHtml}
          <div class="wheel-hub"></div>
        </div>
      </div>
      <button class="btn btn-primary wheel-spin-btn" id="wheel-spin-btn" type="button">QUAY NGAY 🎉</button>
      <div class="wheel-result hidden" id="wheel-result">
        <div class="wheel-result-text" id="wheel-result-text"></div>
        <div class="wheel-result-actions hidden" id="wheel-result-actions">
          <button class="btn btn-primary" id="wheel-use-now" type="button">Dùng mã này ngay</button>
          <form id="wheel-save-form" class="wheel-save-form">
            <input type="tel" id="wheel-save-phone" placeholder="SĐT để lưu mã, dùng sau" pattern="[0-9 +().-]{8,15}" required />
            <button type="submit">Lưu số</button>
          </form>
          <div class="wheel-save-msg hidden" id="wheel-save-msg"></div>
        </div>
      </div>
    </div>`;
  document.body.appendChild(overlay);

  const circle = overlay.querySelector("#wheel-circle");

  function layoutWheelLabels() {
    const r = circle.clientWidth / 2 - 26;
    overlay.querySelectorAll(".wheel-slot-label").forEach((el) => {
      const angle = Number(el.dataset.angle) || 0;
      el.style.transform = `translate(-50%, -50%) rotate(${angle}deg) translateY(${-r}px) rotate(${-angle}deg)`;
    });
  }
  layoutWheelLabels();
  window.addEventListener("resize", layoutWheelLabels);

  const fab = document.createElement("button");
  fab.className = "wheel-fab";
  fab.type = "button";
  fab.setAttribute("aria-label", "Quay số trúng thưởng");
  fab.textContent = "🎁";
  document.body.appendChild(fab);

  function openWheel() {
    overlay.classList.add("open");
  }
  function closeWheel() {
    overlay.classList.remove("open");
  }

  fab.addEventListener("click", openWheel);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closeWheel();
  });
  overlay.querySelector("#wheel-close").addEventListener("click", closeWheel);

  const savedPhone = localStorage.getItem(PHONE_KEY);
  if (savedPhone) overlay.querySelector("#wheel-save-phone").value = savedPhone;

  const spinBtn = overlay.querySelector("#wheel-spin-btn");
  const resultBox = overlay.querySelector("#wheel-result");
  const resultText = overlay.querySelector("#wheel-result-text");
  const resultActions = overlay.querySelector("#wheel-result-actions");
  let spinning = false;
  let wonPrize = false; // Đã trúng mã trong lần mở popup này thì khoá nút quay lại,
  // tránh bấm "Quay tiếp" lỡ tay làm mất luôn mã vừa hiện trên màn hình

  spinBtn.addEventListener("click", async () => {
    if (spinning || wonPrize) return;
    spinning = true;
    spinBtn.disabled = true;
    spinBtn.textContent = "Đang quay…";
    resultBox.classList.add("hidden");
    resultActions.classList.add("hidden");

    let outOfTurns = false;
    try {
      const res = await fetch("/api/wheel/spin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ device: wheelDevice() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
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
        wonPrize = true;
      } else {
        resultText.innerHTML = esc(data.label || "Chúc mẹ may mắn lần sau 💛");
        delete resultActions.dataset.code;
      }
    } catch (err) {
      resultBox.classList.remove("hidden");
      resultText.textContent = err.message || "Chưa quay được, thử lại sau nhé";
    } finally {
      spinning = false;
      spinBtn.disabled = wonPrize || outOfTurns;
      spinBtn.textContent = wonPrize ? "Đã nhận quà 🎁" : outOfTurns ? "Hẹn mai quay tiếp nhé" : "Quay tiếp";
    }
  });

  overlay.querySelector("#wheel-use-now").addEventListener("click", async () => {
    const code = resultActions.dataset.code;
    if (!code) return;
    saveCouponCode(code);
    closeWheel();
    await syncCoupon();
    openCart();
    if (couponInfo && couponInfo.ok) couponMsg(`Đã áp dụng mã ${couponInfo.code} 🎉`, false);
  });

  overlay.querySelector("#wheel-save-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const code = resultActions.dataset.code;
    const phone = overlay.querySelector("#wheel-save-phone").value;
    const msgEl = overlay.querySelector("#wheel-save-msg");
    if (!code) return;
    try {
      const res = await fetch(`/api/coupons/${encodeURIComponent(code)}/save-phone`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || "Lưu chưa được, thử lại nhé");
      localStorage.setItem(PHONE_KEY, phone);
      msgEl.textContent = "Đã lưu! Lần sau dùng số này để tra cứu lại nhé 💛";
      msgEl.classList.remove("hidden", "err");
    } catch (err) {
      msgEl.textContent = err.message || "Lưu chưa được, thử lại nhé";
      msgEl.classList.remove("hidden");
      msgEl.classList.add("err");
    }
  });

  // Tự bật popup sau khoảng thời gian cấu hình, mỗi ngày tự bật tối đa 1 lần
  // (bấm nút 🎁 mở tay thì không giới hạn số lần)
  if (localStorage.getItem(WHEEL_LAST_AUTO_KEY) !== ngayHomNay()) {
    setTimeout(() => {
      if (!overlay.classList.contains("open")) {
        localStorage.setItem(WHEEL_LAST_AUTO_KEY, ngayHomNay());
        openWheel();
      }
    }, Math.max(0, (cfg.delaySeconds || 10) * 1000));
  }
}

/* ---------- Khởi tạo ---------- */
renderCart();
loadSlides();
loadLogo();
loadFooter();
loadContactWidget();
loadWheel();

(async () => {
  // Phí ship phải có trước để nhãn {freeship} trong ô cam kết hiện đúng số,
  // và cấu hình trang chủ phải có trước khi vẽ lưới sản phẩm nổi bật/combo.
  await Promise.all([loadShipping(), loadHomeConfig()]);
  applyHomeConfig();
  await Promise.all([loadProducts(), loadHomeCats(), loadHomeReviews()]);
})();
