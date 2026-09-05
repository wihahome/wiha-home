/* WIHA BABY — trang quản trị: đăng nhập tài khoản, phân quyền, sản phẩm, đơn hàng, blog, người dùng */

const TOKEN_KEY = "wh_token";

// Nạp từ /api/categories lúc boot() — danh mục giờ do quản trị viên tự tạo,
// không còn cố định trong code. Rỗng tạm thời cho tới khi refreshCategories() chạy.
let CAT_LABELS = {};

const STATUS_LABELS = {
  moi: "Mới",
  "xac-nhan": "Đã xác nhận",
  "da-gui": "Đã gửi hàng",
  "da-nhan": "Đã giao xong",
  huy: "Đã huỷ",
};

const PERM_LABELS = {
  "quan-tri": "👑 Quản trị",
  "san-pham": "📦 Sản phẩm",
  "don-hang": "🧾 Đơn hàng",
  blog: "📝 Blog",
  "khach-hang": "🧡 Khách hàng",
  "danh-gia": "⭐ Đánh giá",
  "cai-dat": "⚙️ Cài đặt",
  "khuyen-mai": "🎁 Khuyến mãi",
};

let me = null; // { username, name, perms }
let products = [];
let categories = [];
let orders = [];
let posts = [];
let users = [];
let customers = [];
let utmClicks = {}; // { "YYYY-MM-DD": { nguon: soLuotClick } }
let reviews = [];
let slides = [];

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function formatVnd(n) {
  return n.toLocaleString("vi-VN") + "đ";
}

/** Thêm nút 👁️ ẩn/hiện cho một ô mật khẩu/khoá API — dùng chung cho mọi ô
    type="password" trong trang quản trị. Gọi lại an toàn, không lặp nút. */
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

function addAllPasswordToggles() {
  document.querySelectorAll('input[type="password"]').forEach(addPasswordToggle);
}

function token() {
  return localStorage.getItem(TOKEN_KEY) || "";
}

function hasPerm(p) {
  return me && me.perms.includes(p);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "X-Auth-Token": token(),
      ...(options.headers || {}),
    },
  });
  if (res.status === 401) {
    localStorage.removeItem(TOKEN_KEY);
    showLogin();
    throw new Error("unauthorized");
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.detail || "Lỗi máy chủ");
  }
  return res.json();
}

/* ================== PHÂN TRANG DÙNG CHUNG CHO MỌI DANH SÁCH ================== */
// Đặt sớm ở đầu file (không phải hoisting như function) vì các hàm render*()
// ở dưới gọi onPaginationChange() ngay khi định nghĩa — const khai báo muộn
// hơn chỗ dùng sẽ lỗi "Cannot access before initialization"
const PAGE_SIZE_OPTIONS = [10, 20, 30];
const paginationState = {};
const paginationRenders = {};

function pageState(key, defaultSize = 10) {
  if (!paginationState[key]) paginationState[key] = { page: 1, pageSize: defaultSize };
  return paginationState[key];
}

/** Cắt 1 danh sách theo trang, tự kéo về trang cuối nếu trang cũ đã vượt
 * quá (VD: đang ở trang 3 mà xoá/lọc bớt chỉ còn 2 trang). */
function paginate(items, page, pageSize) {
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const cur = Math.min(Math.max(1, page), totalPages);
  const start = (cur - 1) * pageSize;
  return { pageItems: items.slice(start, start + pageSize), totalPages, page: cur, start };
}

/** HTML thanh phân trang dùng chung: nút chuyển trang + ô chọn số dòng/trang
 * (10/20/30). pkey khớp với key trong paginationState để biết bấm/đổi cỡ
 * trang của đúng danh sách nào — đăng ký hàm vẽ lại tương ứng bằng
 * onPaginationChange(pkey, renderFn) một lần khi định nghĩa hàm render. */
function paginationControlsHtml(pkey, page, totalPages, pageSize) {
  const sizeSelect = `<select class="page-size-select" data-pkey="${pkey}">
    ${PAGE_SIZE_OPTIONS.map((n) => `<option value="${n}" ${n === pageSize ? "selected" : ""}>${n}/trang</option>`).join("")}
  </select>`;
  if (totalPages <= 1) return sizeSelect;
  let btns = `<button type="button" data-pkey="${pkey}" data-page="${page - 1}" ${page === 1 ? "disabled" : ""}>‹</button>`;
  for (let p = 1; p <= totalPages; p++) {
    btns += `<button type="button" class="${p === page ? "active" : ""}" data-pkey="${pkey}" data-page="${p}">${p}</button>`;
  }
  btns += `<button type="button" data-pkey="${pkey}" data-page="${page + 1}" ${page === totalPages ? "disabled" : ""}>›</button>`;
  return sizeSelect + btns;
}

function onPaginationChange(pkey, renderFn) {
  paginationRenders[pkey] = renderFn;
}

document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-page][data-pkey]");
  if (!btn || btn.disabled) return;
  const key = btn.dataset.pkey;
  pageState(key).page = Number(btn.dataset.page);
  paginationRenders[key]?.();
});

document.addEventListener("change", (e) => {
  const sel = e.target.closest(".page-size-select[data-pkey]");
  if (!sel) return;
  const key = sel.dataset.pkey;
  pageState(key).pageSize = Number(sel.value);
  pageState(key).page = 1;
  paginationRenders[key]?.();
});

/* ================== ẢNH: nén trong trình duyệt rồi tải lên ================== */

const MAX_DIM = 1400;      // cạnh dài nhất — đủ nét cho ảnh sản phẩm phóng to
const JPEG_QUALITY = 0.85; // nén nhẹ, mắt thường không thấy khác

/** Thu nhỏ + nén ảnh ngay trên máy trước khi gửi lên server. */
async function shrinkImage(file) {
  const bitmap = await createImageBitmap(file);
  let { width, height } = bitmap;
  const scale = Math.min(1, MAX_DIM / Math.max(width, height));
  width = Math.round(width * scale);
  height = Math.round(height * scale);

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  // Nền trắng để ảnh PNG trong suốt không bị đen khi chuyển sang JPEG
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close?.();

  return canvas.toDataURL("image/jpeg", JPEG_QUALITY);
}

/** Nén rồi tải lên, trả về đường dẫn ảnh. */
async function uploadImage(file) {
  const dataUrl = await shrinkImage(file);
  const res = await api("/api/images", {
    method: "POST",
    body: JSON.stringify({ data: dataUrl }),
  });
  return res;
}

function kb(bytes) {
  return Math.round(bytes / 1024) + " KB";
}

/** Chèn đoạn chữ vào đúng vị trí con trỏ trong ô nhập. */
function insertAtCursor(field, snippet) {
  const start = field.selectionStart ?? field.value.length;
  const end = field.selectionEnd ?? field.value.length;
  const before = field.value.slice(0, start);
  const after = field.value.slice(end);

  // Tự thêm dòng trống để ảnh nằm riêng một hàng
  const pad = (s, side) => (s === "" || /\n\s*\n$/.test(s) ? "" : side === "before" ? "\n\n" : "");
  const text = pad(before, "before") + snippet + (after.startsWith("\n") ? "" : "\n\n");

  field.value = before + text + after;
  const pos = (before + text).length;
  field.focus();
  field.setSelectionRange(pos, pos);
}

/**
 * Gắn bộ chọn ảnh vào một khung upload.
 *  reorder     — hiện nút ↑ ↓ để đổi thứ tự ảnh
 *  insertField — tên ô textarea để chèn mã [anhN] vào đúng chỗ con trỏ
 *  formId      — id của form chứa ô textarea đó
 */
function createImagePicker({
  inputId, previewId, max = 1, coverLabel = "",
  reorder = false, insertField = "", formId = "",
}) {
  const input = document.getElementById(inputId);
  const preview = document.getElementById(previewId);
  let urls = [];

  function render() {
    preview.innerHTML = urls
      .map(
        (u, i) => `
        <div class="upload-item" data-i="${i}">
          <img src="${esc(u)}" alt="" />
          <button type="button" class="remove-img" data-act="del" title="Bỏ ảnh">✕</button>
          ${max > 1 ? `<span class="img-no">${i + 1}</span>` : ""}
          ${coverLabel && i === 0 ? `<span class="cover-flag">${coverLabel}</span>` : ""}
        </div>`
      )
      .join("");

    if (!urls.length) return;

    // Hàng nút điều khiển dưới mỗi ảnh
    if (reorder || insertField) {
      preview.insertAdjacentHTML(
        "beforeend",
        `<div class="img-tools-note">
           ${insertField ? "Bấm <b>Chèn</b> để đặt ảnh vào đúng chỗ con trỏ trong ô mô tả." : ""}
           ${reorder ? "Dùng <b>◀ ▶</b> để đổi thứ tự." : ""}
         </div>`
      );
      urls.forEach((_, i) => {
        const item = preview.querySelector(`.upload-item[data-i="${i}"]`);
        item.insertAdjacentHTML(
          "beforeend",
          `<div class="img-tools">
             ${reorder ? `<button type="button" data-act="left" ${i === 0 ? "disabled" : ""} title="Chuyển lên trước">◀</button>` : ""}
             ${insertField ? `<button type="button" data-act="insert" title="Chèn vào mô tả">Chèn</button>` : ""}
             ${reorder ? `<button type="button" data-act="right" ${i === urls.length - 1 ? "disabled" : ""} title="Chuyển xuống sau">▶</button>` : ""}
           </div>`
        );
      });
    }
  }

  preview.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    const i = Number(btn.closest(".upload-item").dataset.i);
    const act = btn.dataset.act;

    if (act === "del") {
      urls.splice(i, 1);
    } else if (act === "left" && i > 0) {
      [urls[i - 1], urls[i]] = [urls[i], urls[i - 1]];
    } else if (act === "right" && i < urls.length - 1) {
      [urls[i], urls[i + 1]] = [urls[i + 1], urls[i]];
    } else if (act === "insert") {
      const field = document.getElementById(formId)?.elements[insertField];
      if (field) {
        insertAtCursor(field, `[anh${i + 1}]`);
        showToast(`Đã chèn [anh${i + 1}] vào mô tả ✓`);
      }
      return; // Không cần vẽ lại
    }
    render();
  });

  input.addEventListener("change", async () => {
    const files = [...input.files].slice(0, max - urls.length);
    input.value = "";
    if (!files.length) {
      showToast(`Tối đa ${max} ảnh thôi mẹ ơi`);
      return;
    }

    for (const file of files) {
      const slot = document.createElement("div");
      slot.className = "upload-item loading";
      slot.textContent = "Đang nén…";
      preview.appendChild(slot);
      try {
        const res = await uploadImage(file);
        urls.push(res.url);
        showToast(`Đã tải ảnh — ${kb(file.size)} → ${kb(res.size)} ✓`);
      } catch (err) {
        if (err.message !== "unauthorized") showToast(`Lỗi ảnh: ${err.message}`);
      } finally {
        slot.remove();
      }
      render();
    }
  });

  return {
    get: () => [...urls],
    set: (list) => {
      urls = (list || []).filter(Boolean).slice(0, max);
      render();
    },
    clear: () => {
      urls = [];
      render();
    },
  };
}

const productImages = createImagePicker({
  inputId: "product-images-input",
  previewId: "product-images-preview",
  max: 9,
  coverLabel: "ẢNH BÌA",
  reorder: true,
});

const contentImages = createImagePicker({
  inputId: "content-images-input",
  previewId: "content-images-preview",
  max: 6,
  reorder: true,
  insertField: "desc",
  formId: "product-form",
});

const MAX_VGROUPS = 2;

/**
 * Bộ soạn phân loại kiểu Shopee: tối đa 2 nhóm (VD "Màu sắc" × "Kích cỡ"), tên
 * nhóm do người bán tự đặt. Nhóm 1 mỗi lựa chọn gắn được ảnh riêng. Bảng giá
 * từng tổ hợp tự sinh lại khi thêm/bớt lựa chọn, giá đã điền vẫn giữ nguyên.
 *
 * Người dùng đang gõ ở khung nhóm thì chỉ vẽ lại bảng tổ hợp (khung nhóm không
 * bị dựng lại) nên con trỏ đang gõ không bị nhảy.
 */
function createVariantEditor() {
  const groupsBox = document.getElementById("variant-groups");
  const combosBox = document.getElementById("variant-combos");
  const addGroupBtn = document.getElementById("add-vgroup-btn");

  let groups = [];          // [{ name, options: [{ id, name, image }] }]
  const prices = new Map(); // "oid1|oid2" -> { id, price, oldPrice }
  let seq = 0;
  const newId = () => `n${++seq}`;
  const keyOf = (ids) => ids.join("|");
  const savedOf = (v) => ({
    id: v.id,
    price: v.price,
    oldPrice: v.oldPrice,
    sku: v.sku || "",
    stock: v.stock ?? null,
  });

  /** Nhóm dùng được: có tên và có ít nhất một lựa chọn đã đặt tên. */
  const usableGroups = () => groups.filter((g) => g.name && g.options.some((o) => o.name));

  /** Mọi tổ hợp của các nhóm dùng được (nhân chéo tầng 1 × tầng 2). */
  function allCombos() {
    const lists = usableGroups().map((g) => g.options.filter((o) => o.name));
    if (!lists.length) return [];
    return lists.reduce((acc, opts) => acc.flatMap((row) => opts.map((o) => [...row, o])), [[]]);
  }

  /** Hút những gì đang gõ trên DOM về state, trước khi vẽ lại. */
  function harvest() {
    groups.forEach((g, gi) => {
      const box = groupsBox.querySelector(`.vgroup[data-gi="${gi}"]`);
      if (!box) return;
      g.name = box.querySelector("[data-gname]").value.trim();
      g.options.forEach((o) => {
        const field = box.querySelector(`.variant-row[data-oid="${o.id}"] [data-oname]`);
        if (field) o.name = field.value.trim();
      });
    });
    combosBox.querySelectorAll("[data-ckey]").forEach((row) => {
      const key = row.dataset.ckey;
      const stockRaw = row.querySelector("[data-cstock]").value;
      prices.set(key, {
        id: prices.get(key)?.id,
        price: Number(row.querySelector("[data-cprice]").value) || 0,
        oldPrice: Number(row.querySelector("[data-cold]").value) || null,
        sku: row.querySelector("[data-csku]").value.trim(),
        // Rỗng = không theo dõi tồn, khác với 0 = hết hàng
        stock: stockRaw === "" ? null : Number(stockRaw),
      });
    });
  }

  function optionRowHtml(o, gi) {
    // Chỉ nhóm 1 mới có ảnh — giống Shopee, ảnh gắn theo màu chứ không theo size
    const thumb = gi === 0
      ? `<label class="variant-thumb" title="Ảnh riêng cho lựa chọn này">
           ${o.image ? `<img src="${esc(o.image)}" alt="" />` : "<span>Ảnh</span>"}
           <input type="file" accept="image/*" data-oimg />
         </label>`
      : "";
    return `
      <div class="variant-row" data-oid="${esc(o.id)}">
        ${thumb}
        <input type="text" data-oname maxlength="60"
               placeholder="${gi === 0 ? "VD: Xám khói" : "VD: Size M"}" value="${esc(o.name)}" />
        <button type="button" class="btn-sm btn-del" data-odel title="Xoá lựa chọn">✕</button>
      </div>`;
  }

  function renderGroups() {
    groupsBox.innerHTML = groups
      .map((g, gi) => `
        <div class="vgroup" data-gi="${gi}">
          <div class="vgroup-head">
            <input type="text" data-gname maxlength="40"
                   placeholder="${gi === 0 ? "Tên nhóm 1 — VD: Màu sắc" : "Tên nhóm 2 — VD: Kích cỡ"}"
                   value="${esc(g.name)}" />
            <button type="button" class="btn-sm btn-del" data-gdel>Xoá nhóm</button>
          </div>
          <div class="vgroup-opts">${g.options.map((o) => optionRowHtml(o, gi)).join("")}</div>
          <button type="button" class="btn-sm btn-edit" data-oadd>+ Thêm lựa chọn</button>
        </div>`)
      .join("");
    addGroupBtn.classList.toggle("hidden", groups.length >= MAX_VGROUPS);
  }

  function renderCombos() {
    const rows = allCombos();
    const cols = usableGroups();
    if (!rows.length) {
      combosBox.innerHTML = "";
      return;
    }
    combosBox.innerHTML = `
      <div class="vcombo-note">
        Điền giá cho từng tổ hợp. <b>Để trống giá</b> thì tổ hợp đó coi như không bán.
        Cột <b>Kho</b> bỏ trống là bán không giới hạn, điền <b>0</b> là hết hàng.
      </div>
      <div class="vcombo-table" style="--vcombo-cols:${cols.length + 4}">
        <div class="vcombo-row vcombo-head">
          ${cols.map((g) => `<span>${esc(g.name)}</span>`).join("")}
          <span>Giá *</span><span>Giá gạch</span><span>Mã SKU</span><span>Kho</span>
        </div>
        ${rows
          .map((row) => {
            const key = keyOf(row.map((o) => o.id));
            const saved = prices.get(key) || {};
            return `
              <div class="vcombo-row" data-ckey="${esc(key)}">
                ${row.map((o) => `<span data-olabel="${esc(o.id)}">${esc(o.name)}</span>`).join("")}
                <input type="number" min="1000" step="1000" data-cprice placeholder="Giá" value="${saved.price || ""}" />
                <input type="number" min="0" step="1000" data-cold placeholder="Giá gạch" value="${saved.oldPrice || ""}" />
                <input type="text" maxlength="40" data-csku placeholder="SKU" value="${esc(saved.sku || "")}" />
                <input type="number" min="0" step="1" data-cstock placeholder="∞" value="${saved.stock ?? ""}" />
              </div>`;
          })
          .join("")}
      </div>`;
  }

  function renderAll() {
    renderGroups();
    renderCombos();
  }

  // Gõ tên nhóm / tên lựa chọn: chỉ vẽ lại bảng tổ hợp, khung nhóm để yên
  groupsBox.addEventListener("input", () => {
    harvest();
    renderCombos();
  });

  groupsBox.addEventListener("click", (e) => {
    const gBox = e.target.closest(".vgroup");
    if (!gBox) return;
    const gi = Number(gBox.dataset.gi);

    if (e.target.closest("[data-oadd]")) {
      harvest();
      groups[gi].options.push({ id: newId(), name: "", image: "" });
      renderAll();
    } else if (e.target.closest("[data-odel]")) {
      harvest();
      const oid = e.target.closest(".variant-row").dataset.oid;
      groups[gi].options = groups[gi].options.filter((o) => o.id !== oid);
      renderAll();
    } else if (e.target.closest("[data-gdel]")) {
      harvest();
      groups.splice(gi, 1);
      renderAll();
    }
  });

  groupsBox.addEventListener("change", async (e) => {
    const fileInput = e.target.closest("[data-oimg]");
    if (!fileInput || !fileInput.files[0]) return;
    const gi = Number(fileInput.closest(".vgroup").dataset.gi);
    const oid = fileInput.closest(".variant-row").dataset.oid;
    const thumb = fileInput.closest(".variant-thumb");
    const before = thumb.innerHTML;
    thumb.innerHTML = "<span>…</span>";
    try {
      const res = await uploadImage(fileInput.files[0]);
      harvest();
      const opt = groups[gi].options.find((o) => o.id === oid);
      if (opt) opt.image = res.url;
      renderAll();
    } catch (err) {
      thumb.innerHTML = before;
      if (err.message !== "unauthorized") showToast(`Lỗi ảnh: ${err.message}`);
    }
  });

  addGroupBtn.addEventListener("click", () => {
    if (groups.length >= MAX_VGROUPS) return;
    harvest();
    groups.push({ name: "", options: [{ id: newId(), name: "", image: "" }] });
    renderAll();
  });

  return {
    /** Dữ liệu gửi lên server: { variantGroups, variants }. */
    get() {
      harvest();
      const cols = usableGroups();
      if (!cols.length) return { variantGroups: [], variants: [] };

      const variants = [];
      allCombos().forEach((row) => {
        const saved = prices.get(keyOf(row.map((o) => o.id)));
        if (!saved?.price) return; // Bỏ trống giá = không bán tổ hợp này
        variants.push({
          id: saved.id,
          optIds: row.map((o) => o.id),
          price: saved.price,
          oldPrice: saved.oldPrice,
          sku: saved.sku || "",
          stock: saved.stock ?? null,
        });
      });

      return {
        variantGroups: cols.map((g) => ({
          name: g.name,
          options: g.options
            .filter((o) => o.name)
            .map((o) => ({ id: o.id, name: o.name, image: o.image || "" })),
        })),
        variants,
      };
    },

    /** Nạp từ sản phẩm đang sửa. Dữ liệu phẳng cũ gom thành một nhóm để sửa tiếp. */
    set(product) {
      prices.clear();
      seq = 0;
      const pGroups = product?.variantGroups || [];
      const pVariants = product?.variants || [];

      if (pGroups.length) {
        groups = pGroups.map((g) => ({
          name: g.name,
          options: g.options.map((o) => ({ id: o.id, name: o.name, image: o.image || "" })),
        }));
        pVariants.forEach((v) => prices.set(keyOf(v.optIds || []), savedOf(v)));
      } else if (pVariants.length) {
        groups = [{
          name: "Phân loại",
          options: pVariants.map((v) => ({ id: v.id, name: v.name, image: v.image || "" })),
        }];
        pVariants.forEach((v) => prices.set(keyOf([v.id]), savedOf(v)));
      } else {
        groups = [];
      }
      renderAll();
    },

    clear() {
      groups = [];
      prices.clear();
      seq = 0;
      renderAll();
    },
  };
}

