import { describe, it, expect } from "vitest";
import { mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { kuaishouLists, kuaishouSources, kuaishouMedia } from "./kuaishouLibrary.mjs";
import { ContentLibraryStore } from "./contentLibrary.mjs";

describe("Kuaishou library snapshot", () => {
  it("keeps genuine watch, like and favorite signals separate and scopes media to its source account", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "kuaishou-library-"));
    try {
      const id = "aaaaaaaaaaaa", dir = path.join(root, "accounts", id);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(root, "accounts.json"), JSON.stringify({accounts: [{id}, {id:"../wrong"}]}));
      await writeFile(path.join(dir, "snapshot.json"), JSON.stringify({platform:"kuaishou", account:{accountId:id}, items:[
        {photo_id:"a", title:"liked video", duration_ms:2500, sources:["likes","favorites"], play_url:"https://v1.kwaicdn.com/test.mp4", images:["https://unrelated.invalid/img"]},
        {photo_id:"b", title:"watched atlas", is_atlas:true, watchedAt:"2026-09-02", sources:["history"]},
        {photo_id:"c", sources:["likes","favorites"], published_at:"2026-08-01", likedAt:"2026-09-08T06:00:00Z", favoritedAt:"2026-11-02"},
      ]}));
      const [source] = await kuaishouSources(root);
      const store = new ContentLibraryStore(root);
      await store.rebuildFromSnapshots([{ ...source, records: { lists: kuaishouLists(JSON.parse(await readFile(source.file, "utf8")).items) } }]);
      const read = signal => store.read({platform:"kuaishou",signal});
      const rows = (await read("liked")).items;
      const liked = rows.find(row => row.contentId === "a");
      expect(liked.sourceAccounts[0].likedAt).toBeNull();
      expect(rows.find(row => row.contentId === "c").sourceAccounts[0].likedAt).toBe("2026-09-08T06:00:00.000Z");
      expect(liked).toMatchObject({key:"kuaishou:a",mediaType:"video",durationSeconds:2.5});
      expect((await read("favorited")).total).toBe(2);
      expect((await read("watched")).items.map(row=>row.key)).toEqual(["kuaishou:b"]);
      expect(await kuaishouMedia(root, liked)).toEqual({videoUrls:["https://v1.kwaicdn.com/test.mp4"],images:[]});
      expect(await kuaishouMedia(root, {...liked,sourceAccounts:[{accountId:"default"}]})).toBeNull();
    } finally { await rm(root,{recursive:true,force:true}); }
  });
});
