const byId = id => document.getElementById(id);
const login = byId("login"), search = byId("search"), results = byId("results"), statusLine = byId("status");
let token = "", query = "", generation = 0;
const ticketPattern = /^DY-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/;
function readLink() {
  const target = location.hash.startsWith("#report=") ? location.hash.slice(8).toUpperCase() : "";
  query = ticketPattern.test(target) ? target : "";
  search.elements[0].value = query;
  results.replaceChildren();
  if (token) void refresh();
  else if (query) statusLine.textContent = "登录后查看反馈 " + query;
}
window.addEventListener("hashchange", readLink);
readLink();
function el(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}
function logout(keepLink = false) {
  generation++;
  token = query = "";
  results.replaceChildren();
  login.reset(); search.reset();
  if (keepLink) readLink();
  else history.replaceState(null, "", location.pathname);
  login.hidden = false;
  search.hidden = byId("logout").hidden = true;
  statusLine.textContent = "已退出";
}
async function refresh() {
  const current = ++generation;
  if (query && !ticketPattern.test(query)) {
    results.replaceChildren();
    statusLine.textContent = "请检查反馈编号是否完整";
    return;
  }
  try {
    const res = await fetch("/admin/reports" + (query ? "/" + query : ""), {
      headers: { Authorization: "Bearer " + token }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000),
    });
    if (current !== generation) return;
    if (res.status === 401) { logout(true); statusLine.textContent = "管理密钥不正确，请重新输入"; return; }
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
      title.append(el("b", item.reason));
      const list = document.createElement("dl");
      for (const [key, value] of item.rows) {
        const display = key === "发生时间" ? new Date(item.occurred).toLocaleString("zh-CN") : value;
        list.append(el("dt", key), el("dd", display));
      }

      card.append(title);
      const advice = document.createElement("article");
      advice.append(el("h2", "排查建议"), el("p", item.suggestion));
      card.append(advice);
      if (item.note || item.frequency || item.impact) {
        const user = document.createElement("article");
        user.className = "user";
        user.append(el("h2", "用户补充"));
        if (item.frequency || item.impact) user.append(el("small", [item.frequency, item.impact].filter(Boolean).join(" · ")));
        if (item.note) user.append(el("p", item.note));
        card.append(user);
      }
      card.append(list);
      if (item.timeline?.length) {
        const trail = document.createElement("ol");
        for (const [offset, step] of item.timeline) {
          const row = document.createElement("li");
          row.append(el("time", offset), el("span", step));
          trail.append(row);
        }
        card.append(el("h3", "本次操作时间线"), trail);
      }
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
search.onsubmit = event => {
  event.preventDefault();
  query = search.elements[0].value.trim().toUpperCase();
  history.replaceState(null, "", ticketPattern.test(query) ? "#report=" + query : location.pathname);
  void refresh();
};
byId("recent").onclick = () => { history.replaceState(null, "", location.pathname); readLink(); };
byId("logout").onclick = () => logout();
setInterval(() => { if (token && !query && !document.hidden && login.hidden) void refresh(); }, 5000);