const productVariants = createVariantEditor();

const postCover = createImagePicker({
  inputId: "post-cover-input",
  previewId: "post-cover-preview",
  max: 1,
});

const postImages = createImagePicker({
  inputId: "post-images-input",
  previewId: "post-images-preview",
  max: 6,
  reorder: true,
  insertField: "content",
  formId: "post-form",
});

const slideImage = createImagePicker({
  inputId: "slide-image-input",
  previewId: "slide-image-preview",
  max: 1,
});

const brandingLogo = createImagePicker({
  inputId: "branding-logo-input",
  previewId: "branding-logo-preview",
  max: 1,
});

/* ---------- Toast ---------- */
const toastEl = document.getElementById("toast");
let toastTimer;

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("show"), 2400);
}

/* ---------- Đăng nhập / đăng xuất ---------- */
const loginBox = document.getElementById("login-box");
const shell = document.getElementById("admin-shell");

function showLogin(msg) {
  loginBox.classList.remove("hidden");
  shell.classList.add("hidden");
  const err = document.getElementById("login-err");
  if (msg) {
    err.textContent = msg;
    err.classList.remove("hidden");
  } else {
    err.classList.add("hidden");
  }
}

async function doLogin() {
  const username = document.getElementById("login-username").value.trim();
  const password = document.getElementById("login-password").value;
  try {
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      showLogin(body.detail || "Đăng nhập chưa được, thử lại nhé");
      return;
    }
    const data = await res.json();
    localStorage.setItem(TOKEN_KEY, data.token);
    document.getElementById("login-password").value = "";
    await boot();
  } catch {
    showLogin("Không kết nối được máy chủ");
  }
}

document.getElementById("login-btn").addEventListener("click", doLogin);
["login-username", "login-password"].forEach((id) =>
  document.getElementById(id).addEventListener("keydown", (e) => {
    if (e.key === "Enter") doLogin();
  })
);

document.getElementById("logout-btn").addEventListener("click", async () => {
  try {
    await api("/api/auth/logout", { method: "POST" });
  } catch {}
  localStorage.removeItem(TOKEN_KEY);
  me = null;
  showLogin();
});

/* ---------- Khởi động sau đăng nhập ---------- */
async function boot() {
  me = await api("/api/auth/me");
  loginBox.classList.add("hidden");
  shell.classList.remove("hidden");

  document.getElementById("whoami").textContent = `👋 ${me.name}`;

  // Còn dùng mật khẩu cấp lần đầu thì nhắc cho tới khi đổi
  document.getElementById("canh-bao-mat-khau").classList.toggle("hidden", !me.matKhauMacDinh);

  // Hiện thống kê + tab theo quyền
  document.querySelectorAll("[data-perm]").forEach((el) => {
    el.classList.toggle("hidden", !hasPerm(el.dataset.perm));
  });

  // Nạp dữ liệu từng mảng theo quyền
  const jobs = [];
  if (hasPerm("san-pham")) jobs.push(refreshCategories(), refreshProducts());
  if (hasPerm("don-hang")) jobs.push(refreshOrders(), refreshUtmClicks());
  if (hasPerm("blog")) jobs.push(refreshPosts(), refreshCommentAdmin());
  if (hasPerm("khach-hang")) jobs.push(refreshCustomers());
  if (hasPerm("danh-gia")) jobs.push(refreshReviews());
  if (hasPerm("quan-tri")) jobs.push(refreshUsers());
  if (hasPerm("khuyen-mai")) jobs.push(refreshCoupons(), refreshWheel());
  if (hasPerm("cai-dat"))
    jobs.push(refreshBranding(), refreshContact(), refreshFooter(), refreshTracking(), refreshSlides(), refreshShipping(), refreshAi(), refreshSocial(), refreshHome(), refreshEmail(), refreshPancake());
  jobs.push(loadLogoBadge());

  // Khung nhờ AI chỉ hiện với người có quyền viết blog
  document.getElementById("ai-panel").classList.toggle("hidden", !hasPerm("blog"));
  await Promise.allSettled(jobs);

  // Mở tab đầu tiên được phép
  const firstTab = document.querySelector("#admin-tabs .chip:not(.hidden)");
  if (firstTab) activateTab(firstTab.dataset.tab);
}

/* ---------- Tabs ---------- */
function activateTab(tab) {
  document.querySelectorAll("#admin-tabs .chip").forEach((c) =>
    c.classList.toggle("active", c.dataset.tab === tab)
  );
  // Lấy thẳng từ các panel đang có trong trang, khỏi phải nhớ cập nhật danh sách
  // mỗi lần thêm tab mới
  document.querySelectorAll(".admin-panel").forEach((panel) => {
    panel.classList.toggle("hidden", panel.id !== `tab-${tab}`);
  });
}

document.querySelectorAll("#admin-tabs .chip").forEach((chip) => {
  chip.addEventListener("click", () => activateTab(chip.dataset.tab));
});

/* ---------- Đóng modal dùng chung ---------- */
document.querySelectorAll(".modal-close-btn").forEach((btn) =>
  btn.addEventListener("click", () =>
    document.getElementById(btn.dataset.modal).classList.remove("open")
  )
);
document.querySelectorAll(".modal-overlay").forEach((ov) =>
  ov.addEventListener("click", (e) => {
    if (e.target === ov) ov.classList.remove("open");
  })
);

/* ---------- Thống kê ---------- */
// "yyyy-mm-dd" so sánh được thẳng bằng chuỗi vì cùng độ dài, khỏi cần parse ngày
function ymd(date) {
  return date.toISOString().slice(0, 10);
}

function orderInRange(o, from, to) {
  const d = o.ts.slice(0, 10);
  if (from && d < from) return false;
  if (to && d > to) return false;
  return true;
}

/** Đổi 5 nút bấm nhanh (Hôm nay / 7 ngày / 30 ngày / Tháng này / Tất cả)
 * thành khoảng ngày cụ thể rồi điền vào 2 ô ngày — mẹ vẫn sửa tay lại được
 * sau đó nếu muốn 1 khoảng khác hẳn. */
function applyDateRangePreset(preset) {
  const today = new Date();
  let from = null;
  if (preset === "today") from = today;
  else if (preset === "7d") { from = new Date(today); from.setDate(from.getDate() - 6); }
  else if (preset === "30d") { from = new Date(today); from.setDate(from.getDate() - 29); }
  else if (preset === "month") from = new Date(today.getFullYear(), today.getMonth(), 1);

  document.getElementById("stats-from").value = from ? ymd(from) : "";
  document.getElementById("stats-to").value = preset === "all" ? "" : ymd(today);
  renderStats();
}

document.querySelectorAll("[data-drange]").forEach((chip) => {
  chip.addEventListener("click", () => {
    document.querySelectorAll("[data-drange]").forEach((c) => c.classList.remove("active"));
    chip.classList.add("active");
    applyDateRangePreset(chip.dataset.drange);
  });
});

["stats-from", "stats-to"].forEach((id) => {
  document.getElementById(id).addEventListener("change", () => {
    // Tự gõ ngày thì không còn khớp đúng 1 nút nhanh nào nữa, bỏ hết trạng
    // thái active kẻo hiện sai nút đang chọn
    document.querySelectorAll("[data-drange]").forEach((c) => c.classList.remove("active"));
    renderStats();
  });
});

function renderStats() {
  if (hasPerm("san-pham"))
    document.getElementById("stat-products").textContent =
      products.filter((p) => p.active !== false).length;
  if (hasPerm("don-hang")) {
    document.getElementById("stat-orders-new").textContent =
      orders.filter((o) => o.status === "moi").length;

    const from = document.getElementById("stats-from").value;
    const to = document.getElementById("stats-to").value;
    const inRange = orders.filter((o) => orderInRange(o, from, to));
    const revenue = inRange.filter((o) => o.status !== "huy").reduce((s, o) => s + o.total, 0);
    document.getElementById("stat-revenue").textContent = formatVnd(revenue);
    document.getElementById("stat-revenue-period").textContent =
      from || to ? `(${inRange.length} đơn trong khoảng)` : "(đơn chưa huỷ, mọi thời gian)";
  }
  if (hasPerm("blog"))
    document.getElementById("stat-posts").textContent =
      posts.filter((p) => p.status === "published").length;
  if (hasPerm("khach-hang"))
    document.getElementById("stat-customers").textContent = customers.length;
  if (hasPerm("danh-gia"))
    document.getElementById("stat-reviews").textContent =
      reviews.filter((r) => r.hidden).length;
  if (hasPerm("don-hang")) renderSourceStats();
}

/** Gộp lượt click link UTM (đúng khoảng ngày đang chọn) theo nguồn. Lượt
 * click chỉ ghi nhận được từ lúc tính năng này chạy (18/8/2026 trở đi),
 * click cũ trước đó không có dữ liệu. */
function sourceClicksInRange(from, to) {
  const totals = {};
  Object.entries(utmClicks).forEach(([day, bySource]) => {
    if (from && day < from) return;
    if (to && day > to) return;
    Object.entries(bySource).forEach(([source, n]) => {
      totals[source] = (totals[source] || 0) + n;
    });
  });
  return totals;
}

/** Gộp đơn (chưa huỷ, đúng khoảng ngày đang chọn ở ô thống kê) theo
 * utmSource — đơn không có nguồn (khách vào thẳng, không qua link gắn mã)
 * gộp chung vào "Không rõ nguồn". Sắp theo doanh thu cao xuống thấp. */
function renderSourceStats() {
  const box = document.getElementById("source-stats-box");
  const from = document.getElementById("stats-from").value;
  const to = document.getElementById("stats-to").value;
  const counted = orders.filter((o) => orderInRange(o, from, to) && o.status !== "huy");
  const clicks = sourceClicksInRange(from, to);

  const groups = {};
  Object.entries(clicks).forEach(([source, n]) => {
    groups[source] = { clicks: n, count: 0, revenue: 0 };
  });
  counted.forEach((o) => {
    const key = o.utmSource || "Không rõ nguồn";
    if (!groups[key]) groups[key] = { clicks: 0, count: 0, revenue: 0 };
    groups[key].count++;
    groups[key].revenue += o.total;
  });

  if (!Object.keys(groups).length) {
    box.innerHTML = '<p style="color:var(--ink-soft); padding:10px 0">Chưa có đơn hoặc lượt click nào trong khoảng này.</p>';
    return;
  }

  const rows = Object.entries(groups).sort((a, b) => b[1].revenue - a[1].revenue);
  box.innerHTML = `
    <div style="overflow-x:auto">
      <table class="admin-table">
        <thead><tr><th>Nguồn</th><th>Lượt click</th><th>Số đơn</th><th>Tỉ lệ ra đơn</th><th>Doanh thu</th></tr></thead>
        <tbody>
          ${rows
            .map(([source, s]) => {
              const rate = s.clicks ? `${((s.count / s.clicks) * 100).toFixed(1)}%` : "—";
              return `
            <tr>
              <td><b>${esc(source)}</b></td>
              <td>${s.clicks || "—"}</td>
              <td>${s.count}</td>
              <td>${rate}</td>
              <td><b>${formatVnd(s.revenue)}</b></td>
            </tr>`;
            })
            .join("")}
        </tbody>
      </table>
    </div>
    <p style="color:var(--ink-soft); font-size:0.82rem; margin-top:10px">Lượt click chỉ đếm được từ lúc bật tính năng này (18/8/2026), link bấm trước đó không có số liệu.</p>`;
}

/* ================== DANH MỤC SẢN PHẨM ================== */
function renderCatChips() {
  document.getElementById("cat-chips").innerHTML = categories
    .map(
      (c) => `
      <span class="cat-chip">
        ${esc(c.icon)} ${esc(c.label)}
        <button type="button" data-edit-cat="${esc(c.id)}" title="Sửa">✏️</button>
        <button type="button" class="del-cat" data-del-cat="${esc(c.id)}" title="Xoá">✕</button>
      </span>`
    )
    .join("");
}

function fillCategorySelect() {
  const opts = categories.map((c) => `<option value="${esc(c.id)}">${esc(c.icon)} ${esc(c.label)}</option>`).join("");

  const sel = document.getElementById("product-cat-select");
  const keep = sel.value;
  sel.innerHTML = opts;
  if (keep && categories.some((c) => c.id === keep)) sel.value = keep;

  const bulkSel = document.getElementById("product-bulk-cat-select");
  if (bulkSel) bulkSel.innerHTML = opts;
}

function rebuildCatLabels() {
  CAT_LABELS = Object.fromEntries(categories.map((c) => [c.id, `${c.icon} ${c.label}`]));
}

const categoryModal = document.getElementById("category-modal");
const categoryForm = document.getElementById("category-form");

document.getElementById("add-cat-btn").addEventListener("click", () => {
  document.getElementById("category-modal-title").textContent = "Thêm danh mục";
  categoryForm.reset();
  categoryForm.elements.editId.value = "";
  categoryModal.classList.add("open");
});

document.getElementById("cat-chips").addEventListener("click", async (e) => {
  const editId = e.target.dataset.editCat;
  const delId = e.target.dataset.delCat;

  if (editId) {
    const c = categories.find((x) => x.id === editId);
    if (!c) return;
    document.getElementById("category-modal-title").textContent = "Sửa danh mục";
    categoryForm.elements.editId.value = c.id;
    categoryForm.elements.icon.value = c.icon;
    categoryForm.elements.label.value = c.label;
    categoryModal.classList.add("open");
  }

  if (delId) {
    const c = categories.find((x) => x.id === delId);
    if (!c) return;

    // Cho biết luôn danh mục này đang có bao nhiêu sản phẩm — server sẽ chặn
    // nếu còn hàng, nói trước để khỏi bấm rồi mới biết
    const dangDung = products.filter((p) => p.cat === delId).length;
    const ok = await askDelete({
      icon: "🏷️",
      title: `Xoá danh mục "${c.icon} ${c.label}"?`,
      text: dangDung
        ? `Danh mục này đang có ${dangDung} sản phẩm.`
        : "Danh mục này chưa có sản phẩm nào.",
      warn: dangDung
        ? `Phải chuyển ${dangDung} sản phẩm sang danh mục khác trước thì mới xoá được.`
        : "",
      yes: "Xoá danh mục",
    });
    if (!ok) return;

    try {
      await api(`/api/categories/${encodeURIComponent(delId)}`, { method: "DELETE" });
      showToast("Đã xoá danh mục");
      await refreshCategories();
    } catch (err) {
      if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
    }
  }
});

categoryForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = categoryForm.elements;
  const body = { icon: f.icon.value, label: f.label.value };
  try {
    if (f.editId.value) {
      await api(`/api/categories/${encodeURIComponent(f.editId.value)}`, {
        method: "PUT",
        body: JSON.stringify(body),
      });
      showToast("Đã lưu danh mục ✓");
    } else {
      await api("/api/categories", { method: "POST", body: JSON.stringify(body) });
      showToast("Đã thêm danh mục mới 🎉");
    }
    categoryModal.classList.remove("open");
    await refreshCategories();
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  }
});

async function refreshCategories() {
  categories = await api("/api/categories");
  rebuildCatLabels();
  renderCatChips();
  renderProductCatFilterBar();
  fillCategorySelect();
  renderProducts(); // đổi nhãn danh mục trong bảng theo dữ liệu mới
}

/** Dải chip lọc sản phẩm theo danh mục — vẽ lại mỗi khi danh mục đổi (thêm/
 * sửa/xoá), vì đây là danh sách động chứ không cố định như các tab trạng thái. */
