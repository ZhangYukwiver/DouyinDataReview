const byId = id => document.getElementById(id);
const login = byId("login"), search = byId("search"), results = byId("results"), statusLine = byId("status");
let token = "", query = "", generation = 0;
function el(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}
function logout() {
  generation++;
  token = query = "";
  results.replaceChildren();
  login.reset(); search.reset();
  login.hidden = false;
  search.hidden = byId("logout").hidden = true;
  statusLine.textContent = "已退出";
}
async function refresh() {
  const current = ++generation;
  if (query && !/^DY-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/.test(query)) {
    results.replaceChildren();
    statusLine.textContent = "请检查反馈编号是否完整";
    return;
  }
  try {
    const res = await fetch("/admin/reports" + (query ? "/" + query : ""), {
      headers: { Authorization: "Bearer " + token }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000),
    });
    if (current !== generation) return;
    if (res.status === 401) { logout(); statusLine.textContent = "管理密钥不正确"; return; }
    if (res.status === 404) { results.replaceChildren(); statusLine.textContent = "没有找到这份反馈"; return; }
    if (!res.ok) throw new Error();
    const reports = await res.json();
    if (current !== generation) return;
    login.hidden = true; search.hidden = byId("logout").hidden = false;
    const opened = new Set(Array.from(results.querySelectorAll("details[open]"), item => item.id));
    const cards = reports.map(item => {
      const card = document.createElement("details");
      card.id = item.ticket;
      card.open = Boolean(query) || opened.has(item.ticket);
      const title = document.createElement("summary");
      const badge = el("span", item.delivered ? "已通知" : item.attempts ? "通知待重试" : "正在通知");
      if (!item.delivered) badge.className = "pending";
      title.append(el("strong", item.ticket), el("strong", item.rows[2][1]), el("small", new Date(item.created).toLocaleString()), badge);
      const list = document.createElement("dl");
      for (const [key, value] of item.rows) {
        const display = key === "发生时间" ? new Date(item.occurred).toLocaleString("zh-CN") : value;
        list.append(el("dt", key), el("dd", display));
      }

      card.append(title, list);
      return card;
    });
    results.replaceChildren(...cards);
    statusLine.textContent = query ? "查询结果" : "最近收到 " + cards.length + " 份 · 每 5 秒刷新";
  } catch {
    if (current === generation) {
      results.replaceChildren();
      statusLine.textContent = "查询失败，请检查服务连接";
    }
  }
}
login.onsubmit = event => { event.preventDefault(); token = login.elements[0].value.trim(); login.reset(); void refresh(); };
search.onsubmit = event => { event.preventDefault(); query = search.elements[0].value.trim().toUpperCase(); void refresh(); };
byId("recent").onclick = () => { query = ""; search.reset(); void refresh(); };
byId("logout").onclick = logout;
setInterval(() => { if (token && !query && !document.hidden && login.hidden) void refresh(); }, 5000);
