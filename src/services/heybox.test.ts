import { describe, expect, it } from "vitest";
import { qrDataUrl, searchHeybox, type HeyboxItem } from "./heybox";

const item = (title: string, author: string | null, topics: string[] = []) => ({ contentId: "1", title, body: null, author, topics }) as unknown as HeyboxItem;

describe("heybox", () => {
  it("二维码是带白边的 SVG", () => {
    const svg = decodeURIComponent(qrDataUrl("https://api.xiaoheihe.cn/account/qr_login/?qr=abc&app=web").split(",")[1]!);
    const side = Number(/viewBox="0 0 (\d+)/u.exec(svg)![1]);
    expect((side - 8 - 17) % 4).toBe(0);
    expect(svg).toContain('d="M4 4h1v1h-1z');
  });
  it("按标题、作者、话题搜，多个词都要命中", () => {
    const items = [item("新品节攻略", "甲", ["独立游戏"]), item("新品节", null)];
    expect(searchHeybox(items, " 新品节 独立 ")).toEqual([items[0]]);
    expect(searchHeybox(items, "")).toBe(items);
  });
});