function renderProductCatFilterBar() {
  const bar = document.getElementById("product-cat-filter-bar");
  const keep = productCatFilter;
  bar.innerHTML =
    `<button type="button" class="chip${keep === "all" ? " active" : ""}" data-pcat="all">Tất cả danh mục</button>` +
    categories
      .map(
        (c) =>
          `<button type="button" class="chip${keep === c.id ? " active" : ""}" data-pcat="${esc(c.id)}">${esc(c.icon)} ${esc(c.label)}</button>`
      )
      .join("");
  // Danh mục đang lọc bị xoá mất thì quay về "Tất cả" cho khỏi lọc ra rỗng
  if (keep !== "all" && !categories.some((c) => c.id === keep)) {
    productCatFilter = "all";
    bar.querySelector('[data-pcat="all"]').classList.add("active");
  }
}

/* ================== SẢN PHẨM ================== */
function productThumb(p) {
  const img = (p.images || [])[0];
  if (img) return `<img src="${esc(img)}" alt="" loading="lazy" />`;
  return p.bag
    ? `<svg style="--bag:${esc(p.bag)}"><use href="#bag"/></svg>`
    : esc(p.emoji || "🛍️");
}

/** Bỏ dấu + chữ thường, để gõ "bim sua" vẫn tìm ra "bỉm sữa". */
function noAccent(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase();
}

let productFilter = "all";
let productCatFilter = "all";

function inStock(x) {
  return (x?.stock ?? null) !== 0;
}

/** Sản phẩm hết hàng hẳn: có phân loại thì mọi phân loại đều hết. */
function productSoldOut(p) {
  const variants = p.variants || [];
  return variants.length ? variants.every((v) => !inStock(v)) : !inStock(p);
}

/** Sản phẩm khớp ô tìm kiếm — tìm theo tên, nhãn, SKU (cả SKU từng phân loại)
    và tên danh mục — đồng thời khớp đúng tab trạng thái + danh mục đang chọn. */
function filteredProducts() {
  const q = noAccent(document.getElementById("product-search").value.trim());
  return products
    .filter((p) => {
      if (productFilter === "active") return p.active !== false;
      if (productFilter === "hidden") return p.active === false;
      if (productFilter === "soldout") return productSoldOut(p);
      return true;
    })
    .filter((p) => productCatFilter === "all" || p.cat === productCatFilter)
    .filter((p) => {
      if (!q) return true;
      return noAccent(
        [p.name, p.tag, p.sku, CAT_LABELS[p.cat] || p.cat, ...(p.variants || []).map((v) => `${v.name} ${v.sku || ""}`)]
          .filter(Boolean)
          .join(" ")
      ).includes(q);
    });
}

let selectedProductIds = new Set();

/** Đúng những sản phẩm đang hiện trên trang phân trang hiện tại (sau khi đã
 * lọc theo từ khoá) — dùng cho cả vẽ danh sách lẫn "Chọn tất cả đang hiện". */
function currentPageProducts() {
  const st = pageState("products");
  return paginate(filteredProducts(), st.page, st.pageSize).pageItems;
}

function renderProducts() {
  const list = filteredProducts();

  document.getElementById("product-count").textContent =
    list.length === products.length ? `(${products.length})` : `(${list.length}/${products.length})`;

  // Bỏ chọn những sản phẩm không còn khớp từ khoá tìm kiếm nữa — vẫn giữ
  // lựa chọn khi chỉ đơn giản chuyển trang, để chọn hàng loạt xuyên trang được
  const listIds = new Set(list.map((p) => p.id));
  [...selectedProductIds].forEach((id) => {
    if (!listIds.has(id)) selectedProductIds.delete(id);
  });

  if (!list.length) {
    document.getElementById("product-rows").innerHTML =
      '<tr><td colspan="9" style="text-align:center; color:var(--ink-soft); padding:26px">Không có sản phẩm nào khớp từ khoá.</td></tr>';
    document.getElementById("product-pagination").innerHTML = "";
    updateProductBulkBar();
    updateProductSelectAll();
    return;
  }

  const st = pageState("products");
  const pag = paginate(list, st.page, st.pageSize);
  st.page = pag.page;

  document.getElementById("product-rows").innerHTML = pag.pageItems
    .map((p, i) => {
      const active = p.active !== false;
      return `
      <tr data-id="${esc(p.id)}" class="${active ? "" : "row-hidden"}">
        <td><input type="checkbox" class="product-check" data-id="${esc(p.id)}" style="width:auto; margin:0" ${selectedProductIds.has(p.id) ? "checked" : ""} /></td>
        <td>${pag.start + i + 1}</td>
        <td><span class="thumb-cell">${productThumb(p)}</span></td>
        <td><b>${esc(p.name)}</b><br><small style="color:var(--ink-soft)">${esc(p.tag || "")}</small></td>
        <td>${CAT_LABELS[p.cat] || esc(p.cat)}</td>
        <td><b>${formatVnd(p.price)}</b>${p.oldPrice ? `<br><small style="text-decoration:line-through;color:var(--ink-soft)">${formatVnd(p.oldPrice)}</small>` : ""}</td>
        <td>${p.featured ? "⭐" : ""}</td>
        <td>${active
          ? '<span class="order-status status-xac-nhan">✅ Đang bán</span>'
          : '<span class="order-status status-moi">🚫 Đã ẩn</span>'}</td>
        <td style="white-space:nowrap">
          <button class="btn-sm ${active ? "btn-del" : "btn-edit"}" data-toggle="1">${active ? "Ẩn" : "Hiện"}</button>
          <button class="btn-sm btn-edit">Sửa</button>
          <button class="btn-sm btn-del">Xoá</button>
        </td>
      </tr>`;
    })
    .join("");
  document.getElementById("product-pagination").innerHTML =
    paginationControlsHtml("products", pag.page, pag.totalPages, st.pageSize);

  updateProductBulkBar();
  updateProductSelectAll();
}
onPaginationChange("products", renderProducts);

function updateProductBulkBar() {
  const bar = document.getElementById("product-bulk-bar");
  const count = selectedProductIds.size;
  bar.classList.toggle("hidden", count === 0);
  document.getElementById("product-bulk-count").textContent = `Đã chọn ${count} sản phẩm`;
}

function updateProductSelectAll() {
  const items = currentPageProducts();
  const allChk = document.getElementById("product-select-all");
  allChk.checked = items.length > 0 && items.every((p) => selectedProductIds.has(p.id));
  allChk.disabled = items.length === 0;
}

document.getElementById("product-select-all").addEventListener("change", (e) => {
  const items = currentPageProducts();
  items.forEach((p) => (e.target.checked ? selectedProductIds.add(p.id) : selectedProductIds.delete(p.id)));
  renderProducts();
});

document.getElementById("product-bulk-clear").addEventListener("click", () => {
  selectedProductIds.clear();
  renderProducts();
});

document.getElementById("product-rows").addEventListener("change", (e) => {
  const chk = e.target.closest(".product-check");
  if (!chk) return;
  if (chk.checked) selectedProductIds.add(chk.dataset.id);
  else selectedProductIds.delete(chk.dataset.id);
  updateProductBulkBar();
  updateProductSelectAll();
});

document.getElementById("product-bulk-bar").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-bulk]");
  if (!btn) return;
  const action = btn.dataset.bulk;
  const ids = [...selectedProductIds];
  if (!ids.length) return;

  let catValue = "";
  if (action === "cat") {
    catValue = document.getElementById("product-bulk-cat-select").value;
    if (!catValue) return;
  }

  document.querySelectorAll("#product-bulk-bar button").forEach((b) => (b.disabled = true));
  let okCount = 0;
  for (const id of ids) {
    try {
      if (action === "show" || action === "hide") {
        await api(`/api/products/${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: JSON.stringify({ active: action === "show" }),
        });
      } else if (action === "cat") {
        // Đổi danh mục hàng loạt phải gửi cả sản phẩm (PUT thay toàn bộ, không
        // phải PATCH từng phần) — thiếu trường nào là mất trường đó (ảnh, mô
        // tả…), nên phải lấy nguyên bản ghi hiện có rồi chỉ đổi mỗi "cat".
        const p = products.find((x) => x.id === id);
        if (!p) continue;
        await api(`/api/products/${encodeURIComponent(id)}`, {
          method: "PUT",
          body: JSON.stringify({ ...p, cat: catValue }),
        });
      }
      okCount++;
    } catch (err) {
      if (err.message === "unauthorized") return;
    }
  }
  document.querySelectorAll("#product-bulk-bar button").forEach((b) => (b.disabled = false));
  showToast(`Đã cập nhật ${okCount}/${ids.length} sản phẩm ✓`);
  selectedProductIds.clear();
  await refreshProducts();
});

document.getElementById("product-search").addEventListener("input", () => {
  pageState("products").page = 1;
  renderProducts();
});

document.querySelectorAll("[data-pfilter]").forEach((chip) => {
  chip.addEventListener("click", () => {
    document.querySelectorAll("[data-pfilter]").forEach((c) => c.classList.remove("active"));
    chip.classList.add("active");
    productFilter = chip.dataset.pfilter;
    pageState("products").page = 1;
    renderProducts();
  });
});

// Chip danh mục vẽ lại động (thêm/sửa/xoá danh mục) nên phải bắt sự kiện kiểu
// uỷ quyền trên khung chứa, không gán trực tiếp từng chip như ở trên
document.getElementById("product-cat-filter-bar").addEventListener("click", (e) => {
  const chip = e.target.closest("[data-pcat]");
  if (!chip) return;
  document.querySelectorAll("#product-cat-filter-bar [data-pcat]").forEach((c) => c.classList.remove("active"));
  chip.classList.add("active");
  productCatFilter = chip.dataset.pcat;
  pageState("products").page = 1;
  renderProducts();
});

const productModal = document.getElementById("product-modal");
const productForm = document.getElementById("product-form");

function openProductModal(p) {
  document.getElementById("product-modal-title").textContent = p ? "Sửa sản phẩm" : "Thêm sản phẩm";
  productForm.reset();
  productForm.elements.editId.value = p ? p.id : "";
  productImages.clear();
  contentImages.clear();
  productVariants.clear();
  if (p) {
    productForm.elements.name.value = p.name;
    productForm.elements.price.value = p.price;
    productForm.elements.oldPrice.value = p.oldPrice || "";
    productForm.elements.cat.value = p.cat;
    productForm.elements.tag.value = p.tag || "";
    productForm.elements.sku.value = p.sku || "";
    productForm.elements.stock.value = p.stock ?? "";
    productForm.elements.emoji.value = p.emoji || "";
    productForm.elements.thumb.value = p.thumb || "cream";
    productForm.elements.featured.checked = !!p.featured;
    productForm.elements.active.checked = p.active !== false;
    productForm.elements.shortDesc.value = p.shortDesc || "";
    productForm.elements.desc.value = p.desc || "";
    productForm.elements.usp.value = (p.usp || []).join("\n");
    productForm.elements.video.value = p.video || "";
    productImages.set(p.images);
    contentImages.set(p.contentImages);
    productVariants.set(p);
  }
  productModal.classList.add("open");
}

document.getElementById("add-product-btn").addEventListener("click", () => openProductModal(null));

productForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = productForm.elements;

  const body = {
    name: f.name.value,
    price: parseInt(f.price.value, 10),
    oldPrice: f.oldPrice.value ? parseInt(f.oldPrice.value, 10) : null,
    cat: f.cat.value,
    tag: f.tag.value,
    sku: f.sku.value,
    // Chuỗi rỗng = không theo dõi tồn, khác hẳn với 0 = hết hàng
    stock: f.stock.value === "" ? null : Number(f.stock.value),
    emoji: f.emoji.value || "🛍️",
    thumb: f.thumb.value,
    featured: f.featured.checked,
    active: f.active.checked,
    images: productImages.get(),
    shortDesc: f.shortDesc.value,
    desc: f.desc.value,
    contentImages: contentImages.get(),
    usp: f.usp.value,
    video: f.video.value,
    // Nhóm nào chưa đặt tên, tổ hợp nào chưa điền giá thì tự bỏ qua,
    // không chặn lưu cả form
    ...productVariants.get(),
  };
  try {
    if (f.editId.value) {
      await api(`/api/products/${encodeURIComponent(f.editId.value)}`, {
        method: "PUT",
        body: JSON.stringify(body),
      });
      showToast("Đã lưu thay đổi ✓");
    } else {
      await api("/api/products", { method: "POST", body: JSON.stringify(body) });
      showToast("Đã thêm sản phẩm mới 🎉");
    }
    productModal.classList.remove("open");
    await refreshProducts();
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  }
});

document.getElementById("product-rows").addEventListener("click", async (e) => {
  const row = e.target.closest("tr");
  if (!row) return;
  const p = products.find((x) => x.id === row.dataset.id);
  if (!p) return;

  if (e.target.dataset.toggle) {
    const active = p.active !== false;
    try {
      await api(`/api/products/${encodeURIComponent(p.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ active: !active }),
      });
      showToast(active ? "Đã ẩn sản phẩm khỏi web" : "Sản phẩm đã hiện lại trên web ✓");
      await refreshProducts();
    } catch (err) {
      if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
    }
    return;
  }

  if (e.target.classList.contains("btn-edit")) openProductModal(p);

  if (e.target.classList.contains("btn-del")) {
    const ok = await askDelete({
      icon: "📦",
      title: `Xoá hẳn sản phẩm "${p.name}"?`,
      text: "Muốn tạm ngừng bán thì bấm \"Ẩn\" thay vì Xoá — sản phẩm vẫn còn để bật lại sau.",
      warn: "Xoá rồi không lấy lại được.",
      yes: "Xoá hẳn",
    });
    if (!ok) return;
    try {
      await api(`/api/products/${encodeURIComponent(p.id)}`, { method: "DELETE" });
      showToast("Đã xoá sản phẩm");
      await refreshProducts();
    } catch (err) {
      if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
    }
  }
});

/* ================== ĐƠN HÀNG ================== */
let orderFilter = "all";
let selectedOrderIds = new Set();

function filteredOrders() {
  return orderFilter === "all" ? orders : orders.filter((o) => o.status === orderFilter);
}

// Icon gợi ý cho vài nguồn hay gặp — nguồn khác vẫn hiện được, chỉ là icon
// chung chung, vì utm_source là chữ tự do (chủ shop tự gắn vào link quảng cáo)
const SOURCE_ICONS = { facebook: "📘", tiktok: "🎵", zalo: "💬", google: "🔍", instagram: "📸" };

function orderSourceHtml(o) {
  if (!o.utmSource) return "";
  // So khớp kiểu "chứa chữ" chứ không đòi khớp y hệt — nguồn dự phòng lấy từ
  // tên miền trang giới thiệu tới (VD "facebook.com") vẫn nhận ra được icon
  const srcLower = o.utmSource.toLowerCase();
  const iconKey = Object.keys(SOURCE_ICONS).find((k) => srcLower.includes(k));
  const icon = iconKey ? SOURCE_ICONS[iconKey] : "📍";
  const medium = o.utmMedium ? ` (${esc(o.utmMedium)})` : "";
  const campaign = o.utmCampaign ? ` · ${esc(o.utmCampaign)}` : "";
  return `<div style="font-size:0.85rem; color:var(--ink-soft)">${icon} Nguồn: <b>${esc(o.utmSource)}</b>${medium}${campaign}</div>`;
}

/** Đúng những đơn đang hiện trên trang phân trang hiện tại (sau khi đã lọc
 * theo trạng thái) — dùng cho cả vẽ danh sách lẫn "Chọn tất cả đơn đang hiện". */
function currentPageOrders() {
  const st = pageState("orders");
  return paginate(filteredOrders(), st.page, st.pageSize).pageItems;
}

function renderOrders() {
  const list = document.getElementById("order-list");
  const filtered = filteredOrders();

  // Bỏ chọn những đơn không còn khớp bộ lọc nữa (đổi hẳn sang bộ lọc khác,
  // hoặc đơn vừa bị xoá) — vẫn giữ lựa chọn khi chỉ đơn giản chuyển trang
  // trong cùng bộ lọc, để chọn hàng loạt xuyên nhiều trang được
  const filteredIds = new Set(filtered.map((o) => o.id));
  [...selectedOrderIds].forEach((id) => {
    if (!filteredIds.has(id)) selectedOrderIds.delete(id);
  });

  if (orders.length === 0) {
    list.innerHTML =
      '<p style="color:var(--ink-soft); text-align:center; padding:30px 0">Chưa có đơn nào — chia sẻ web cho các mẹ thôi! 🧡</p>';
    document.getElementById("order-pagination").innerHTML = "";
  } else if (filtered.length === 0) {
    list.innerHTML = '<p style="color:var(--ink-soft); text-align:center; padding:30px 0">Không có đơn nào ở mục này.</p>';
    document.getElementById("order-pagination").innerHTML = "";
  } else {
    const st = pageState("orders");
    const pag = paginate(filtered, st.page, st.pageSize);
    st.page = pag.page;
    list.innerHTML = pag.pageItems
      .map(
        (o) => `
        <div class="order-card" data-id="${esc(o.id)}">
          <div class="order-head">
            <label style="display:flex; align-items:center; gap:10px; cursor:pointer">
              <input type="checkbox" class="order-check" data-id="${esc(o.id)}" style="width:auto; margin:0" ${selectedOrderIds.has(o.id) ? "checked" : ""} />
              <b>${esc(o.id)}</b> · ${esc(o.ts)}
            </label>
            <span class="order-status status-${esc(o.status)}">${STATUS_LABELS[o.status] || o.status}</span>
          </div>
          <div><b>${esc(o.name)}</b> — ${esc(o.phone)}</div>
          <div style="font-size:0.92rem; color:var(--ink-soft)">📍 ${esc(o.address)}${o.note ? ` · 📝 ${esc(o.note)}` : ""}</div>
          ${orderSourceHtml(o)}
          <div class="order-items">
            ${o.items.map((it) => `${esc(it.name)} ×${it.qty}`).join(" · ")}
          </div>
          <div class="order-money">
            <span>Hàng: <b>${formatVnd(o.subtotal ?? o.total)}</b></span>
            <span>Ship: <b>${(o.shipFee ?? 0) === 0 ? "miễn phí" : formatVnd(o.shipFee)}</b></span>
            <span class="order-grand">Tổng: <b>${formatVnd(o.total)}</b></span>
          </div>
          <div class="order-actions">
            <button class="btn-sm btn-edit" data-status="xac-nhan">Xác nhận</button>
            <button class="btn-sm btn-edit" data-status="da-gui">Đã gửi hàng</button>
            <button class="btn-sm btn-edit" data-status="da-nhan">Đã giao xong</button>
            <button class="btn-sm btn-del" data-status="huy">Huỷ đơn</button>
          </div>
        </div>`
      )
      .join("");
    document.getElementById("order-pagination").innerHTML =
      paginationControlsHtml("orders", pag.page, pag.totalPages, st.pageSize);
  }

  updateOrderBulkBar();
  updateOrderSelectAll();
}
onPaginationChange("orders", renderOrders);

