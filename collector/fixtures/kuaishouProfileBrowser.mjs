/** 假快手个人主页：点页签、滚动时按顺序吐出准备好的接口回复；replies 里没有的那类没有页签 */
export function fakeProfileBrowser(replies, { profile = { result: 1, eid: "3xme", userName: "小明" }, onPage = () => {} } = {}) {
  const queues = Object.fromEntries(Object.entries(replies).map(([key, pages]) => [key, [...pages]]));
  const paths = { likes: "/rest/v/feed/liked", favorites: "/rest/v/collect/list" };
  let listener = () => {};
  let current = null;
  const emit = async (pathname, body) => { await listener({ url: () => `https://www.kuaishou.com${pathname}`, status: () => 200, json: async () => body }); };
  const next = async () => {
    const page = queues[current]?.shift();
    if (!page) return;
    await emit(paths[current], page);
    await onPage(current);
  };
  const tabOf = (pattern) => Object.keys(queues).find((key) => pattern.test(key === "likes" ? "点赞" : "收藏"));
  const page = {
    on: (_event, handler) => { listener = handler; },
    goto: async () => { await emit("/rest/v/profile/get", profile); },
    evaluate: async () => { await next(); },
    locator: () => ({ filter: ({ hasText }) => ({ first: () => ({
      isVisible: async () => Boolean(tabOf(hasText)),
      click: async () => { current = tabOf(hasText); await next(); },
    }) }) }),
  };
  const state = { closed: 0 };
  return { state, launchBrowser: async () => ({ newContext: async () => ({ addCookies: async () => {}, newPage: async () => page }), close: async () => { state.closed += 1; } }) };
}