function updateOrderBulkBar() {
  const bar = document.getElementById("order-bulk-bar");
  const count = selectedOrderIds.size;
  bar.classList.toggle("hidden", count === 0);
  document.getElementById("order-bulk-count").textContent = `Đã chọn ${count} đơn`;
}

function updateOrderSelectAll() {
  const items = currentPageOrders();
  const allChk = document.getElementById("order-select-all");
  allChk.checked = items.length > 0 && items.every((o) => selectedOrderIds.has(o.id));
  allChk.disabled = items.length === 0;
}

document.querySelectorAll("[data-ofilter]").forEach((chip) => {
  chip.addEventListener("click", () => {
    document.querySelectorAll("[data-ofilter]").forEach((c) => c.classList.remove("active"));
    chip.classList.add("active");
    orderFilter = chip.dataset.ofilter;
    pageState("orders").page = 1;
    renderOrders();
  });
});

document.getElementById("order-select-all").addEventListener("change", (e) => {
  const items = currentPageOrders();
  items.forEach((o) => (e.target.checked ? selectedOrderIds.add(o.id) : selectedOrderIds.delete(o.id)));
  renderOrders();
});

document.getElementById("order-bulk-clear").addEventListener("click", () => {
  selectedOrderIds.clear();
  renderOrders();
});

document.getElementById("order-list").addEventListener("change", (e) => {
  const chk = e.target.closest(".order-check");
  if (!chk) return;
  if (chk.checked) selectedOrderIds.add(chk.dataset.id);
  else selectedOrderIds.delete(chk.dataset.id);
  updateOrderBulkBar();
  updateOrderSelectAll();
});

document.getElementById("order-list").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-status]");
  if (!btn) return;
  const card = btn.closest(".order-card");
  try {
    await api(`/api/orders/${encodeURIComponent(card.dataset.id)}`, {
      method: "PATCH",
      body: JSON.stringify({ status: btn.dataset.status }),
    });
    showToast("Đã cập nhật đơn ✓");
    await refreshOrders();
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  }
});

document.getElementById("order-bulk-bar").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-bulk-status]");
  if (!btn) return;
  const status = btn.dataset.bulkStatus;
  const ids = [...selectedOrderIds];
  if (!ids.length) return;

  if (status === "huy") {
    const ok = await askDelete({
      icon: "🚫",
      title: `Huỷ ${ids.length} đơn đã chọn?`,
      text: "Số lượng hàng trong các đơn này sẽ được hoàn lại kho.",
      warn: "Không hoàn tác được hàng loạt — huỷ nhầm phải mở lại từng đơn sửa lại.",
      yes: `Huỷ ${ids.length} đơn`,
    });
    if (!ok) return;
  }

  document.querySelectorAll("#order-bulk-bar button").forEach((b) => (b.disabled = true));
  let okCount = 0;
  for (const id of ids) {
    try {
      await api(`/api/orders/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ status }) });
      okCount++;
    } catch (err) {
      if (err.message === "unauthorized") return;
    }
  }
  document.querySelectorAll("#order-bulk-bar button").forEach((b) => (b.disabled = false));
  selectedOrderIds.clear();
  showToast(`Đã cập nhật ${okCount}/${ids.length} đơn ✓`);
  await refreshOrders();
});

/* ================== BLOG ================== */
function renderPosts() {
  if (!posts.length) {
    document.getElementById("post-rows").innerHTML = "";
    document.getElementById("post-pagination").innerHTML = "";
    return;
  }
  const st = pageState("posts");
  const pag = paginate(posts, st.page, st.pageSize);
  st.page = pag.page;

  document.getElementById("post-rows").innerHTML = pag.pageItems
    .map((p, i) => {
      const published = p.status === "published";
      return `
      <tr data-id="${esc(p.id)}" class="${published ? "" : "row-hidden"}">
        <td>${pag.start + i + 1}</td>
        <td>
          <b>${esc(p.title)}</b>
          ${Object.entries(p.social || {})
            .filter(([, v]) => v.ok)
            .map(([k]) => `<span class="posted-badge">${{ facebook: "FB", instagram: "IG", threads: "Threads" }[k] || k}</span>`)
            .join("")}
        </td>
        <td>${published
          ? '<span class="order-status status-xac-nhan">✅ Đã đăng</span>'
          : '<span class="order-status status-moi">🚫 Nháp / đã ẩn</span>'}</td>
        <td>${esc(p.author)}</td>
        <td><small>${esc(p.ts)}</small></td>
        <td style="white-space:nowrap">
          ${published ? '<button class="btn-sm btn-edit" data-share="1">📣 Chia sẻ</button>' : ""}
          <button class="btn-sm ${published ? "btn-del" : "btn-edit"}" data-toggle="1">${published ? "Ẩn" : "Hiện"}</button>
          <button class="btn-sm btn-edit">Sửa</button>
          <button class="btn-sm btn-del">Xoá</button>
        </td>
      </tr>`;
    })
    .join("");
  document.getElementById("post-pagination").innerHTML =
    paginationControlsHtml("posts", pag.page, pag.totalPages, st.pageSize);
}
onPaginationChange("posts", renderPosts);

const postModal = document.getElementById("post-modal");
const postForm = document.getElementById("post-form");

/** Xoá nội dung đã gõ ở khung nhờ AI (định nghĩa ở mục CÀI ĐẶT AI bên dưới). */
function resetAiPanel() {
  ["ai-topic", "ai-image-prompt", "ai-theme", "ai-hashtags"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = "";
  });
  const ideas = document.getElementById("ai-ideas-list");
  ideas.innerHTML = "";
  ideas.classList.add("hidden");
  if (typeof aiBusy === "function") aiBusy(null);
}

/** Lấy danh sách hashtag đang hiện trong ô (không có #), bỏ khoảng trắng thừa. */
function currentAiHashtags() {
  return document
    .getElementById("ai-hashtags")
    .value.split(/[\s,]+/)
    .map((t) => t.replace(/^#/, "").trim())
    .filter(Boolean);
}

function openPostModal(p) {
  document.getElementById("post-modal-title").textContent = p ? "Sửa bài viết" : "Viết bài mới";
  postForm.reset();
  postForm.elements.editId.value = p ? p.id : "";
  postCover.clear();
  postImages.clear();
  resetAiPanel();
  if (p) {
    postForm.elements.title.value = p.title;
    postForm.elements.content.value = p.content;
    postForm.elements.status.value = p.status;
    postForm.elements.video.value = p.video || "";
    postCover.set([p.cover]);
    postImages.set(p.images);
  }
  postModal.classList.add("open");
}

document.getElementById("add-post-btn").addEventListener("click", () => openPostModal(null));

/**
 * Lưu bài từ form hiện tại. overrideStatus ép trạng thái (VD "published" cho
 * nút gộp "Lưu & đăng MXH") — bỏ trống thì lấy đúng ô Trạng thái trên form.
 * Trả về bài đã lưu (có id) để dùng tiếp cho bước chia sẻ.
 */
async function savePost(overrideStatus) {
  const f = postForm.elements;
  if (!f.title.value.trim() || !f.content.value.trim()) {
    throw new Error("Cần có tiêu đề và nội dung bài viết");
  }
  const body = {
    title: f.title.value,
    content: f.content.value,
    status: overrideStatus || f.status.value,
    cover: postCover.get()[0] || "",
    images: postImages.get(),
    video: f.video.value,
  };

  const saved = f.editId.value
    ? await api(`/api/posts/${encodeURIComponent(f.editId.value)}`, {
        method: "PUT",
        body: JSON.stringify(body),
      })
    : await api("/api/posts", { method: "POST", body: JSON.stringify(body) });

  // Lưu lần đầu xong thì gán editId — bấm lưu tiếp (kể cả nút gộp) sẽ SỬA
  // đúng bài đó thay vì tạo bài mới.
  f.editId.value = saved.id;
  return saved;
}

postForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const wasNew = !postForm.elements.editId.value;
  try {
    const saved = await savePost();
    showToast(
      wasNew
        ? saved.status === "published"
          ? "Bài đã lên web 🎉"
          : "Đã lưu nháp ✓"
        : "Đã lưu thay đổi ✓"
    );
    postModal.classList.remove("open");
    await refreshPosts();
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  }
});

document.getElementById("post-save-share-btn").addEventListener("click", async (e) => {
  const btn = e.target;
  const oldText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Đang lưu…";
  try {
    const saved = await savePost("published");
    showToast("Đã đăng bài lên web 🎉 — mở khung chia sẻ…");
    postModal.classList.remove("open");
    await refreshPosts();
    openShareModal(saved, currentAiHashtags());
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = oldText;
  }
});

document.getElementById("post-rows").addEventListener("click", async (e) => {
  const row = e.target.closest("tr");
  if (!row) return;
  const p = posts.find((x) => x.id === row.dataset.id);
  if (!p) return;

  if (e.target.dataset.share) {
    openShareModal(p);
    return;
  }

  if (e.target.dataset.toggle) {
    const published = p.status === "published";
    try {
      await api(`/api/posts/${encodeURIComponent(p.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ status: published ? "draft" : "published" }),
      });
      showToast(published ? "Đã ẩn bài viết khỏi web" : "Bài đã hiện lại trên web ✓");
      await refreshPosts();
    } catch (err) {
      if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
    }
    return;
  }

  if (e.target.classList.contains("btn-edit")) openPostModal(p);

  if (e.target.classList.contains("btn-del")) {
    const ok = await askDelete({
      icon: "📝",
      title: `Xoá hẳn bài viết "${p.title}"?`,
      text: "Muốn gỡ khỏi web thôi thì bấm \"Ẩn\" thay vì Xoá — bài vẫn còn để đăng lại sau.",
      warn: "Xoá rồi không lấy lại được.",
      yes: "Xoá hẳn",
    });
    if (!ok) return;
    try {
      await api(`/api/posts/${encodeURIComponent(p.id)}`, { method: "DELETE" });
      showToast("Đã xoá bài viết");
      await refreshPosts();
    } catch (err) {
      if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
    }
  }
});

/* ================== KHÁCH HÀNG ================== */
function renderCustomers() {
  const q = (document.getElementById("customer-search").value || "").trim().toLowerCase();
  const list = q
    ? customers.filter((c) =>
        [c.name, c.phone, c.email, c.username].join(" ").toLowerCase().includes(q)
      )
    : customers;

  const tbody = document.getElementById("customer-rows");

  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="11" style="text-align:center; color:var(--ink-soft); padding:30px 0">
      ${customers.length === 0
        ? "Chưa có khách nào đăng ký — chia sẻ trang Đăng ký ưu đãi cho các mẹ nhé! 🧡"
        : "Không tìm thấy khách nào khớp từ khoá."}
    </td></tr>`;
    document.getElementById("customer-pagination").innerHTML = "";
    return;
  }

  const st = pageState("customers");
  const pag = paginate(list, st.page, st.pageSize);
  st.page = pag.page;

  tbody.innerHTML = pag.pageItems
    .map(
      (c, i) => `
      <tr data-id="${esc(c.id)}">
        <td>${pag.start + i + 1}</td>
        <td><b>${esc(c.id)}</b></td>
        <td><b>${esc(c.name)}</b></td>
        <td>${c.username ? "@" + esc(c.username) : '<small style="color:var(--ink-soft)">—</small>'}</td>
        <td><a href="tel:${esc(c.phone.replace(/\s/g, ""))}" style="color:var(--accent-dark); font-weight:700">${esc(c.phone)}</a></td>
        <td><a href="mailto:${esc(c.email)}" style="color:var(--accent-dark)">${esc(c.email)}</a></td>
        <td>${c.baby ? esc(c.baby) : '<small style="color:var(--ink-soft)">—</small>'}</td>
        <td>${c.hasPassword ? '<span style="color:#4c8f3a; font-weight:700">✅ Đã kích hoạt</span>' : '<span style="color:var(--ink-soft)">— Chưa kích hoạt</span>'}</td>
        <td>
          <button class="btn-sm ${c.unlimitedSpins ? "btn-edit" : ""}" data-toggle-spin
            title="${c.unlimitedSpins ? "Đang không giới hạn — bấm để trả về giới hạn 1 lượt/ngày" : "Bấm để cho tài khoản này quay không giới hạn"}">
            ${c.unlimitedSpins ? "♾️ Không giới hạn" : "🔒 1 lượt/ngày"}
          </button>
        </td>
        <td><small>${esc(c.ts)}</small></td>
        <td><button class="btn-sm btn-del">Xoá</button></td>
      </tr>`
    )
    .join("");
  document.getElementById("customer-pagination").innerHTML =
    paginationControlsHtml("customers", pag.page, pag.totalPages, st.pageSize);
}
onPaginationChange("customers", renderCustomers);

document.getElementById("customer-search").addEventListener("input", () => {
  pageState("customers").page = 1;
  renderCustomers();
});

document.getElementById("customer-rows").addEventListener("click", async (e) => {
  if (e.target.closest("[data-toggle-spin]")) {
    const row = e.target.closest("tr");
    const c = customers.find((x) => x.id === row.dataset.id);
    if (!c) return;
    try {
      const saved = await api(`/api/customers/${encodeURIComponent(c.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ unlimitedSpins: !c.unlimitedSpins }),
      });
      Object.assign(c, saved);
      renderCustomers();
      showToast(c.unlimitedSpins ? `${c.name}: quay không giới hạn ♾️` : `${c.name}: trở lại 1 lượt/ngày`);
    } catch (err) {
      if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
    }
    return;
  }

  if (!e.target.classList.contains("btn-del")) return;
  const row = e.target.closest("tr");
  const c = customers.find((x) => x.id === row.dataset.id);
  if (!c) return;
  const ok = await askDelete({
    icon: "🧡",
    title: `Xoá khách "${c.name}" khỏi danh sách thành viên?`,
    text: "Thông tin liên hệ của khách này sẽ mất khỏi danh sách.",
    warn: "Xoá rồi không lấy lại được.",
    yes: "Xoá khách",
  });
  if (!ok) return;
  try {
    await api(`/api/customers/${encodeURIComponent(c.id)}`, { method: "DELETE" });
    showToast("Đã xoá khách hàng");
    await refreshCustomers();
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  }
});

/* Xuất CSV mở được bằng Excel */
document.getElementById("export-customers").addEventListener("click", () => {
  if (customers.length === 0) {
    showToast("Chưa có khách nào để xuất 🧺");
    return;
  }
  const cell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = [
    ["Ma", "Ho ten", "Username", "So dien thoai", "Email", "Giai doan be", "Tai khoan", "Ngay dang ky"],
    ...customers.map((c) => [
      c.id, c.name, c.username || "", c.phone, c.email, c.baby,
      c.hasPassword ? "Da kich hoat" : "Chua kich hoat", c.ts,
    ]),
  ];
  const csv = rows.map((r) => r.map(cell).join(",")).join("\r\n");
  // BOM để Excel đọc đúng tiếng Việt
  const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `khach-hang-wihahome-${customers.length}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
  showToast("Đã tải file danh sách khách 📄");
});

/* ================== ĐÁNH GIÁ ================== */
let reviewFilter = "all";

function productName(id) {
  const p = products.find((x) => x.id === id);
  return p ? p.name : id;
}

function renderReviews() {
  const list = document.getElementById("review-admin-list");

  const items = reviews.filter((r) =>
    reviewFilter === "pending" ? r.hidden
    : reviewFilter === "shown" ? !r.hidden
    : true
  );

  if (!items.length) {
    list.innerHTML = `<p style="color:var(--ink-soft); text-align:center; padding:30px 0">${
      reviews.length === 0
        ? "Chưa có đánh giá nào từ khách ⭐"
        : "Không có đánh giá nào trong mục này."
    }</p>`;
    document.getElementById("review-pagination").innerHTML = "";
    return;
  }

  const st = pageState("reviews");
  const pag = paginate(items, st.page, st.pageSize);
  st.page = pag.page;

  list.innerHTML = pag.pageItems
    .map(
      (r) => `
      <div class="order-card" data-id="${esc(r.id)}">
        <div class="order-head">
          <div>
            <b>${esc(r.name)}</b>
            <span class="stars">${"★".repeat(r.rating)}${"☆".repeat(5 - r.rating)}</span>
            <small style="color:var(--ink-soft)"> · ${esc(r.ts)}</small>
          </div>
          <span class="order-status ${r.hidden ? "status-moi" : "status-xac-nhan"}">
            ${r.hidden ? "⏳ Đang ẩn" : "✅ Đang hiện"}
          </span>
        </div>
        <div style="font-size:0.9rem; color:var(--ink-soft); margin-bottom:6px">
          📦 ${esc(productName(r.productId))}
        </div>
        <div class="order-items" style="color:var(--ink)">${esc(r.content).replace(/\n/g, "<br>")}</div>
        <div class="order-actions">
          <button class="btn-sm ${r.hidden ? "btn-edit" : "btn-del"}" data-toggle="1">
            ${r.hidden ? "Hiện lên web" : "Ẩn khỏi web"}
          </button>
          <a class="btn-sm btn-edit" style="text-decoration:none; display:inline-block"
             href="san-pham-chi-tiet.html?id=${encodeURIComponent(r.productId)}"
             target="_blank" rel="noopener">Xem sản phẩm ↗</a>
          <button class="btn-sm btn-del" data-del="1">Xoá</button>
        </div>
      </div>`
    )
    .join("");
  document.getElementById("review-pagination").innerHTML =
    paginationControlsHtml("reviews", pag.page, pag.totalPages, st.pageSize);
}
onPaginationChange("reviews", renderReviews);

document.querySelectorAll("[data-rfilter]").forEach((chip) => {
  chip.addEventListener("click", () => {
    document.querySelectorAll("[data-rfilter]").forEach((c) => c.classList.remove("active"));
    chip.classList.add("active");
    reviewFilter = chip.dataset.rfilter;
    pageState("reviews").page = 1;
    renderReviews();
  });
});

document.getElementById("review-admin-list").addEventListener("click", async (e) => {
  const card = e.target.closest(".order-card");
  if (!card) return;
  const r = reviews.find((x) => x.id === card.dataset.id);
  if (!r) return;

  try {
    if (e.target.dataset.toggle) {
      await api(`/api/reviews/${encodeURIComponent(r.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ hidden: !r.hidden }),
      });
      showToast(r.hidden ? "Đánh giá đã hiện lên web ✓" : "Đã ẩn đánh giá");
      await refreshReviews();
    } else if (e.target.dataset.del) {
      const ok = await askDelete({
        icon: "⭐",
        title: `Xoá hẳn đánh giá của "${r.name}"?`,
        text: "Muốn giấu khỏi web thôi thì bấm \"Ẩn\" thay vì Xoá.",
        warn: "Xoá rồi không lấy lại được.",
        yes: "Xoá đánh giá",
      });
      if (!ok) return;
      await api(`/api/reviews/${encodeURIComponent(r.id)}`, { method: "DELETE" });
      showToast("Đã xoá đánh giá");
      await refreshReviews();
    }
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  }
});

/* ================== TÀI KHOẢN ================== */
function renderUsers() {
  if (!users.length) {
    document.getElementById("user-rows").innerHTML = "";
    document.getElementById("user-pagination").innerHTML = "";
    return;
  }
  const st = pageState("users");
  const pag = paginate(users, st.page, st.pageSize);
  st.page = pag.page;

  document.getElementById("user-rows").innerHTML = pag.pageItems
    .map(
      (u, i) => `
      <tr data-username="${esc(u.username)}">
        <td>${pag.start + i + 1}</td>
        <td><b>${esc(u.username)}</b>${u.username === me.username ? ' <small style="color:var(--accent-dark)">(bạn)</small>' : ""}</td>
        <td>${esc(u.name)}</td>
        <td>${u.perms.length
          ? u.perms.map((p) => `<span class="order-status status-da-gui" style="margin:2px 4px 2px 0; display:inline-block">${PERM_LABELS[p] || p}</span>`).join("")
          : '<small style="color:var(--ink-soft)">Chưa có quyền nào</small>'}</td>
        <td style="white-space:nowrap">
          <button class="btn-sm btn-edit">Sửa</button>
          ${u.username === me.username ? "" : '<button class="btn-sm btn-del">Xoá</button>'}
        </td>
      </tr>`
    )
    .join("");
  document.getElementById("user-pagination").innerHTML =
    paginationControlsHtml("users", pag.page, pag.totalPages, st.pageSize);
}
onPaginationChange("users", renderUsers);

const userModal = document.getElementById("user-modal");
const userForm = document.getElementById("user-form");

function openUserModal(u) {
  document.getElementById("user-modal-title").textContent = u ? `Sửa tài khoản — ${u.username}` : "Thêm tài khoản";
  userForm.reset();
  userForm.elements.editUsername.value = u ? u.username : "";
  userForm.elements.username.disabled = !!u;
  userForm.elements.password.placeholder = u ? "Để trống nếu không đổi" : "Ít nhất 6 ký tự";
  userForm.elements.password.required = !u;
  if (u) {
    userForm.elements.username.value = u.username;
    userForm.elements.name.value = u.name;
    userForm.querySelectorAll('input[name="perm"]').forEach((cb) => {
      cb.checked = u.perms.includes(cb.value);
    });
  }
  userModal.classList.add("open");
}

document.getElementById("add-user-btn").addEventListener("click", () => openUserModal(null));

userForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = userForm.elements;
  const perms = [...userForm.querySelectorAll('input[name="perm"]:checked')].map((cb) => cb.value);
  try {
    if (f.editUsername.value) {
      await api(`/api/users/${encodeURIComponent(f.editUsername.value)}`, {
        method: "PUT",
        body: JSON.stringify({
          name: f.name.value,
          perms,
          password: f.password.value || null,
        }),
      });
      showToast("Đã lưu tài khoản ✓");
      // Tự sửa quyền của chính mình thì nạp lại giao diện
      if (f.editUsername.value === me.username) await boot();
    } else {
      await api("/api/users", {
        method: "POST",
        body: JSON.stringify({
          username: f.username.value,
          name: f.name.value,
          password: f.password.value,
          perms,
        }),
      });
      showToast("Đã tạo tài khoản mới 🎉");
    }
    userModal.classList.remove("open");
    await refreshUsers();
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  }
});

document.getElementById("user-rows").addEventListener("click", async (e) => {
  const row = e.target.closest("tr");
  if (!row) return;
  const u = users.find((x) => x.username === row.dataset.username);
  if (!u) return;

  if (e.target.classList.contains("btn-edit")) openUserModal(u);

  if (e.target.classList.contains("btn-del")) {
    const ok = await askDelete({
      icon: "👥",
      title: `Xoá tài khoản "${u.username}"?`,
      text: "Người này sẽ không đăng nhập vào trang quản trị được nữa.",
      warn: "Xoá rồi không lấy lại được.",
      yes: "Xoá tài khoản",
    });
    if (!ok) return;
    try {
      await api(`/api/users/${encodeURIComponent(u.username)}`, { method: "DELETE" });
      showToast("Đã xoá tài khoản");
      await refreshUsers();
    } catch (err) {
      if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
    }
  }
});

/* ================== BANNER TRANG CHỦ (SLIDE) ================== */
function renderSlides() {
  const list = document.getElementById("slide-list");

  if (!slides.length) {
    list.innerHTML =
      '<p style="color:var(--ink-soft); text-align:center; padding:30px 0">' +
      'Chưa có slide nào — bấm <b>+ Thêm slide</b>. Khi chưa có slide, trang chủ dùng nội dung mặc định.</p>';
    return;
  }

  list.innerHTML = slides
    .map(
      (s, i) => `
      <div class="order-card slide-row" data-id="${esc(s.id)}">
        <div class="slide-thumb">${
          s.image
            ? `<img src="${esc(s.image)}" alt="" />`
            : '<span title="Slide chỉ có chữ">Aa</span>'
        }</div>

        <div style="flex:1; min-width:0">
          <div class="order-head" style="margin-bottom:4px">
            <div>
              <b>${esc(s.title || "(không tiêu đề)")}</b>
              <small style="color:var(--ink-soft)"> · slide ${i + 1}/${slides.length}</small>
            </div>
            <span class="order-status ${s.active ? "status-xac-nhan" : "status-moi"}">
              ${s.active ? "✅ Đang bật" : "⏸ Đang tắt"}
            </span>
          </div>
          ${s.subtitle ? `<div style="font-size:0.9rem; color:var(--ink-soft)">${esc(s.subtitle)}</div>` : ""}
          ${s.btnText ? `<div style="font-size:0.85rem; color:var(--ink-soft); margin-top:4px">🔗 ${esc(s.btnText)} → ${esc(s.btnLink)}</div>` : ""}
          <div class="order-actions" style="margin-top:10px">
            <button class="btn-sm btn-edit" data-move="-1" ${i === 0 ? "disabled" : ""}>↑</button>
            <button class="btn-sm btn-edit" data-move="1" ${i === slides.length - 1 ? "disabled" : ""}>↓</button>
            <button class="btn-sm btn-edit" data-edit="1">Sửa</button>
            <button class="btn-sm btn-del" data-del="1">Xoá</button>
          </div>
        </div>
      </div>`
    )
    .join("");
}

const slideModal = document.getElementById("slide-modal");
const slideForm = document.getElementById("slide-form");

function openSlideModal(s) {
  document.getElementById("slide-modal-title").textContent = s ? "Sửa slide" : "Thêm slide";
  slideForm.reset();
  slideForm.elements.editId.value = s ? s.id : "";
  slideImage.clear();
  if (s) {
    slideForm.elements.title.value = s.title || "";
    slideForm.elements.subtitle.value = s.subtitle || "";
    slideForm.elements.text.value = s.text || "";
    slideForm.elements.btnText.value = s.btnText || "";
    slideForm.elements.btnLink.value = s.btnLink || "";
    slideForm.elements.btn2Text.value = s.btn2Text || "";
    slideForm.elements.btn2Link.value = s.btn2Link || "";
    slideForm.elements.active.checked = !!s.active;
    slideImage.set([s.image]);
  } else {
    slideForm.elements.active.checked = true;
  }
  slideModal.classList.add("open");
}

document.getElementById("add-slide-btn").addEventListener("click", () => openSlideModal(null));

slideForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = slideForm.elements;
  const body = {
    image: slideImage.get()[0] || "",
    title: f.title.value,
    subtitle: f.subtitle.value,
    text: f.text.value,
    btnText: f.btnText.value,
    btnLink: f.btnLink.value,
    btn2Text: f.btn2Text.value,
    btn2Link: f.btn2Link.value,
    active: f.active.checked,
  };
  try {
    if (f.editId.value) {
      await api(`/api/slides/${encodeURIComponent(f.editId.value)}`, {
        method: "PUT",
        body: JSON.stringify(body),
      });
      showToast("Đã lưu slide ✓");
    } else {
      await api("/api/slides", { method: "POST", body: JSON.stringify(body) });
      showToast("Đã thêm slide mới 🎉");
    }
    slideModal.classList.remove("open");
    await refreshSlides();
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  }
});

document.getElementById("slide-list").addEventListener("click", async (e) => {
  const row = e.target.closest(".slide-row");
  if (!row) return;
  const idx = slides.findIndex((x) => x.id === row.dataset.id);
  if (idx < 0) return;
  const s = slides[idx];

  try {
    if (e.target.dataset.edit) {
      openSlideModal(s);
    } else if (e.target.dataset.del) {
      const ok = await askDelete({
        icon: "🖼️",
        title: `Xoá slide "${s.title || s.id}"?`,
        text: "Slide này sẽ biến mất khỏi banner trang chủ.",
        warn: "Xoá rồi không lấy lại được.",
        yes: "Xoá slide",
      });
      if (!ok) return;
      await api(`/api/slides/${encodeURIComponent(s.id)}`, { method: "DELETE" });
      showToast("Đã xoá slide");
      await refreshSlides();
    } else if (e.target.dataset.move) {
      const to = idx + Number(e.target.dataset.move);
      if (to < 0 || to >= slides.length) return;
      const ids = slides.map((x) => x.id);
      [ids[idx], ids[to]] = [ids[to], ids[idx]];
      await api("/api/slides/reorder", { method: "POST", body: JSON.stringify({ ids }) });
      await refreshSlides();
    }
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  }
});

/* ================== CÀI ĐẶT AI ================== */
const aiForm = document.getElementById("ai-form");

function renderAi(cfg) {
  const f = aiForm.elements;
  f.provider.value = cfg.provider || "openai";
  f.imageProvider.value = cfg.imageProvider || cfg.provider || "openai";
  f.openaiTextModel.value = cfg.openaiTextModel || "";
  f.openaiImageModel.value = cfg.openaiImageModel || "";
  f.geminiTextModel.value = cfg.geminiTextModel || "";
  f.geminiImageModel.value = cfg.geminiImageModel || "";
  f.cloudflareAccountId.value = cfg.cloudflareAccountId || "";
  f.cloudflareImageModel.value = cfg.cloudflareImageModel || "";
  f.brandVoice.value = cfg.brandVoice || "";
  // Không bao giờ điền lại khoá — server không gửi khoá về
  f.openaiKey.value = "";
  f.geminiKey.value = "";
  f.cloudflareToken.value = "";

  const daCo = "✅ Đã có khoá — để trống nếu không muốn đổi";
  const chuaCo = "⚠️ Chưa có khoá";
  document.getElementById("openai-status").innerHTML = cfg.hasOpenaiKey ? daCo : chuaCo;
  document.getElementById("gemini-status").innerHTML = cfg.hasGeminiKey ? daCo : chuaCo;
  document.getElementById("cloudflare-status").innerHTML = cfg.hasCloudflareKey ? daCo : chuaCo;
}

async function saveAi(extra = {}) {
  const f = aiForm.elements;
  return api("/api/ai/settings", {
    method: "PUT",
    body: JSON.stringify({
      provider: f.provider.value,
      imageProvider: f.imageProvider.value,
      openaiKey: f.openaiKey.value,
      geminiKey: f.geminiKey.value,
      cloudflareToken: f.cloudflareToken.value,
      cloudflareAccountId: f.cloudflareAccountId.value,
      openaiTextModel: f.openaiTextModel.value,
      openaiImageModel: f.openaiImageModel.value,
      geminiTextModel: f.geminiTextModel.value,
      geminiImageModel: f.geminiImageModel.value,
      cloudflareImageModel: f.cloudflareImageModel.value,
      brandVoice: f.brandVoice.value,
      ...extra,
    }),
  });
}

aiForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = aiForm.querySelector('button[type="submit"]');
  btn.disabled = true;
  btn.textContent = "Đang lưu…";
  try {
    renderAi(await saveAi());
    showToast("Đã lưu cài đặt AI ✓");
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "Lưu cài đặt AI";
  }
});

// Xoá khoá của một nhà cung cấp
aiForm.addEventListener("click", async (e) => {
  const clear = e.target.dataset?.clear;
  if (!clear) return;
  const TEN = { openai: "ChatGPT", gemini: "Gemini", cloudflare: "Cloudflare" };
  const CO = { openai: "clearOpenai", gemini: "clearGemini", cloudflare: "clearCloudflare" };
  const ten = TEN[clear];
  const ok = await askDelete({
    icon: "🔑",
    title: `Xoá khoá API của ${ten}?`,
    text: `Sau đó không sinh bài hay sinh ảnh bằng ${ten} được nữa, tới khi khai lại khoá mới.`,
    yes: "Xoá khoá",
  });
  if (!ok) return;
  try {
    renderAi(await saveAi({ [CO[clear]]: true }));
    showToast(`Đã xoá khoá ${ten}`);
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  }
});

// Kiểm tra kết nối — lưu trước rồi gọi thử để khoá vừa dán được dùng ngay
aiForm.addEventListener("click", async (e) => {
  const test = e.target.dataset?.test;
  if (!test) return;
  const btn = e.target;
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Đang thử…";
  try {
    renderAi(await saveAi());
    const res = await api("/api/ai/test", {
      method: "POST",
      body: JSON.stringify({ provider: test }),
    });
    showToast(`✅ Kết nối được — ${res.model}`);
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`❌ ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
});

// Xem model nào khoá này thật sự dùng được — bấm vào tên là điền thẳng vào ô,
// khỏi phải gõ tay rồi sai chính tả
aiForm.addEventListener("click", async (e) => {
  const prov = e.target.dataset?.models;
  if (!prov) return;
  const btn = e.target;
  const old = btn.textContent;
  const box = document.getElementById(`model-list-${prov}`);
  btn.disabled = true;
  btn.textContent = "Đang hỏi…";
  try {
    renderAi(await saveAi()); // Lưu khoá vừa dán trước, rồi mới hỏi
    const res = await api(`/api/ai/models?provider=${encodeURIComponent(prov)}`);
    const nhom = (nhan, ds, oInput) =>
      ds.length
        ? `<b>${esc(nhan)}</b><div class="model-chips">${ds
            .map((m) => `<button type="button" data-fill="${esc(oInput)}" data-model="${esc(m)}">${esc(m)}</button>`)
            .join("")}</div>`
        : `<b>${esc(nhan)}</b><p class="field-hint">Khoá này chưa dùng được model nào.</p>`;

    box.innerHTML =
      `<p class="field-hint">Bấm vào tên model để điền vào ô phía trên.</p>` +
      nhom("Model viết chữ", res.text, `${prov}TextModel`) +
      nhom("Model sinh ảnh", res.image, `${prov}ImageModel`);
    box.classList.remove("hidden");
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`❌ ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
});

// Bấm một tên model trong danh sách -> điền vào đúng ô
aiForm.addEventListener("click", (e) => {
  const oInput = e.target.dataset?.fill;
  if (!oInput) return;
  aiForm.elements[oInput].value = e.target.dataset.model;
  showToast(`Đã điền ${e.target.dataset.model} — nhớ bấm Lưu cài đặt AI`);
});

/* ================== NHỜ AI VIẾT BÀI ================== */
const aiNote = document.getElementById("ai-note");
const aiNoteDefault = aiNote.innerHTML;

function aiBusy(msg) {
  if (msg) {
    aiNote.innerHTML = msg;
    aiNote.classList.add("working");
  } else {
    aiNote.innerHTML = aiNoteDefault;
    aiNote.classList.remove("working");
  }
}

document.getElementById("ai-write-btn").addEventListener("click", async (e) => {
  const topic = document.getElementById("ai-topic").value.trim();
  if (topic.length < 5) {
    showToast("Nhập chủ đề bài viết trước nhé");
    document.getElementById("ai-topic").focus();
    return;
  }

  const btn = e.target;
  btn.disabled = true;
  btn.textContent = "Đang viết…";
  aiBusy("⏳ AI đang viết, có thể mất 10–40 giây…");
  try {
    const res = await api("/api/ai/write", {
      method: "POST",
      body: JSON.stringify({
        topic,
        paragraphs: Number(document.getElementById("ai-paragraphs").value) || 6,
        provider: document.getElementById("ai-pick-provider").value,
      }),
    });
    const f = postForm.elements;
    // Chỉ ghi đè tiêu đề khi đang trống, tránh xoá mất tiêu đề bạn đã đặt
    if (!f.title.value.trim()) f.title.value = res.title;
    f.content.value = res.content;
    document.getElementById("ai-hashtags").value = (res.hashtags || []).map((t) => "#" + t).join(" ");
    showToast(`Đã sinh bài bằng ${res.provider === "openai" ? "ChatGPT" : "Gemini"} ✓`);
    aiBusy("✅ Xong — đọc lại và sửa cho đúng giọng shop trước khi đăng nhé.");
    setTimeout(() => aiBusy(null), 6000);
  } catch (err) {
    aiBusy(null);
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "Sinh bài viết";
  }
});

document.getElementById("ai-image-btn").addEventListener("click", async (e) => {
  const promptEl = document.getElementById("ai-image-prompt");
  const prompt = promptEl.value.trim();
  const title = postForm.elements.title.value.trim();
  const content = postForm.elements.content.value.trim();

  // Bỏ trống mô tả thì để server tự nghĩ mô tả từ chính bài viết
  if (prompt.length < 5 && !title && !content) {
    showToast("Viết bài (hoặc gõ mô tả ảnh) trước rồi mới sinh ảnh được nhé");
    promptEl.focus();
    return;
  }

  const provider = document.getElementById("ai-pick-image-provider")?.value || "";
  const soAnh = Math.max(1, Math.min(6, Number(document.getElementById("ai-image-count").value) || 1));
  const tuNghi = prompt.length < 5;

  const btn = e.target;
  btn.disabled = true;
  aiBusy(tuNghi ? "🎨 AI đang đọc bài để nghĩ ảnh…" : "🎨 Đang vẽ…");

  try {
    // Chưa gõ mô tả thì nhờ AI đọc bài, đặt mỗi ảnh một cảnh khác nhau —
    // dùng chung một mô tả cho nhiều ảnh sẽ ra mấy tấm na ná nhau
    let danhSach;
    if (tuNghi) {
      btn.textContent = "Đang nghĩ…";
      const res = await api("/api/ai/image-prompts", {
        method: "POST",
        body: JSON.stringify({ title, content: content.slice(0, 4000), count: soAnh, provider }),
      });
      danhSach = res.prompts;
      promptEl.value = danhSach[0] || "";
    } else {
      danhSach = Array(soAnh).fill(prompt);
    }

    // Vẽ từng ảnh một, mỗi ảnh một lượt gọi — lâu nhưng thấy được tiến độ, và
    // hỏng ở ảnh thứ 3 thì 2 ảnh đầu vẫn còn dùng được
    const xong = [];
    for (let i = 0; i < soAnh; i++) {
      btn.textContent = soAnh > 1 ? `Đang vẽ ${i + 1}/${soAnh}…` : "Đang vẽ…";
      aiBusy(`🎨 Đang vẽ ảnh ${i + 1}/${soAnh}, mỗi ảnh mất 10–60 giây…`);
      try {
        const res = await api("/api/ai/image", {
          method: "POST",
          body: JSON.stringify({ prompt: danhSach[i], shape: "landscape", provider }),
        });
        xong.push(res.url);
        // Gắn dần chứ không đợi xong hết, để thấy ảnh hiện ra từng cái
        postCover.set([xong[0]]);
        if (xong.length > 1) postImages.set(xong.slice(1));
      } catch (err) {
        if (err.message === "unauthorized") throw err;
        // Vẽ được vài tấm rồi mới hỏng thì giữ lại, chỉ báo phần còn thiếu
        showToast(`Ảnh ${i + 1} lỗi: ${err.message}`);
        break;
      }
    }

    if (!xong.length) {
      aiBusy(null);
      return;
    }
    showToast(`Đã sinh ${xong.length}/${soAnh} ảnh ✓`);
    aiBusy(
      xong.length > 1
        ? `✅ Ảnh 1 làm ảnh bìa, ${xong.length - 1} ảnh còn lại nằm ở khung 🖼️ Ảnh trong bài. ` +
            "Đặt con trỏ vào chỗ muốn trong ô Nội dung rồi bấm Chèn dưới mỗi ảnh."
        : "✅ Ảnh bìa đã gắn vào bài. Không thích thì bấm ✕ rồi sinh lại."
    );
    setTimeout(() => aiBusy(null), 9000);
  } catch (err) {
    aiBusy(null);
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "Sinh ảnh";
  }
});

/* ================== GỢI Ý CHỦ ĐỀ ================== */
const ideasList = document.getElementById("ai-ideas-list");

document.getElementById("ai-ideas-btn").addEventListener("click", async (e) => {
  const btn = e.target;
  btn.disabled = true;
  btn.textContent = "Đang nghĩ…";
  aiBusy("💡 AI đang nghĩ chủ đề, khoảng 10–30 giây…");
  try {
    const res = await api("/api/ai/ideas", {
      method: "POST",
      body: JSON.stringify({
        theme: document.getElementById("ai-theme").value,
        count: 6,
        provider: document.getElementById("ai-pick-provider").value,
      }),
    });

    ideasList.innerHTML = res.ideas
      .map(
        (it) => `
        <button type="button" class="idea-card" data-title="${esc(it.title)}">
          <b>${esc(it.title)}</b>
          ${it.angle ? `<small>${esc(it.angle)}</small>` : ""}
          ${it.keywords ? `<small class="kw">🔎 ${esc(it.keywords)}</small>` : ""}
        </button>`
      )
      .join("");
    ideasList.classList.remove("hidden");
    aiBusy("👆 Bấm vào chủ đề bạn thích để đưa xuống ô dưới, rồi bấm Sinh bài viết.");
  } catch (err) {
    aiBusy(null);
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "Gợi ý chủ đề";
  }
});

// Bấm vào một gợi ý -> đưa vào ô chủ đề và ô tiêu đề
ideasList.addEventListener("click", (e) => {
  const card = e.target.closest(".idea-card");
  if (!card) return;
  const title = card.dataset.title;
  document.getElementById("ai-topic").value = title;
  if (!postForm.elements.title.value.trim()) postForm.elements.title.value = title;
  ideasList.querySelectorAll(".idea-card").forEach((c) => (c.style.borderColor = "transparent"));
  card.style.borderColor = "var(--accent)";
  showToast("Đã chọn chủ đề — bấm Sinh bài viết nhé");
});

/* ================== MẠNG XÃ HỘI ================== */
const socialForm = document.getElementById("social-form");
let socialCfg = {};

function renderSocial(cfg) {
  socialCfg = cfg;
  const f = socialForm.elements;
  f.siteUrl.value = cfg.siteUrl || "";
  f.fbPageId.value = cfg.fbPageId || "";
  f.igUserId.value = cfg.igUserId || "";
  f.threadsUserId.value = cfg.threadsUserId || "";
  f.hashtags.value = cfg.hashtags || "";
  f.fbToken.value = "";
  f.threadsToken.value = "";

  document.getElementById("fb-status").textContent = cfg.hasFbToken
    ? "✅ Đã có token — để trống nếu không muốn đổi"
    : "⚠️ Chưa có token";
  document.getElementById("threads-status").textContent = cfg.hasThreadsToken
    ? "✅ Đã có token Threads"
    : "⚠️ Chưa có token Threads";
}

async function saveSocial(extra = {}) {
  const f = socialForm.elements;
  return api("/api/social/settings", {
    method: "PUT",
    body: JSON.stringify({
      siteUrl: f.siteUrl.value,
      fbPageId: f.fbPageId.value,
      igUserId: f.igUserId.value,
      threadsUserId: f.threadsUserId.value,
      fbToken: f.fbToken.value,
      threadsToken: f.threadsToken.value,
      hashtags: f.hashtags.value,
      ...extra,
    }),
  });
}

socialForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = socialForm.querySelector('button[type="submit"]');
  btn.disabled = true;
  btn.textContent = "Đang lưu…";
  try {
    renderSocial(await saveSocial());
    showToast("Đã lưu kết nối mạng xã hội ✓");
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "Lưu kết nối";
  }
});

socialForm.addEventListener("click", async (e) => {
  const which = e.target.dataset?.clearSocial;
  if (!which) return;
  const ten = which === "fb" ? "Facebook / Instagram" : "Threads";
  const ok = await askDelete({
    icon: "📣",
    title: `Xoá token ${ten}?`,
    text: `Sau đó không đăng bài lên ${ten} được nữa, tới khi khai lại token mới.`,
    yes: "Xoá token",
  });
  if (!ok) return;
  try {
    renderSocial(await saveSocial(which === "fb" ? { clearFb: true } : { clearThreads: true }));
    showToast(`Đã xoá token ${ten}`);
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  }
});

/* ---------- Modal chia sẻ ---------- */
const shareModal = document.getElementById("share-modal");
let sharePost = null;

/** aiTags (tuỳ chọn): mảng hashtag không có # — gắn thêm vào cuối nội dung soạn sẵn. */
function openShareModal(post, aiTags) {
  sharePost = post;
  document.getElementById("share-result").innerHTML = "";

  const daDang = post.social || {};
  const lichSu = Object.entries(daDang)
    .map(([k, v]) => `${k}: ${v.ok ? `đã đăng ${v.at}` : `lỗi ${v.at}`}`)
    .join(" · ");

  document.getElementById("share-post-info").innerHTML = `
    <b>${esc(post.title)}</b><br>
    ${post.cover ? "🖼️ Có ảnh bìa" : "⚠️ Chưa có ảnh bìa — Instagram sẽ không đăng được"}
    ${lichSu ? `<br><small style="color:var(--ink-soft)">${esc(lichSu)}</small>` : ""}`;

  const dau = (post.content || "").split("\n\n")[0].trim();
  let caption = `${post.title}\n\n${dau}`;
  if (aiTags && aiTags.length) {
    caption += `\n\n${aiTags.map((t) => "#" + t).join(" ")}`;
  }
  document.getElementById("share-caption").value = caption;

  // Không có ảnh bìa thì bỏ tick Instagram cho khỏi lỗi
  shareModal.querySelectorAll(".share-picks input").forEach((cb) => {
    if (cb.value === "instagram") cb.checked = false;
    if (cb.value === "facebook") cb.checked = true;
  });

  shareModal.classList.add("open");
}

document.getElementById("share-copy").addEventListener("click", async () => {
  const link = socialCfg.siteUrl
    ? `${socialCfg.siteUrl}/bai-viet.html?id=${sharePost.id}`
    : "(chưa khai địa chỉ web)";
  const text =
    document.getElementById("share-caption").value +
    (socialCfg.hashtags ? `\n\n${socialCfg.hashtags}` : "") +
    `\n\n${link}`;
  try {
    await navigator.clipboard.writeText(text);
    showToast("Đã sao chép — dán lên TikTok/Zalo được rồi 📋");
  } catch {
    showToast("Trình duyệt không cho sao chép, bạn bôi đen rồi copy tay nhé");
  }
});

document.getElementById("share-go").addEventListener("click", async (e) => {
  const platforms = [...shareModal.querySelectorAll(".share-picks input:checked")].map((c) => c.value);
  if (!platforms.length) {
    showToast("Chọn ít nhất một nơi để đăng");
    return;
  }

  const btn = e.target;
  const box = document.getElementById("share-result");
  btn.disabled = true;
  btn.textContent = "Đang đăng…";
  box.innerHTML = '<div class="share-line">⏳ Đang gửi lên mạng xã hội…</div>';

  try {
    const res = await api("/api/social/publish", {
      method: "POST",
      body: JSON.stringify({
        postId: sharePost.id,
        platforms,
        caption: document.getElementById("share-caption").value,
      }),
    });

    const ten = { facebook: "📘 Facebook", instagram: "📸 Instagram", threads: "🧵 Threads" };
    box.innerHTML = res.results
      .map((r) =>
        r.ok
          ? `<div class="share-line ok">✅ ${ten[r.platform]} — đã đăng</div>`
          : `<div class="share-line fail">❌ ${ten[r.platform]} — ${esc(r.error)}</div>`
      )
      .join("");

    const soThanhCong = res.results.filter((r) => r.ok).length;
    showToast(soThanhCong ? `Đã đăng lên ${soThanhCong} nơi ✓` : "Không đăng được nơi nào");
    await refreshPosts();
  } catch (err) {
    box.innerHTML = "";
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "Đăng ngay";
  }
});

/* ================== PHÍ GIAO HÀNG ================== */
const shippingForm = document.getElementById("shipping-form");

function renderShipPreview() {
  const fee = Number(shippingForm.elements.fee.value) || 0;
  const freeFrom = Number(shippingForm.elements.freeFrom.value) || 0;
  const box = document.getElementById("ship-preview");

  if (fee <= 0) {
    box.innerHTML = "🎉 <b>Mọi đơn đều miễn phí giao hàng.</b><br>Trang chủ sẽ hiện: “Freeship mọi đơn”.";
    return;
  }
  if (freeFrom <= 0) {
    box.innerHTML =
      `🚚 <b>Mọi đơn đều cộng ${formatVnd(fee)} phí giao hàng</b> (không có ngưỡng miễn phí).<br>` +
      `Trang chủ sẽ hiện: “Phí giao ${Math.round(fee / 1000)}k”.`;
    return;
  }
  box.innerHTML =
    `🚚 Đơn <b>dưới ${formatVnd(freeFrom)}</b> → cộng thêm <b>${formatVnd(fee)}</b><br>` +
    `🎁 Đơn <b>từ ${formatVnd(freeFrom)}</b> → <b>miễn phí giao hàng</b><br>` +
    `<span style="color:var(--ink-soft)">Giỏ hàng còn nhắc khách “mua thêm X nữa là được miễn phí ship”.</span>`;
}

function renderShipping(cfg) {
  const f = shippingForm.elements;
  f.fee.value = cfg.fee ?? 30000;
  f.freeFrom.value = cfg.freeFrom ?? 399000;
  f.note.value = cfg.note || "";
  renderShipPreview();
}

["fee", "freeFrom"].forEach((name) =>
  shippingForm.elements[name].addEventListener("input", renderShipPreview)
);

shippingForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = shippingForm.elements;
  const btn = shippingForm.querySelector('button[type="submit"]');
  btn.disabled = true;
  btn.textContent = "Đang lưu…";
  try {
    const saved = await api("/api/shipping", {
      method: "PUT",
      body: JSON.stringify({
        fee: Number(f.fee.value) || 0,
        freeFrom: Number(f.freeFrom.value) || 0,
        note: f.note.value,
      }),
    });
    renderShipping(saved);
    showToast("Đã lưu — phí ship áp dụng ngay cho đơn mới ✓");
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "Lưu phí giao hàng";
  }
});

/* ================== HỘP XÁC NHẬN XOÁ ==================
   Thay cho hộp thoại mặc định của trình duyệt — cái đó chữ nhỏ, hiện sát mép
   trên màn hình nên rất dễ bấm nhầm vào "OK" mà không kịp đọc. */
const confirmModal = document.getElementById("confirm-modal");
let confirmResolve = null;

function closeConfirm(answer) {
  confirmModal.classList.remove("open");
  confirmResolve?.(answer);
  confirmResolve = null;
}

document.getElementById("confirm-yes").addEventListener("click", () => closeConfirm(true));
document.getElementById("confirm-no").addEventListener("click", () => closeConfirm(false));
// Bấm ra ngoài hộp = không xoá, cho an toàn
confirmModal.addEventListener("click", (e) => {
  if (e.target === confirmModal) closeConfirm(false);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && confirmModal.classList.contains("open")) closeConfirm(false);
});

/**
 * Hỏi lại trước khi xoá. Dùng thay `confirm()`:
 *     if (!(await askDelete({ title, text }))) return;
 *
 *  title — cái sắp bị xoá, in đậm cho dễ nhận ra
 *  text  — hậu quả, VD "Không hoàn tác được"
 *  warn  — dòng cảnh báo nền đỏ, chỉ hiện khi có
 *  yes   — chữ trên nút xác nhận (mặc định "Xoá")
 */
function askDelete({ title, text = "", warn = "", yes = "Xoá", icon = "🗑️" }) {
  document.getElementById("confirm-icon").textContent = icon;
  document.getElementById("confirm-title").textContent = title;
  document.getElementById("confirm-text").textContent = text;
  document.getElementById("confirm-yes").textContent = yes;

  const warnEl = document.getElementById("confirm-warn");
  warnEl.textContent = warn;
  warnEl.classList.toggle("hidden", !warn);

  confirmModal.classList.add("open");
  // Để con trỏ ở nút "giữ lại" — lỡ bấm Enter theo quán tính thì không mất gì
  document.getElementById("confirm-no").focus();

  return new Promise((resolve) => {
    confirmResolve = resolve;
  });
}

/* ================== CHÂN TRANG ================== */
const footerForm = document.getElementById("footer-form");

/** Mỗi dòng một liên kết: "Tên | đường-dẫn". Thiếu đường dẫn thì để "#". */
function docLienKet(text) {
  return (text || "")
    .split("\n")
    .map((dong) => {
      const [ten, ...phanConLai] = dong.split("|");
      return { text: (ten || "").trim(), url: phanConLai.join("|").trim() || "#" };
    })
    .filter((l) => l.text);
}

const vietLienKet = (links) =>
  (links || []).map((l) => (l.url && l.url !== "#" ? `${l.text} | ${l.url}` : l.text)).join("\n");

function renderFooter(cfg) {
  footerForm.elements.about.value = cfg.about || "";
  footerForm.elements.bottom.value = cfg.bottom || "";
  [0, 1, 2].forEach((i) => {
    const c = (cfg.cols || [])[i] || { title: "", links: [] };
    footerForm.querySelector(`[data-col-title="${i}"]`).value = c.title || "";
    footerForm.querySelector(`[data-col-links="${i}"]`).value = vietLienKet(c.links);
    footerForm.querySelector(`[data-col-legend="${i}"]`).textContent =
      `Cột ${i + 1}${c.title ? ` — hiện đang là "${c.title}"` : ""}`;
  });
}

footerForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = footerForm.querySelector('button[type="submit"]');
  btn.disabled = true;
  btn.textContent = "Đang lưu…";
  try {
    const saved = await api("/api/footer", {
      method: "PUT",
      body: JSON.stringify({
        about: footerForm.elements.about.value,
        bottom: footerForm.elements.bottom.value,
        cols: [0, 1, 2].map((i) => ({
          title: footerForm.querySelector(`[data-col-title="${i}"]`).value,
          links: docLienKet(footerForm.querySelector(`[data-col-links="${i}"]`).value),
        })),
      }),
    });
    renderFooter(saved);
    showToast("Đã lưu chân trang ✓");
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "Lưu chân trang";
  }
});

// Đổi tiêu đề cột thì cập nhật luôn dòng chú thích, khỏi phải lưu mới thấy
[0, 1, 2].forEach((i) => {
  footerForm.querySelector(`[data-col-title="${i}"]`).addEventListener("input", (e) => {
    const title = e.target.value.trim();
    footerForm.querySelector(`[data-col-legend="${i}"]`).textContent = `Cột ${i + 1}${title ? ` — hiện đang là "${title}"` : ""}`;
  });
});

async function refreshFooter() {
  renderFooter(await api("/api/footer"));
}

/* ================== NÚT LIÊN HỆ NỔI ================== */
const contactForm = document.getElementById("contact-form");

function renderContact(cfg) {
  const f = contactForm.elements;
  f.on.checked = cfg.on !== false;
  f.phone.value = cfg.phone || "";
  f.messenger.value = cfg.messenger || "";
  f.zalo.value = cfg.zalo || "";
}

contactForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = contactForm.elements;
  const btn = contactForm.querySelector('button[type="submit"]');
  btn.disabled = true;
  btn.textContent = "Đang lưu…";
  try {
    const saved = await api("/api/contact", {
      method: "PUT",
      body: JSON.stringify({
        on: f.on.checked,
        phone: f.phone.value,
        messenger: f.messenger.value,
        zalo: f.zalo.value,
      }),
    });
    // Server ghép tên trang thành link đầy đủ — hiện lại để shop thấy link thật
    renderContact(saved);
    const soKenh = [saved.phone, saved.messenger, saved.zalo].filter(Boolean).length;
    showToast(
      !saved.on
        ? "Đã lưu — nút liên hệ đang TẮT"
        : soKenh
          ? `Đã lưu — nút liên hệ có ${soKenh} kênh ✓`
          : "Đã lưu, nhưng chưa khai kênh nào nên nút chưa hiện"
    );
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "Lưu nút liên hệ";
  }
});

async function refreshContact() {
  renderContact(await api("/api/contact"));
}

/* ================== MÃ GIẢM GIÁ ================== */
let coupons = [];

function giamGiaLabel(c) {
  return c.type === "percent"
    ? `${c.value}%${c.maxDiscount ? ` (tối đa ${formatVnd(c.maxDiscount)})` : ""}`
    : formatVnd(c.value);
}

function dieuKienLabel(c) {
  return c.minOrder ? `Đơn từ ${formatVnd(c.minOrder)}` : "—";
}

function couponDangChay(c, today) {
  const hetHan = c.expiresAt && c.expiresAt < today;
  const hetLuot = c.usageLimit != null && c.usedCount >= c.usageLimit;
  return c.active && !hetHan && !hetLuot;
}

function couponRowHtml(c, today, stt) {
  const hetHan = c.expiresAt && c.expiresAt < today;
  const hetLuot = c.usageLimit != null && c.usedCount >= c.usageLimit;
  const trangThai = !c.active
    ? '<span class="order-status status-moi">🚫 Tạm tắt</span>'
    : hetHan
      ? '<span class="order-status status-moi">⏰ Hết hạn</span>'
      : hetLuot
        ? '<span class="order-status status-moi">🔒 Hết lượt</span>'
        : '<span class="order-status status-xac-nhan">✅ Đang chạy</span>';
  return `
    <tr data-code="${esc(c.code)}">
      <td>${stt}</td>
      <td><b>${esc(c.code)}</b><br><small style="color:var(--ink-soft)">${c.productId ? `🎯 ${esc(c.productName || "1 sản phẩm")}` : "🏪 Toàn shop"}</small>${c.note ? `<br><small style="color:var(--ink-soft)">${esc(c.note)}</small>` : ""}</td>
      <td>${giamGiaLabel(c)}</td>
      <td>${dieuKienLabel(c)}</td>
      <td>${c.usedCount}${c.usageLimit != null ? ` / ${c.usageLimit}` : ""}</td>
      <td>${c.expiresAt || "Vô hạn"}</td>
      <td>${trangThai}</td>
      <td style="white-space:nowrap">
        <button class="btn-sm btn-edit" data-act="edit">Sửa</button>
        <button class="btn-sm btn-del" data-act="del">Xoá</button>
      </td>
    </tr>`;
}

// Mã shop tự tạo (dùng chung, nhập tay) và mã do vòng quay tự sinh cho từng
// khách trúng thưởng được tách 2 danh sách riêng — mã vòng quay có thể rất
// nhiều (mỗi khách trúng 1 mã), gộp chung sẽ làm bảng dài, rối. Mỗi danh
// sách phân trang riêng, có số thứ tự để dễ đếm/tra cứu.
function renderCoupons() {
  const today = new Date().toISOString().slice(0, 10);
  const shop = coupons.filter((c) => c.source !== "wheel");
  const wheel = coupons.filter((c) => c.source === "wheel");

  const shopSt = pageState("coupons-shop");
  const shopPag = paginate(shop, shopSt.page, shopSt.pageSize);
  shopSt.page = shopPag.page;
  document.getElementById("coupon-rows").innerHTML = shopPag.pageItems
    .map((c, i) => couponRowHtml(c, today, shopPag.start + i + 1))
    .join("");
  document.getElementById("coupon-pagination").innerHTML =
    paginationControlsHtml("coupons-shop", shopPag.page, shopPag.totalPages, shopSt.pageSize);

  const dangChay = wheel.filter((c) => couponDangChay(c, today)).length;
  document.getElementById("wheel-coupon-summary").textContent = wheel.length
    ? `${wheel.length} mã đã tạo từ vòng quay — ${dangChay} còn dùng được, ${wheel.length - dangChay} đã dùng/hết hạn`
    : "Chưa có khách nào trúng mã";

  const wheelSt = pageState("coupons-wheel");
  const wheelPag = paginate(wheel, wheelSt.page, wheelSt.pageSize);
  wheelSt.page = wheelPag.page;
  document.getElementById("wheel-coupon-rows").innerHTML = wheelPag.pageItems
    .map((c, i) => couponRowHtml(c, today, wheelPag.start + i + 1))
    .join("");
  document.getElementById("wheel-coupon-pagination").innerHTML =
    paginationControlsHtml("coupons-wheel", wheelPag.page, wheelPag.totalPages, wheelSt.pageSize);
}
onPaginationChange("coupons-shop", renderCoupons);
onPaginationChange("coupons-wheel", renderCoupons);

const couponModal = document.getElementById("coupon-modal");
const couponForm = document.getElementById("coupon-form");

/** Ô "Áp dụng cho" trong form mã giảm giá — danh sách sản phẩm để chọn mã
 * riêng cho 1 sản phẩm, cập nhật lại mỗi khi danh sách sản phẩm đổi. */
function fillCouponProductSelect() {
  const sel = document.getElementById("coupon-product-select");
  if (!sel) return;
  const keep = sel.value;
  sel.innerHTML =
    `<option value="">🏪 Toàn shop</option>` +
    products.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("");
  if (keep && products.some((p) => p.id === keep)) sel.value = keep;
}

function openCouponModal(c) {
  document.getElementById("coupon-modal-title").textContent = c ? "Sửa mã giảm giá" : "Thêm mã giảm giá";
  couponForm.reset();
  fillCouponProductSelect();
  const f = couponForm.elements;
  if (c) {
    f.code.value = c.code;
    f.code.readOnly = true; // Mã là khoá chính, sửa xong không đổi được nữa
    f.productId.value = c.productId || "";
    f.type.value = c.type;
    f.value.value = c.value;
    f.maxDiscount.value = c.maxDiscount ?? "";
    f.minOrder.value = c.minOrder || "";
    f.expiresAt.value = c.expiresAt || "";
    f.usageLimit.value = c.usageLimit ?? "";
    f.active.checked = c.active !== false;
    f.note.value = c.note || "";
  } else {
    f.code.readOnly = false;
    f.active.checked = true;
  }
  couponModal.classList.add("open");
}

document.getElementById("add-coupon-btn").addEventListener("click", () => openCouponModal(null));

async function handleCouponRowClick(e) {
  const row = e.target.closest("tr");
  if (!row) return;
  const code = row.dataset.code;
  const c = coupons.find((x) => x.code === code);
  if (!c) return;

  if (e.target.dataset.act === "edit") {
    openCouponModal(c);
  } else if (e.target.dataset.act === "del") {
    const ok = await askDelete({
      icon: "🏷️",
      title: `Xoá mã "${c.code}"?`,
      text: c.usedCount ? `Mã này đã được dùng ${c.usedCount} lần.` : "Mã này chưa ai dùng.",
      warn: "Xoá rồi không lấy lại được.",
      yes: "Xoá mã",
    });
    if (!ok) return;
    try {
      await api(`/api/coupons/${encodeURIComponent(code)}`, { method: "DELETE" });
      showToast("Đã xoá mã");
      await refreshCoupons();
    } catch (err) {
      if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
    }
  }
}

document.getElementById("coupon-rows").addEventListener("click", handleCouponRowClick);
document.getElementById("wheel-coupon-rows").addEventListener("click", handleCouponRowClick);

couponForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = couponForm.elements;
  const body = {
    code: f.code.value,
    productId: f.productId.value,
    type: f.type.value,
    value: f.value.value,
    maxDiscount: f.maxDiscount.value,
    minOrder: f.minOrder.value,
    expiresAt: f.expiresAt.value,
    usageLimit: f.usageLimit.value,
    active: f.active.checked,
    note: f.note.value,
  };
  try {
    if (f.code.readOnly) {
      await api(`/api/coupons/${encodeURIComponent(f.code.value)}`, { method: "PUT", body: JSON.stringify(body) });
      showToast("Đã lưu thay đổi ✓");
    } else {
      await api("/api/coupons", { method: "POST", body: JSON.stringify(body) });
      showToast("Đã thêm mã mới 🎉");
    }
    couponModal.classList.remove("open");
    await refreshCoupons();
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  }
});

async function refreshCoupons() {
  coupons = await api("/api/coupons");
  renderCoupons();
}

/* ================== VÒNG QUAY MAY MẮN ================== */
const wheelForm = document.getElementById("wheel-form");
const wheelSlotsBox = document.getElementById("wheel-slots");
let wheelSlotSeq = 0;

function slotRowHtml(s) {
  return `
    <div class="wheel-slot-row" data-sid="${esc(s.id)}">
      <div class="wheel-slot-move">
        <button type="button" data-s-up title="Chuyển lên">↑</button>
        <button type="button" data-s-down title="Chuyển xuống">↓</button>
      </div>
      <input type="text" data-s-label maxlength="40" placeholder="Tên ô — VD: Giảm 10%" value="${esc(s.label || "")}" style="flex:1.3" />
      <select data-s-type style="flex:0 0 130px">
        <option value="none">Không trúng</option>
        <option value="percent">Theo %</option>
        <option value="fixed">Số tiền</option>
        <option value="luck">Chúc bạn may mắn</option>
      </select>
      <input type="number" min="0" data-s-value placeholder="Giá trị" value="${s.value || ""}" style="flex:0 0 90px" />
      <input type="number" min="0" data-s-weight placeholder="Tỉ lệ" value="${s.weight ?? 10}" style="flex:0 0 70px" title="Tỉ lệ trúng — số càng lớn càng dễ ra, 0 = không bao giờ ra" />
      <input type="color" data-s-color value="${esc(s.color || "#f0d9c8")}" style="flex:0 0 40px; padding:2px; height:38px" />
      <button type="button" class="btn-sm btn-del" data-s-del title="Xoá ô">✕</button>
    </div>`;
}

/** Ô đầu thì khoá nút ↑, ô cuối thì khoá nút ↓ — cho khách quản trị biết đang ở biên. */
function updateSlotMoveButtons() {
  const rows = [...wheelSlotsBox.querySelectorAll(".wheel-slot-row")];
  rows.forEach((row, i) => {
    row.querySelector("[data-s-up]").disabled = i === 0;
    row.querySelector("[data-s-down]").disabled = i === rows.length - 1;
  });
}

/** "Không trúng" là ô trang trí, không bao giờ được vòng quay chọn trúng
 * thật (xem server). "Chúc bạn may mắn" thì có trúng thật, chỉ là không có
 * quà thôi. Tên hiển thị của cả 2 loại vẫn để mẹ tự sửa thoải mái — chỉ đổi
 * gợi ý placeholder cho dễ đặt tên, không ép giá trị. */
function syncSlotTypeHint(row) {
  const type = row.querySelector("[data-s-type]").value;
  const hints = {
    none: "Tên ô trang trí — không bao giờ quay trúng thật",
    luck: "VD: Chúc bạn may mắn lần sau",
  };
  row.querySelector("[data-s-label]").placeholder = hints[type] || "Tên ô — VD: Giảm 10%";
}

function renderWheelSlots(slots) {
  wheelSlotsBox.innerHTML = slots.map(slotRowHtml).join("");
  // Chọn đúng loại đang lưu cho từng ô — <select> không đặt được value qua HTML string
  wheelSlotsBox.querySelectorAll(".wheel-slot-row").forEach((row) => {
    const sid = row.dataset.sid;
    const s = slots.find((x) => x.id === sid);
    if (s) row.querySelector("[data-s-type]").value = s.type;
    syncSlotTypeHint(row);
  });
  updateSlotMoveButtons();
}

wheelSlotsBox.addEventListener("change", (e) => {
  if (e.target.matches("[data-s-type]")) {
    syncSlotTypeHint(e.target.closest(".wheel-slot-row"));
  }
});

wheelSlotsBox.addEventListener("click", (e) => {
  if (e.target.closest("[data-s-del]")) {
    e.target.closest(".wheel-slot-row").remove();
    updateSlotMoveButtons();
    return;
  }
  const upBtn = e.target.closest("[data-s-up]");
  if (upBtn) {
    const row = upBtn.closest(".wheel-slot-row");
    const prev = row.previousElementSibling;
    if (prev) wheelSlotsBox.insertBefore(row, prev);
    updateSlotMoveButtons();
    return;
  }
  const downBtn = e.target.closest("[data-s-down]");
  if (downBtn) {
    const row = downBtn.closest(".wheel-slot-row");
    const next = row.nextElementSibling;
    if (next) wheelSlotsBox.insertBefore(next, row);
    updateSlotMoveButtons();
  }
});

document.getElementById("add-slot-btn").addEventListener("click", () => {
  if (wheelSlotsBox.querySelectorAll(".wheel-slot-row").length >= 12) {
    showToast("Tối đa 12 ô thôi");
    return;
  }
  wheelSlotsBox.insertAdjacentHTML(
    "beforeend",
    slotRowHtml({ id: `new${++wheelSlotSeq}`, label: "", type: "none", value: "", weight: 10, color: "#f0d9c8" })
  );
  syncSlotTypeHint(wheelSlotsBox.lastElementChild);
  updateSlotMoveButtons();
});

function renderWheel(cfg) {
  const f = wheelForm.elements;
  f.enabled.checked = !!cfg.enabled;
  f.spinsPerDay.value = cfg.spinsPerDay ?? 1;
  f.title.value = cfg.title || "";
  f.subtitle.value = cfg.subtitle || "";
  renderWheelSlots(cfg.slots || []);
}

wheelForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = wheelForm.elements;
  const slots = [...wheelSlotsBox.querySelectorAll(".wheel-slot-row")].map((row) => ({
    id: row.dataset.sid,
    label: row.querySelector("[data-s-label]").value.trim(),
    type: row.querySelector("[data-s-type]").value,
    value: row.querySelector("[data-s-value]").value,
    weight: row.querySelector("[data-s-weight]").value,
    color: row.querySelector("[data-s-color]").value,
  }));
  const btn = wheelForm.querySelector('button[type="submit"]');
  btn.disabled = true;
  btn.textContent = "Đang lưu…";
  try {
    const saved = await api("/api/wheel", {
      method: "PUT",
      body: JSON.stringify({
        enabled: f.enabled.checked,
        spinsPerDay: f.spinsPerDay.value,
        title: f.title.value,
        subtitle: f.subtitle.value,
        slots,
      }),
    });
    renderWheel(saved);
    showToast("Đã lưu vòng quay ✓");
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "Lưu vòng quay";
  }
});

async function refreshWheel() {
  renderWheel(await api("/api/wheel/admin"));
}

/* ================== CÁC PHẦN TRÊN TRANG CHỦ ================== */
const homeForm = document.getElementById("home-form");
let homeFeaturedIds = [];
// Bản riêng để chọn ở tab này. Không dùng chung `products`/`categories` vì tab
// này nạp song song với tab sản phẩm, ghi đè lẫn nhau là bảng sản phẩm sai.
let hpProducts = [];
let hpCats = [];

const homeFields = () => [...homeForm.querySelectorAll("[data-f]")];

/** Luôn hiện đúng 4 hàng cam kết — hàng nào bỏ trống tiêu đề thì lúc lưu tự bỏ. */
function renderUspRows(items) {
  document.getElementById("usp-rows").innerHTML = [0, 1, 2, 3]
    .map((i) => (items || [])[i] || { icon: "", title: "", sub: "" })
    .map(
      (it) => `
      <div class="usp-row">
        <input type="text" data-usp="icon" maxlength="8" placeholder="Icon" value="${esc(it.icon || "")}" />
        <input type="text" data-usp="title" maxlength="60" placeholder="Tiêu đề — VD: Đổi trả 30 ngày" value="${esc(it.title || "")}" />
        <input type="text" data-usp="sub" maxlength="80" placeholder="Dòng phụ" value="${esc(it.sub || "")}" />
      </div>`
    )
    .join("");
}

function renderFeaturedPicker() {
  const box = document.getElementById("hp-featured-list");
  if (!homeFeaturedIds.length) {
    box.innerHTML =
      '<p class="field-hint">Chưa chọn sản phẩm nào — trang chủ đang tự lấy theo tick “Hiện ở trang chủ”.</p>';
    return;
  }
  box.innerHTML = homeFeaturedIds
    .map((id, i) => {
      const p = hpProducts.find((x) => x.id === id);
      return `
        <div class="hp-item" data-i="${i}">
          <span>${esc(p ? p.name : `${id} (không còn)`)}</span>
          <button type="button" data-act="up" ${i === 0 ? "disabled" : ""} title="Lên trên">▲</button>
          <button type="button" data-act="down" ${i === homeFeaturedIds.length - 1 ? "disabled" : ""} title="Xuống dưới">▼</button>
          <button type="button" class="btn-del" data-act="del" title="Bỏ khỏi trang chủ">✕</button>
        </div>`;
    })
    .join("");
}

function fillFeaturedSelect() {
  document.getElementById("hp-add-product").innerHTML =
    '<option value="">— Chọn sản phẩm để thêm —</option>' +
    hpProducts
      .filter((p) => !homeFeaturedIds.includes(p.id))
      .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
      .join("");
}

/** Danh mục cho khối combo. Danh mục đã xoá vẫn hiện, kèm ghi chú, để lưu lại
    không âm thầm đổi sang danh mục khác. */
function fillComboCatSelect(current) {
  const sel = document.getElementById("hp-combo-cat");
  const opts = hpCats.map((c) => `<option value="${esc(c.id)}">${esc(c.icon)} ${esc(c.label)}</option>`);
  if (current && !hpCats.some((c) => c.id === current)) {
    opts.unshift(`<option value="${esc(current)}">${esc(current)} — danh mục đã xoá</option>`);
  }
  sel.innerHTML = opts.join("");
}

function renderHome(cfg) {
  // Nạp lựa chọn cho các ô select trước, rồi mới gán giá trị, kẻo bị rơi
  fillComboCatSelect(cfg.combo?.cat);

  homeForm.querySelectorAll("[data-on]").forEach((cb) => {
    cb.checked = cfg[cb.dataset.on]?.on !== false;
  });
  homeFields().forEach((el) => {
    const [sec, key] = el.dataset.f.split(".");
    const v = cfg[sec]?.[key];
    el.value = Array.isArray(v) ? v.join("\n") : v ?? "";
  });

  renderUspRows(cfg.usp?.items);
  homeFeaturedIds = [...(cfg.featured?.ids || [])];
  fillFeaturedSelect();
  renderFeaturedPicker();
}

document.getElementById("hp-add-product").addEventListener("change", (e) => {
  if (!e.target.value) return;
  homeFeaturedIds.push(e.target.value);
  fillFeaturedSelect();
  renderFeaturedPicker();
});

document.getElementById("hp-featured-list").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-act]");
  if (!btn) return;
  const i = Number(btn.closest(".hp-item").dataset.i);
  const act = btn.dataset.act;
  if (act === "del") homeFeaturedIds.splice(i, 1);
  else if (act === "up" && i > 0)
    [homeFeaturedIds[i - 1], homeFeaturedIds[i]] = [homeFeaturedIds[i], homeFeaturedIds[i - 1]];
  else if (act === "down" && i < homeFeaturedIds.length - 1)
    [homeFeaturedIds[i], homeFeaturedIds[i + 1]] = [homeFeaturedIds[i + 1], homeFeaturedIds[i]];
  fillFeaturedSelect();
  renderFeaturedPicker();
});

homeForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = {};
  const put = (sec, key, val) => {
    (body[sec] ||= {})[key] = val;
  };

  homeForm.querySelectorAll("[data-on]").forEach((cb) => put(cb.dataset.on, "on", cb.checked));
  homeFields().forEach((el) => {
    const [sec, key] = el.dataset.f.split(".");
    put(sec, key, el.value);
  });

  // Mấy ô nhập nhiều dòng / nhiều hàng thì gom lại thành danh sách
  body.guide.items = (body.guide.items || "").split("\n").map((s) => s.trim()).filter(Boolean);
  body.usp.items = [...document.querySelectorAll("#usp-rows .usp-row")].map((r) => ({
    icon: r.querySelector('[data-usp="icon"]').value,
    title: r.querySelector('[data-usp="title"]').value,
    sub: r.querySelector('[data-usp="sub"]').value,
  }));
  body.featured.ids = homeFeaturedIds;

  const btn = homeForm.querySelector('button[type="submit"]');
  btn.disabled = true;
  btn.textContent = "Đang lưu…";
  try {
    renderHome(await api("/api/homepage", { method: "PUT", body: JSON.stringify(body) }));
    showToast("Đã lưu trang chủ ✓");
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "Lưu trang chủ";
  }
});

async function refreshHome() {
  // Cần danh sách sản phẩm + danh mục để chọn. Có quyền sản phẩm thì lấy cả
  // hàng đang ẩn, không thì bản công khai cũng đủ dùng.
  const [prods, cats, cfg] = await Promise.all([
    api(hasPerm("san-pham") ? "/api/products?all=1" : "/api/products").catch(() => []),
    api("/api/categories").catch(() => []),
    api("/api/homepage"),
  ]);
  hpProducts = prods;
  hpCats = cats;
  renderHome(cfg);
}

/* ================== LOGO THƯƠNG HIỆU ================== */
const brandingForm = document.getElementById("branding-form");

/** Hiện logo (hoặc để nguyên 🧸 mặc định) ở góc trên trang quản trị. */
function applyLogoBadge(logo) {
  document.querySelectorAll(".logo .logo-badge").forEach((el) => {
    el.innerHTML = logo ? `<img src="${esc(logo)}" alt="" />` : "🧸";
  });
}

async function loadLogoBadge() {
  try {
    const { logo } = await api("/api/branding");
    applyLogoBadge(logo);
  } catch {
    // Chưa đăng nhập hoặc lỗi mạng — giữ nguyên logo mặc định trong HTML
  }
}

async function refreshBranding() {
  const { logo } = await api("/api/branding");
  brandingLogo.set(logo ? [logo] : []);
}

brandingForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = brandingForm.querySelector('button[type="submit"]');
  btn.disabled = true;
  btn.textContent = "Đang lưu…";
  try {
    const { logo } = await api("/api/branding", {
      method: "PUT",
      body: JSON.stringify({ logo: brandingLogo.get()[0] || "" }),
    });
    applyLogoBadge(logo);
    showToast(logo ? "Đã lưu logo mới ✓" : "Đã bỏ logo — dùng lại 🧸 mặc định");
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "Lưu logo";
  }
});

/* ================== CÀI ĐẶT & PIXEL ================== */
const trackingForm = document.getElementById("tracking-form");

function renderTracking(cfg) {
  const f = trackingForm.elements;
  f.enabled.checked = cfg.enabled !== false;
  f.facebook.value = cfg.facebook || "";
  f.tiktok.value = cfg.tiktok || "";
  f.ga4.value = cfg.ga4 || "";
  f.gtm.value = cfg.gtm || "";
  f.headCode.value = cfg.headCode || "";
  f.bodyCode.value = cfg.bodyCode || "";
}

trackingForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = trackingForm.elements;
  const btn = trackingForm.querySelector('button[type="submit"]');
  btn.disabled = true;
  btn.textContent = "Đang lưu…";
  try {
    const saved = await api("/api/tracking", {
      method: "PUT",
      body: JSON.stringify({
        enabled: f.enabled.checked,
        facebook: f.facebook.value,
        tiktok: f.tiktok.value,
        ga4: f.ga4.value,
        gtm: f.gtm.value,
        headCode: f.headCode.value,
        bodyCode: f.bodyCode.value,
      }),
    });
    renderTracking(saved);
    showToast(
      saved.enabled
        ? "Đã lưu — mã theo dõi đang chạy trên web ✓"
        : "Đã lưu — theo dõi đang TẮT"
    );
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "Lưu cài đặt";
  }
});

/* ---------- Gửi email (quên mật khẩu) ---------- */
const emailForm = document.getElementById("email-form");

function renderEmail(cfg) {
  const f = emailForm.elements;
  f.gmailAddress.value = cfg.gmailAddress || "";
  f.fromName.value = cfg.fromName || "";
  f.gmailAppPassword.value = ""; // Không bao giờ điền lại mật khẩu — server không gửi về
  document.getElementById("gmail-status").innerHTML = cfg.hasAppPassword
    ? "✅ Đã có Mật khẩu ứng dụng — để trống nếu không muốn đổi"
    : "⚠️ Chưa có Mật khẩu ứng dụng — quên mật khẩu sẽ không gửi được email";
}

async function saveEmail(extra = {}) {
  const f = emailForm.elements;
  return api("/api/email/settings", {
    method: "PUT",
    body: JSON.stringify({
      gmailAddress: f.gmailAddress.value,
      gmailAppPassword: f.gmailAppPassword.value,
      fromName: f.fromName.value,
      ...extra,
    }),
  });
}

emailForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = emailForm.querySelector('button[type="submit"]');
  btn.disabled = true;
  btn.textContent = "Đang lưu…";
  try {
    renderEmail(await saveEmail());
    showToast("Đã lưu cài đặt email ✓");
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "Lưu cài đặt email";
  }
});

document.getElementById("clear-app-password").addEventListener("click", async () => {
  const ok = await askDelete({
    icon: "🔑",
    title: "Xoá Mật khẩu ứng dụng?",
    text: "Sau đó email quên mật khẩu sẽ không gửi được nữa, tới khi khai lại mật khẩu mới.",
    yes: "Xoá mật khẩu",
  });
  if (!ok) return;
  try {
    renderEmail(await saveEmail({ clearAppPassword: true }));
    showToast("Đã xoá Mật khẩu ứng dụng");
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  }
});

/* ---------- Kết nối Pancake POS ---------- */
const pancakeForm = document.getElementById("pancake-form");

function renderPancake(cfg) {
  const f = pancakeForm.elements;
  f.enabled.checked = !!cfg.enabled;
  f.shopId.value = cfg.shopId || "";
  f.apiKey.value = ""; // Không bao giờ điền lại khoá — server không gửi về
  f.pushOrders.checked = cfg.pushOrders !== false;
  document.getElementById("pancake-key-status").innerHTML = cfg.hasApiKey
    ? "✅ Đã có API Key — để trống nếu không muốn đổi"
    : "⚠️ Chưa có API Key — kết nối chưa hoạt động được";

  // Giữ lại kho đã lưu trong dropdown ngay cả khi chưa bấm "Kiểm tra kết nối"
  // lần nào (dropdown chỉ có đúng 1 lựa chọn, đủ để hiện đúng cái đang dùng)
  const sel = f.warehouseId;
  if (cfg.warehouseId && ![...sel.options].some((o) => o.value === cfg.warehouseId)) {
    sel.insertAdjacentHTML("beforeend", `<option value="${esc(cfg.warehouseId)}">${esc(cfg.warehouseId)}</option>`);
  }
  sel.value = cfg.warehouseId || "";

  const webhookInfo = document.getElementById("pancake-webhook-info");
  webhookInfo.classList.toggle("hidden", !cfg.webhookSecret);
  if (cfg.webhookSecret) {
    document.getElementById("pancake-webhook-url").textContent = `${location.origin}/api/webhooks/pancake`;
    document.getElementById("pancake-webhook-secret").textContent = cfg.webhookSecret;
  }

  const lastPushBox = document.getElementById("pancake-last-push");
  if (cfg.lastPushAt) {
    lastPushBox.classList.remove("hidden");
    lastPushBox.style.background = cfg.lastPushOk ? "var(--sage-soft)" : "#f3d3cd";
    lastPushBox.innerHTML = cfg.lastPushOk
      ? `✅ Đơn <b>${esc(cfg.lastPushOrderId)}</b> đã đẩy sang Pancake thành công lúc ${esc(cfg.lastPushAt)}`
      : `❌ Đơn <b>${esc(cfg.lastPushOrderId)}</b> đẩy sang Pancake thất bại lúc ${esc(cfg.lastPushAt)}<br>Lý do: ${esc(cfg.lastPushError || "không rõ")}`;
  } else {
    lastPushBox.classList.add("hidden");
  }
}

async function savePancake(extra = {}) {
  const f = pancakeForm.elements;
  return api("/api/pancake/settings", {
    method: "PUT",
    body: JSON.stringify({
      enabled: f.enabled.checked,
      shopId: f.shopId.value,
      apiKey: f.apiKey.value,
      warehouseId: f.warehouseId.value,
      pushOrders: f.pushOrders.checked,
      ...extra,
    }),
  });
}

async function refreshPancake() {
  renderPancake(await api("/api/pancake/settings"));
}

pancakeForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = pancakeForm.querySelector('button[type="submit"]');
  btn.disabled = true;
  btn.textContent = "Đang lưu…";
  try {
    renderPancake(await savePancake());
    showToast("Đã lưu kết nối Pancake ✓");
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "Lưu kết nối Pancake";
  }
});

document.getElementById("pancake-clear-key").addEventListener("click", async () => {
  const ok = await askDelete({
    icon: "🔑",
    title: "Xoá API Key Pancake?",
    text: "Sau đó web sẽ không đẩy đơn hay nhận cập nhật trạng thái từ Pancake được nữa.",
    yes: "Xoá API Key",
  });
  if (!ok) return;
  try {
    renderPancake(await savePancake({ clearApiKey: true }));
    showToast("Đã xoá API Key");
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  }
});

document.getElementById("pancake-test-btn").addEventListener("click", async () => {
  const btn = document.getElementById("pancake-test-btn");
  btn.disabled = true;
  btn.textContent = "Đang kiểm tra…";
  try {
    // Lưu trước để server kiểm tra đúng khoá/Shop ID vừa gõ, kể cả chưa bấm "Lưu"
    await savePancake();
    const result = await api("/api/pancake/test");
    const sel = pancakeForm.elements.warehouseId;
    const current = sel.value;
    sel.innerHTML = result.warehouses.map((w) => `<option value="${esc(w.id)}">${esc(w.name)}</option>`).join("");
    sel.value = current && result.warehouses.some((w) => w.id === current) ? current : result.warehouses[0]?.id || "";
    showToast(`Kết nối OK — tìm thấy ${result.warehouses.length} kho hàng ✓`);
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "Kiểm tra kết nối";
  }
});

/* ---------- Đổi mật khẩu ---------- */
const passModal = document.getElementById("pass-modal");

document.getElementById("change-pass-btn").addEventListener("click", () => {
  document.getElementById("pass-form").reset();
  passModal.classList.add("open");
});

document.getElementById("doi-mat-khau-ngay").addEventListener("click", () => {
  document.getElementById("change-pass-btn").click();
});

document.getElementById("pass-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  try {
    await api("/api/auth/change-password", {
      method: "POST",
      body: JSON.stringify({ current: f.current.value, new: f.new.value }),
    });
    passModal.classList.remove("open");
    // Đổi xong thì cảnh báo mật khẩu mặc định biến mất
    document.getElementById("canh-bao-mat-khau").classList.add("hidden");
    showToast("Đã đổi mật khẩu ✓ — các máy khác đang đăng nhập đã bị đăng xuất");
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  }
});

/* ---------- Nạp dữ liệu ---------- */
async function refreshProducts() {
  // Cần thấy cả sản phẩm đang ẩn để quản lý — trang bán hàng dùng /api/products
  // (không có ?all=1) nên tự động chỉ thấy sản phẩm đang bật.
  products = await api("/api/products?all=1");
  renderProducts();
  renderStats();
  fillCouponProductSelect();
}

async function refreshOrders() {
  orders = await api("/api/orders");
  renderOrders();
  renderStats();
}

async function refreshUtmClicks() {
  utmClicks = await api("/api/track/utm-click");
  renderStats();
}

async function refreshPosts() {
  posts = await api("/api/posts?all=1");
  renderPosts();
  renderStats();
}

/* ================== BÌNH LUẬN BÀI VIẾT ================== */
let adminComments = [];

function commentAdminRowHtml(c, stt) {
  const preview = c.text.length > 140 ? `${c.text.slice(0, 140)}…` : c.text;
  return `
    <tr data-id="${esc(c.id)}">
      <td>${stt}</td>
      <td>${esc(c.postTitle)}</td>
      <td>${esc(c.name)}</td>
      <td style="white-space:pre-wrap">${esc(preview)}</td>
      <td>${esc(c.ts)}</td>
      <td><button type="button" class="btn-sm btn-del" data-del-comment>Xoá</button></td>
    </tr>`;
}

function renderCommentAdmin() {
  const st = pageState("comments");
  const pag = paginate(adminComments, st.page, st.pageSize);
  st.page = pag.page;
  document.getElementById("comment-admin-rows").innerHTML = pag.pageItems
    .map((c, i) => commentAdminRowHtml(c, pag.start + i + 1))
    .join("");
  document.getElementById("comment-admin-pagination").innerHTML =
    paginationControlsHtml("comments", pag.page, pag.totalPages, st.pageSize);
  document.getElementById("comment-admin-summary").textContent = adminComments.length
    ? `${adminComments.length} bình luận`
    : "Chưa có bình luận nào";
}
onPaginationChange("comments", renderCommentAdmin);

async function refreshCommentAdmin() {
  adminComments = await api("/api/comments");
  renderCommentAdmin();
}

document.getElementById("comment-admin-rows").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-del-comment]");
  if (!btn) return;
  const id = btn.closest("tr").dataset.id;
  const c = adminComments.find((x) => x.id === id);
  if (!c) return;
  const ok = await askDelete({
    icon: "💬",
    title: "Xoá bình luận này?",
    text: c.text.length > 100 ? `${c.text.slice(0, 100)}…` : c.text,
    warn: "Xoá rồi không lấy lại được.",
    yes: "Xoá bình luận",
  });
  if (!ok) return;
  try {
    await api(`/api/comments/${encodeURIComponent(id)}`, { method: "DELETE" });
    showToast("Đã xoá bình luận");
    await refreshCommentAdmin();
  } catch (err) {
    if (err.message !== "unauthorized") showToast(`Lỗi: ${err.message}`);
  }
});

async function refreshCustomers() {
  customers = await api("/api/customers");
  renderCustomers();
  renderStats();
}

async function refreshUsers() {
  users = await api("/api/users");
  renderUsers();
}

async function refreshReviews() {
  // Cần danh sách sản phẩm để hiện tên sản phẩm trong từng đánh giá
  if (!products.length) {
    try {
      products = await api("/api/products");
    } catch {}
  }
  reviews = await api("/api/reviews?all=1");
  renderReviews();
  renderStats();
}

async function refreshSlides() {
  slides = await api("/api/slides?all=1");
  renderSlides();
}

async function refreshShipping() {
  renderShipping(await api("/api/shipping"));
}

async function refreshAi() {
  renderAi(await api("/api/ai/settings"));
}

async function refreshSocial() {
  renderSocial(await api("/api/social/settings"));
}

async function refreshTracking() {
  renderTracking(await api("/api/tracking"));
}

async function refreshEmail() {
  renderEmail(await api("/api/email/settings"));
}

/* ---------- Tạo link theo dõi nguồn (UTM) ---------- */
// Thuần JS phía trình duyệt, không cần lưu gì lên server — chỉ ghép chuỗi
// link để mẹ copy dán vào quảng cáo/bài đăng
function buildUtmLink() {
  const page = document.getElementById("utm-page").value;
  const sourceSel = document.getElementById("utm-source").value;
  const source = sourceSel === "khac" ? document.getElementById("utm-source-custom").value.trim() : sourceSel;
  const medium = document.getElementById("utm-medium").value;
  const campaign = document.getElementById("utm-campaign").value.trim();

  const base = `${location.origin}/${page}`;
  const params = new URLSearchParams();
  if (source) params.set("utm_source", source);
  if (medium) params.set("utm_medium", medium);
  if (campaign) params.set("utm_campaign", campaign);

  document.getElementById("utm-output").value = params.toString() ? `${base}?${params.toString()}` : base;
}

document.getElementById("utm-source").addEventListener("change", (e) => {
  document.getElementById("utm-source-custom-wrap").classList.toggle("hidden", e.target.value !== "khac");
  buildUtmLink();
});
["utm-page", "utm-medium"].forEach((id) => document.getElementById(id).addEventListener("change", buildUtmLink));
["utm-source-custom", "utm-campaign"].forEach((id) => document.getElementById(id).addEventListener("input", buildUtmLink));

document.getElementById("utm-copy-btn").addEventListener("click", async () => {
  const output = document.getElementById("utm-output");
  try {
    await navigator.clipboard.writeText(output.value);
    showToast("Đã sao chép link ✓");
  } catch {
    output.removeAttribute("readonly");
    output.select();
    showToast("Bấm Ctrl+C để sao chép nhé");
  }
});

// Vẽ sẵn 1 link mẫu ngay khi mở tab, khỏi hiện ô trống
document.getElementById("utm-campaign").value = "sale_thang8";
buildUtmLink();

/* ---------- Khởi tạo: còn phiên thì vào thẳng ---------- */
addAllPasswordToggles();
if (token()) {
  boot().catch(() => showLogin());
} else {
  showLogin();
}
