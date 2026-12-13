import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DirectChatClient, buildDirectImRequest, parseDirectConversation } from "./directChat.mjs";
import { directSessionFixture, directApiFixture, imResponse, imConversation, imMessage } from "./fixtures/directClient.mjs";
import { decodeProto, encodeProto, protoNumber as n, protoMessage as m, protoString as s, protoMapEntry as kv, protoInteger, protoChild, protoChildren, protoText } from "./directProto.mjs";
import { normalizeChatPayload } from "./chatNormalizer.mjs";
import { DouyinCollector } from "./douyinCollector.mjs";
import { createEmptyRecords } from "./normalizer.mjs";

const cid="0:1:123:456", gid="0:2:group", serverId="7654321098765432199";
const conversation=()=>({id:cid,shortId:"7654321098765432100",type:1,ticket:"fake-conversation-ticket",kind:"friend",name:"好友"});
afterEach(()=>vi.useRealTimers());
function handler(url,options) {
  if(url.pathname.includes("/query/user/")) return {payload:{status_code:0,user_uid:"123",id:"9876543210123456789"}};
  if(url.pathname.includes("/user/profile/other/")) return {payload:{status_code:0,user:{uid:url.searchParams.get("user_id"),nickname:"联系人资料",
    sec_uid:`MS4w${"x".repeat(24)}`,avatar_thumb:{url_list:["https://p3.douyinpic.com/contact.jpg"]}}}};
  if(url.pathname.includes("get_identity_security_token")) return {payload:{message:"success",data:{identity_security_token:"fake-identity",device_id:"9876543210123456789"}}};
  if(url.pathname.includes("get_info_list")) return {buffer:imResponse(610,[m(1,imConversation())])};
  if(url.pathname.endsWith("/send")) return {buffer:imResponse(100,[n(1,serverId),n(3,0),s(4,protoText(protoChild(protoChild(decodeProto(options.data),8),100),8)),n(5,0)])};
  if(url.pathname.includes("get_message_by_init")) return {buffer:imResponse(2043,[m(1,[m(1,imConversation())]),n(2,0)])};
  if(url.pathname.includes("get_by_conversation")) return {buffer:imResponse(301,[m(1,imMessage("11111")),n(2,0),n(3,0)])};
  throw new Error(`unexpected test endpoint ${url.pathname}`);
}
const frame=(id,{group=false,text="实时消息",time=1_791_700_000_000_000n}={})=>encodeProto([s(6,""),s(7,"pb"),m(8,[n(1,500),n(3,0),m(6,[m(500,[s(2,group?gid:cid),n(3,group?2:1),m(5,imMessage(id,{conversationId:group?gid:cid,type:group?2:1,text,time}))])])])]);

describe("native chat protocol",()=>{
  it("uses the captured PC IM authentication envelope for reads and sends",()=>{
    for(const command of [2043,301,100]) {
      const fields=decodeProto(buildDirectImRequest(directSessionFixture(),command,[],{sequence:10001}));
      expect(protoInteger(fields,18)).toBe("1"); expect(protoInteger(fields,6)).toBe(command===100?"0":"1");
      expect(protoText(fields,4)).toBe(""); expect(protoText(fields,7)).toBe("0d50935:feat/pc-im-group");
    }
  });
  it("pages init with the next cursor and retains 64-bit conversation identifiers",async()=>{
    const fixture=directApiFixture((url,options)=>{
      if(!url.pathname.includes("get_message_by_init")) return handler(url,options);
      const body=protoChild(protoChild(decodeProto(options.data),8),2043), page=protoInteger(body,2);
      if(page==="0") expect(protoInteger(body,1)).toBeNull(); else expect(protoInteger(body,1)).toBe("1791700000000000");
      return {buffer:imResponse(2043,[m(1,[m(1,imConversation(page==="0"?cid:gid,page==="0"?1:2))]),n(2,page==="0"?1:0),n(3,"1791700000000000")])};
    });
    const chat=new DirectChatClient(fixture.api), payloads=[];
    await chat.initialize({onPayload:payload=>payloads.push(payload)});
    expect(chat.conversations.size).toBe(2); expect(chat.conversations.get(cid).shortId).toBe("7654321098765432100");
    expect(payloads).toHaveLength(2); await fixture.api.close();
  });
  it("rejects missing pagination rather than claiming history is complete",async()=>{
    const {api}=directApiFixture((url,options)=>url.pathname.includes("get_message_by_init") ? {buffer:imResponse(2043,[])} : handler(url,options));
    await expect(new DirectChatClient(api).initialize()).rejects.toMatchObject({code:"pagination_missing"}); await api.close();
  });
  it("fills unnamed IM conversations and senders from the matching contact profile and reuses the cache",async()=>{
    const peer="9876543210123456789", id=`0:1:${peer}:123`, avatar="https://p3.douyinpic.com/friend.jpg";
    const {api,fetch}=directApiFixture((url,options)=>{
      if(url.pathname.includes("/user/profile/other/")) {
        expect(url.searchParams.get("user_id")).toBe(peer);
        return {payload:{status_code:0,user:{uid:peer,nickname:"好友昵称",remark_name:"好友备注",sec_uid:`MS4w${"a".repeat(24)}`,avatar_larger:{url_list:[avatar]}}}};
      }
      if(url.pathname.includes("get_message_by_init")) return {buffer:imResponse(2043,[m(1,[m(1,[s(1,id),n(2,"7654321098765432100"),n(3,1),m(50,[])]),
        m(2,imMessage("98765",{conversationId:id,sender:peer}))]),n(2,0)])};
      return handler(url,options);
    });
    const chat=new DirectChatClient(api),payloads=[];
    try {
      await chat.initialize({onPayload:payload=>payloads.push(payload)});
      await chat.initialize();
      expect(chat.conversations.get(id)).toMatchObject({name:"好友备注",avatarUrl:avatar,secUid:`MS4w${"a".repeat(24)}`});
      expect(payloads[0].conversations[0]).toMatchObject({id,name:"好友备注",avatarUrl:avatar});
      expect(payloads[0].messages[0]).toMatchObject({conversationName:"好友备注",senderName:"好友备注",senderAvatarUrl:avatar});
      expect(fetch.mock.calls.filter(([url])=>url.includes("/user/profile/other/"))).toHaveLength(1);
    } finally {await api.close();}
  });
  it("keeps the self chat label and attaches its profile avatar",async()=>{
    const {api}=directApiFixture(handler), chat=new DirectChatClient(api);
    try {
      const payload=await chat.enrichPayload({conversations:[{id:"0:1:123:123",kind:"friend",name:null}],messages:[]});
      expect(payload.conversations[0]).toMatchObject({name:"我自己",avatarUrl:"https://p3.douyinpic.com/contact.jpg"});
    } finally {await api.close();}
  });
  it("ignores profiles belonging to a different uid and ids outside the current account",async()=>{
    const {api,fetch}=directApiFixture((url,options)=>url.pathname.includes("/user/profile/other/")
      ? {payload:{status_code:0,user:{uid:"999",nickname:"别人的资料",avatar_thumb:{url_list:["https://p3.douyinpic.com/wrong.jpg"]}}}} : handler(url,options));
    const chat=new DirectChatClient(api);
    try {
      const payload=await chat.enrichPayload({conversations:[{id:cid,kind:"friend",name:null},{id:"0:1:777:888",kind:"friend",name:null}],messages:[]});
      expect(payload.conversations.every(row=>row.name===null&&!row.avatarUrl)).toBe(true);
      expect(fetch.mock.calls.filter(([url])=>url.includes("/user/profile/other/"))).toHaveLength(1);
    } finally {await api.close();}
  });
  it("retains history when a contact profile is unavailable, but surfaces login failures",async()=>{
    let failure=500;
    const {api}=directApiFixture((url,options)=>url.pathname.includes("/user/profile/other/")
      ? {payload:{status_code:failure}} : handler(url,options));
    const chat=new DirectChatClient(api);
    try {
      await expect(chat.initialize()).resolves.toHaveLength(1);
      expect((await chat.messages({conversationId:cid})).messages[0].text).toBe("测试消息");
      failure=8;
      chat.profileCheckedAt.clear();
      await expect(chat.initialize()).rejects.toMatchObject({code:"login_required"});
    } finally {await api.close();}
  });
  it("reads the group icon without requesting a one-to-one user profile",async()=>{
    const avatar="https://p3.douyinpic.com/group.jpg", {api,fetch}=directApiFixture(handler), chat=new DirectChatClient(api);
    try {
      const group=parseDirectConversation(imConversation(gid,2,[s(7,avatar)]));
      const payload=await chat.enrichPayload({conversations:[group],messages:[]});
      expect(payload.conversations[0]).toMatchObject({name:"群聊",avatarUrl:avatar});
      expect(fetch).not.toHaveBeenCalled();
    } finally {await api.close();}
  });
  it("keeps group speakers separate while profiles load and scopes aliases to the current group", async () => {
    const other = "0:2:other", avatar = "https://p3.douyinpic.com/speaker.jpg";
    const profiles = Promise.withResolvers(), aliases = Promise.withResolvers();
    const queried = [], batches = [];
    const { api, fetch } = directApiFixture(async (url, options) => {
      if (url.pathname.includes("get_message_by_init")) {
        const groups = [gid, other].map((id, i) => m(1, [m(1, [...imConversation(id, 2),
          m(6, [m(1, [n(1, "456"), s(4, i ? "乙群名片" : "甲群名片")])])])]));
        return { buffer: imResponse(2043, [...groups, n(2, 0)]) };
      }
      if (url.pathname.includes("/user/profile/other/")) {
        const uid = url.searchParams.get("user_id");
        queried.push(uid);
        await profiles.promise;
        return { payload: { status_code: 0, user: { uid, nickname: "个人昵称", avatar_thumb: { url_list: [avatar] } } } };
      }
      if (url.pathname.endsWith("/mget_participants")) {
        const body = protoChild(protoChild(decodeProto(options.data), 8), 654);
        const id = protoText(body, 1);
        batches.push([id, body.filter(([field]) => field === 4).map(([, item]) => String(item.value))]);
        await aliases.promise;
        return { buffer: imResponse(654, [m(1, [n(1, "789"), s(4, id === gid ? "甲群后页" : "乙群后页")]),
          m(1, [n(1, "456"), s(4, "未请求的群名片")])]) };
      }
      if (url.pathname.includes("get_by_conversation")) {
        const id = protoText(protoChild(protoChild(decodeProto(options.data), 8), 301), 1);
        const rows = ["456", "789", "456"].map((sender, i) => m(1, imMessage(String(101 + i),
          { conversationId: id, type: 2, sender, time: 1_791_700_000_000_000n + BigInt(i) * 1_000_000n })));
        return { buffer: imResponse(301, [...rows, n(2, 12345), n(3, 1)]) };
      }
      return handler(url, options);
    });
    const chat = new DirectChatClient(api);
    const read = conversationId => chat.messages({ conversationId, profilesOnly: true });
    try {
      await chat.initialize();
      expect(queried).toEqual([]);
      const first = await chat.messages({ conversationId: gid });
      expect(first.messages.map(row => [row.senderId, row.senderName])).toEqual([
        ["456", "甲群名片"], ["789", null], ["456", "甲群名片"],
      ]);
      expect(first.messages[0].senderNumber).toBe(first.messages[2].senderNumber);
      expect(first.messages[0].senderNumber).not.toBe(first.messages[1].senderNumber);
      expect((await chat.messages({ conversationId: other })).messages[0].senderName).toBe("乙群名片");
      expect((await read(gid)).profilesPending).toBe(true);
      profiles.resolve();
      await vi.waitFor(async () => expect((await read(gid)).senderProfiles).toContainEqual(expect.objectContaining({
        senderId: "789", senderName: "个人昵称", senderAvatarUrl: avatar,
      })));
      aliases.resolve();
      await vi.waitFor(async () => expect((await read(other)).profilesPending).toBe(false));
      const count = fetch.mock.calls.length;
      expect((await read(gid)).senderProfiles.map(p => p.senderName).sort()).toEqual(["甲群名片", "甲群后页"].sort());
      expect((await read(other)).senderProfiles.map(p => p.senderName).sort()).toEqual(["乙群名片", "乙群后页"].sort());
      expect(fetch.mock.calls).toHaveLength(count);
      expect(chat.messagePages.get(gid).cursor).toBe("12345");
      expect(queried.sort()).toEqual(["456", "789"]);
      expect(batches).toEqual([[gid, ["789"]], [other, ["789"]]]);
    } finally { profiles.resolve(); aliases.resolve(); await api.close(); }
  });
  it("retains distinct speakers when neither profiles nor group cards are available", async () => {
    const { api } = directApiFixture(url => {
      if (url.pathname.includes("get_by_conversation")) return { buffer: imResponse(301, [
        ...["456", "789"].map(sender => m(1, imMessage(sender, { conversationId: gid, type: 2, sender }))), n(3, 0)]) };
      if (url.pathname.includes("mget_participants")) return { buffer: imResponse(654, [], 500) };
      return { payload: { status_code: 500 } };
    });
    const chat = new DirectChatClient(api);
    chat.conversations.set(gid, parseDirectConversation(imConversation(gid, 2, [s(7, "https://p3.douyinpic.com/group.jpg")])));
    try {
      const first = await chat.messages({ conversationId: gid });
      await vi.waitFor(async () => expect((await chat.messages({ conversationId: gid, profilesOnly: true })).profilesPending).toBe(false));
      const older = await chat.messages({ conversationId: gid, before: "100" });
      expect(older.messages.map(row => row.senderNumber)).toEqual(first.messages.map(row => row.senderNumber));
      expect(new Set(first.messages.map(row => row.senderNumber)).size).toBe(2);
      expect(older.messages.every(row => !row.senderName && !row.senderAvatarUrl)).toBe(true);
    } finally { await api.close(); }
  });
  it("uses independent 200-message pages only for group exports and keeps the reader cursor", async () => {
    const requests = [];
    const { api } = directApiFixture((url, options) => {
      if (!url.pathname.includes("get_by_conversation")) return handler(url, options);
      const body = protoChild(protoChild(decodeProto(options.data), 8), 301);
      const id = protoText(body, 1), limit = Number(protoInteger(body, 6));
      requests.push({ limit, cursor: protoInteger(body, 5) });
      const rows = Array.from({ length: limit }, (_, index) => m(1, imMessage(String(10000 * requests.length + index),
        { conversationId: id, type: id === gid ? 2 : 1, sender: "123" })));
      return { buffer: imResponse(301, [...rows, n(2, 1000 - requests.length), n(3, 1)]) };
    });
    const chat = new DirectChatClient(api);
    chat.conversations.set(gid, { id: gid, type: 2, shortId: "12345", aliases: new Map([["123", "我"]]) });
    chat.conversations.set(cid, conversation());
    try {
      const reader = await chat.messages({ conversationId: gid });
      const first = await chat.messages({ conversationId: gid, forExport: true });
      const next = await chat.messages({ conversationId: gid, forExport: true, before: first.cursor });
      expect(first.messages).toHaveLength(200);
      expect(next.messages).toHaveLength(200);
      expect(chat.messagePages.get(gid).cursor).toBe(reader.cursor);
      await chat.messages({ conversationId: gid, older: true });
      await chat.messages({ conversationId: cid, forExport: true });
      expect(requests.map(row => row.limit)).toEqual([50, 200, 200, 50, 50]);
      expect(requests[2].cursor).toBe(first.cursor);
      expect(requests[3].cursor).toBe(reader.cursor);
    } finally { await api.close(); }
  });
  it("exposes every older batch even after the display cache reaches 1000 messages",async()=>{
    let page=0;
    const {api}=directApiFixture((url,options)=>{
      if(!url.pathname.includes("get_by_conversation")) return handler(url,options);
      page++; const rows=Array.from({length:50},(_,index)=>m(1,imMessage(String(100000-page*50-index),{time:1_791_700_000_000_000n-BigInt(page*50+index)*1_000_000n})));
      return {buffer:imResponse(301,[...rows,n(2,1_791_700_000_000_000n-BigInt(page)*50_000_000n),n(3,page<21?1:0)])};
    });
    const chat=new DirectChatClient(api); chat.conversations.set(cid,conversation());const collected=new Set();let result;
    for(let index=0;index<21;index++) { result=await chat.messages({conversationId:cid,older:index>0}); result.pageMessages.forEach(msg=>collected.add(msg.id)); }
    expect(collected.size).toBe(1050); expect(result.messages).toHaveLength(1000); expect(result.hasMore).toBe(false); await api.close();
  });
  it("pages from a caller-held cursor without moving the shared paging position",async()=>{
    const cursors=[];
    const {api}=directApiFixture((url,options)=>{
      if(!url.pathname.includes("get_by_conversation")) return handler(url,options);
      const cursor=BigInt(protoInteger(protoChild(protoChild(decodeProto(options.data),8),301),5)); cursors.push(cursor.toString());
      const id=String(cursors.length);
      return {buffer:imResponse(301,[m(1,imMessage(id,{time:1_791_700_000_000_000n-BigInt(cursors.length)*1_000_000n})),n(2,cursor-1000n),n(3,cursors.length<3?1:0)])};
    });
    const chat=new DirectChatClient(api); chat.conversations.set(cid,conversation());
    const latest=await chat.messages({conversationId:cid});
    expect(latest.cursor).toBe(String(BigInt(cursors[0])-1000n));
    const held=await chat.messages({conversationId:cid,before:latest.cursor});
    expect(cursors[1]).toBe(latest.cursor); expect(held.messages.map(msg=>msg.id)).toEqual(["2"]);
    // 别人拿着的游标翻页，不影响 older 记的位置
    const older=await chat.messages({conversationId:cid,older:true});
    expect(cursors[2]).toBe(latest.cursor); expect(older).toMatchObject({hasMore:false,cursor:null});
    await expect(chat.messages({conversationId:cid,before:"1; drop"})).rejects.toMatchObject({code:"invalid_request"});
    await api.close();
  });
  it("confirms a server receipt, sends identity material, and honors moderation",async()=>{
    const {api,fetch}=directApiFixture(handler);const chat=new DirectChatClient(api);chat.conversations.set(cid,conversation());
    const input={requestId:"request-chat-123456",conversationId:cid,text:"测试消息"};
    const result=await chat.send(input); expect(result.outcome).toBe("confirmed"); expect(result.chatMessage).toMatchObject({senderId:"123",text:"测试消息"});
    const [url,options]=fetch.mock.calls.find(([url])=>url.includes("/message/send"));
    const fields=decodeProto(options.data),map=Object.fromEntries(protoChildren(fields,15).map(entry=>[protoText(entry,1),protoText(entry,2)]));
    expect(JSON.parse(map.identity_security_token)).toEqual({token:"fake-identity"});
    expect(new URL(url).searchParams.get("msToken")).toHaveLength(176); expect(options.headers["bd-ticket-guard-client-data"]).toBeTruthy();
    expect(options.headers["x-secsdk-csrf-token"]).toBeUndefined();
    api.raw=async()=>({buffer:imResponse(100,[n(1,serverId),n(3,3),s(4,"request-moderated-123"),n(5,1)])});
    chat.refreshConversation=async()=>conversation();
    expect((await chat.send({...input,requestId:"request-moderated-123"})).outcome).toBe("rejected"); await api.close();
  });
  it("uses the send status for delivery and still requires a matching acknowledgement", async () => {
    const input = { requestId: "request-check-code-123", conversationId: cid, text: "测试" };
    let receipt = [];
    const { api } = directApiFixture((url, options) => url.pathname.endsWith("/send")
      ? { buffer: imResponse(100, receipt) } : handler(url, options));
    const chat = new DirectChatClient(api);
    chat.conversations.set(cid, conversation());
    try {
      receipt = [n(1, serverId), n(3, 0), s(4, input.requestId), n(5, 1)];
      await expect(chat.send(input)).resolves.toMatchObject({ outcome: "confirmed" });
      receipt = [n(3, 0), s(4, input.requestId), n(5, 1)];
      await expect(chat.send(input)).resolves.toMatchObject({ outcome: "unknown" });
      receipt = [n(3, 1), s(4, "another-request-123456")];
      await expect(chat.send(input)).resolves.toMatchObject({ outcome: "unknown" });
      receipt = [n(1, serverId), n(3, 0), n(4, 1)];
      await expect(chat.send(input)).resolves.toMatchObject({ outcome: "unknown" });
      receipt = [n(3, 1), s(4, input.requestId)];
      await expect(chat.send(input)).resolves.toMatchObject({ outcome: "rejected", code: "not_conversation_member",
        platformStatus: "1", message: expect.stringContaining("会话成员") });
    } finally { await api.close(); }
  });
  it("creates a missing private conversation only for an explicit, matching comment recipient", async () => {
    let returned = "0:1:123:789";
    const { api, fetch } = directApiFixture((url, options) => {
      if (!url.pathname.endsWith("/conversation/create")) return handler(url, options);
      const body = protoChild(protoChild(decodeProto(options.data), 8), 609);
      expect(protoInteger(body, 1)).toBe("1");
      expect(body.filter(([field]) => field === 2).map(([, item]) => String(item.value))).toEqual(["456", "123"]);
      return { buffer: imResponse(609, [m(1, imConversation(returned)), n(5, 0)]) };
    });
    const chat = new DirectChatClient(api);
    const input = { requestId: "request-first-message", conversationId: cid, text: "你好" };
    try {
      await expect(chat.send(input)).rejects.toMatchObject({ code: "conversation_unavailable" });
      await expect(chat.send({ ...input, recipientUid: "789" })).rejects.toMatchObject({ code: "invalid_request" });
      expect(fetch).not.toHaveBeenCalled();
      await expect(chat.send({ ...input, recipientUid: "456" })).rejects.toMatchObject({ code: "conversation_unavailable" });
      expect(fetch.mock.calls.some(([url]) => url.endsWith("/send") || url.includes("/message/send?"))).toBe(false);
      expect(chat.conversations.size).toBe(0);
      returned = cid;
      await expect(chat.send({ ...input, recipientUid: "456" })).resolves.toMatchObject({ outcome: "confirmed", chatMessage: { conversationId: cid } });
    } finally { await api.close(); }
  });
  it("keeps transport failures ambiguous without retrying, and throws pre-dispatch failures",async()=>{
    const {api,fetch}=directApiFixture((url,options)=>url.pathname.endsWith("/send") ? Promise.reject(new Error("closed")) : handler(url,options));
    const chat=new DirectChatClient(api);chat.conversations.set(cid,conversation());const onDispatch=vi.fn();
    expect((await chat.send({requestId:"request-unknown-12345",conversationId:cid,text:"测试"},{onDispatch})).outcome).toBe("unknown");
    expect(onDispatch).toHaveBeenCalledOnce(); expect(fetch.mock.calls.filter(([url])=>url.includes("/message/send"))).toHaveLength(1);
    chat.identity=null; api.raw=async()=>({text:JSON.stringify({message:"error"})});
    await expect(chat.send({requestId:"request-preflight-123",conversationId:cid,text:"测试"})).rejects.toMatchObject({code:"identity_token_rejected"});
    api.raw=async()=>({text:JSON.stringify({message:"error",data:{error_code:3,description:"缺少参数"}})});
    await expect(chat.send({requestId:"request-missing-params",conversationId:cid,text:"测试"},{onDispatch})).rejects.toMatchObject({
      code:"identity_token_rejected",step:"identity_token",platformStatus:"3",message:expect.stringContaining("缺少参数"),
    });
    expect(onDispatch).toHaveBeenCalledOnce(); await api.close();
  });
  it("falls back to the cached ticket when the pre-send info lookup is rejected, and names the step otherwise",async()=>{
    const {api}=directApiFixture((url,options)=>url.pathname.includes("get_info_list") ? {buffer:imResponse(610,[],1)} : handler(url,options));
    const chat=new DirectChatClient(api);
    try {
      chat.conversations.set(cid,conversation());
      await expect(chat.send({requestId:"request-fallback-123",conversationId:cid,text:"测试"})).resolves.toMatchObject({outcome:"confirmed"});
      chat.conversations.set(cid,{...conversation(),ticket:""});
      await expect(chat.send({requestId:"request-noticket-123",conversationId:cid,text:"测试"}))
        .rejects.toMatchObject({code:"im_login_required",step:"conversation_info",platformStatus:"1"});
    } finally { await api.close(); }
  });
  it("stops before dispatch when the session backing a cached ticket is no longer signed in", async () => {
    const { api, fetch } = directApiFixture((url, options) => {
      if (url.pathname.includes("get_info_list")) return { buffer: imResponse(610, [], 1) };
      if (url.pathname.includes("/query/user/")) return { payload: { status_code: 8 } };
      return handler(url, options);
    });
    const chat = new DirectChatClient(api);
    chat.conversations.set(cid, conversation());
    try {
      await expect(chat.send({ requestId: "request-expired-before-send", conversationId: cid, text: "测试" }))
        .rejects.toMatchObject({ code: "login_required", step: "conversation_info", platformStatus: "1" });
      expect(fetch.mock.calls.some(([url]) => url.includes("/message/send"))).toBe(false);
    } finally { await api.close(); }
  });
  it("does not confirm a receipt belonging to a different client message",async()=>{
    const {api}=directApiFixture((url,options)=>url.pathname.endsWith("/send")
      ? {buffer:imResponse(100,[n(1,serverId),n(3,0),s(4,"another-request-123456"),n(5,0)])} : handler(url,options));
    const chat=new DirectChatClient(api);chat.conversations.set(cid,conversation());
    expect((await chat.send({requestId:"request-chat-123456",conversationId:cid,text:"测试"})).outcome).toBe("unknown");await api.close();
  });
  it("reads official streak windows from the server's conversation ext",async()=>{
    const {api}=directApiFixture((url,options)=>url.pathname.includes("get_info_list") ? {buffer:imResponse(610,[m(1,imConversation(cid,1,[kv(11,"a:consecutive_chat_data",JSON.stringify({flame_infos:[{start:1791500000,end:1791700000,real_days:12,state:1}]}))]))])} : handler(url,options));
    const chat=new DirectChatClient(api);chat.conversations.set(cid,conversation());
    expect((await chat.streaks()).streaks[0]).toMatchObject({conversationId:cid,windows:[{days:12,state:1}]}); await api.close();
  });
  it("reconnects and reads the latest server messages missed while disconnected",async()=>{
    let initialized=0;const sockets=[],received=[],errors=[];
    const {api}=directApiFixture((url,options)=>url.pathname.includes("get_message_by_init")
      ? {buffer:imResponse(2043,[m(1,[m(1,imConversation()),m(2,imMessage(String(90000+(++initialized))))]),n(2,0)])} : handler(url,options));
    const chat=new DirectChatClient(api,{socketFactory:()=>{const socket=new EventEmitter();socket.terminate=()=>socket.emit("close");sockets.push(socket);queueMicrotask(()=>socket.emit("open"));return socket;}});
    try {
      await chat.connect({onPayload:payload=>received.push(...payload.messages.map(msg=>msg.id)),onConnection:()=>{},onError:error=>errors.push(error)});
      await vi.waitFor(()=>expect(received).toContain("90001"));sockets[0].emit("close");
      await vi.waitFor(()=>expect(received).toContain("90002"),{timeout:3000});
      expect(sockets).toHaveLength(2);expect(errors).toEqual([]);
    } finally {await chat.close();await api.close();}
  });
  it("reports login_required instead of missing params when identity token fails on an expired session", async () => {
    const { api, fetch } = directApiFixture((url, options) => {
      if (url.pathname.includes("get_identity_security_token")) {
        expect(options.headers["x-tt-passport-trace-id"]).toBe(url.searchParams.get("biz_trace_id"));
        return { payload: { message: "error", data: { error_code: 3, description: "缺少参数" } } };
      }
      if (url.pathname.includes("/query/user/")) return { payload: { status_code: 0, user_uid: "123", user_uid_type: 0, id: "777" } };
      if (url.pathname.includes("/profile/self/")) return { payload: { status_code: 8, user: null } };
      return handler(url, options);
    });
    const chat = new DirectChatClient(api);
    chat.conversations.set(cid, conversation());
    try {
      await expect(chat.send({ requestId: "request-expired-token", conversationId: cid, text: "测试" }))
        .rejects.toMatchObject({ code: "login_required", step: "identity_token", platformStatus: "3" });
      expect(fetch.mock.calls.some(([url]) => url.includes("/message/send"))).toBe(false);
    } finally { await api.close(); }
  });
  it("verifies user_uid_type=0 before opening the chat socket and stops reconnecting once signed out", async () => {
    const sockets = [], errors = [];
    const { api } = directApiFixture((url, options) => {
      if (url.pathname.includes("/query/user/")) return { payload: { status_code: 0, user_uid: "123", user_uid_type: 0, id: "777" } };
      if (url.pathname.includes("/profile/self/")) return { payload: { status_code: 8, user: null } };
      return handler(url, options);
    });
    const chat = new DirectChatClient(api, { socketFactory: () => { const s = new EventEmitter(); sockets.push(s); return s; } });
    try {
      await chat.connect({ onPayload: () => {}, onConnection: () => {}, onError: error => errors.push(error) });
      await chat.connectionPromise;
      expect(sockets).toHaveLength(0);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({ code: "login_required" });
    } finally { await chat.close(); await api.close(); }
  });
  it("reports security gateway KICK on send as rejected login_required and clears identity token", async () => {
    const { api } = directApiFixture((url, options) => {
      if (url.pathname.includes("/v1/message/send")) {
        return { buffer: Buffer.from('{"decision": "KICK"}'), headers: { "content-type": "application/x-protobuf", bd_passport_security_gateway: "1" } };
      }
      return handler(url, options);
    });
    const chat = new DirectChatClient(api);
    await chat.initialize();
    const outcome = await chat.send({ requestId: "req-gateway-kick-1", conversationId: cid, text: "hello" });
    expect(outcome).toMatchObject({ outcome: "rejected", code: "login_required", platformStatus: "KICK" });
    expect(outcome.message).toContain("安全网关");
    expect(chat.identity).toBeNull();
    await api.close();
  });
});

describe("production HTTP chat entry",()=>{
  it("saves chat history in batches and keeps the unsaved batch when stopped",async()=>{
    const friends=["a","b","c"].map(id=>({id:`0:1:${id}`,type:1,name:id}));
    const client={conversations:new Map(friends.map(f=>[f.id,f])),initialize:async()=>{},connect:async()=>{},close:async()=>{},
      messages:async({conversationId},{signal})=>{
        if(conversationId==="0:1:c") await new Promise((_,reject)=>signal.addEventListener("abort",()=>reject(signal.reason)));
        return {pageMessages:[{id:`m-${conversationId}`,conversationId,conversationType:"friend",type:"text",text:"hi",sentAt:"2026-10-01T00:00:00Z",senderId:"9"}],hasMore:false};
      }};
    const store={save:vi.fn(async(records,warnings,options)=>({schemaVersion:2,records,warnings,updatedAt:new Date().toISOString(),...options}))};
    const collector=new DouyinCollector({dataDirectory:".test",store,account:{id:"default",uid:"123"}});
    collector.snapshot={schemaVersion:2,records:createEmptyRecords(),chatMessages:[],chatConversations:[],warnings:[],updatedAt:null};
    collector.ensureDirectApi=vi.fn(async()=>({chatClient:client,session:{uid:"123"}}));
    try {
      expect(collector.startChatObservation()).toBe(true);
      await vi.waitFor(()=>expect(collector.status.chat.progress).toMatchObject({current:2,total:3}));
      expect(store.save).toHaveBeenCalledTimes(1);
      await collector.stopChatObservation();
      expect(store.save).toHaveBeenCalledTimes(2);
      expect(collector.snapshot.chatMessages.map(msg=>msg.id).sort()).toEqual(["m-0:1:a","m-0:1:b"]);
    } finally {await collector.close();}
  });
  it("queues overlapping chat and record saves so neither overwrites the other",async()=>{
    let release;const gate=new Promise(resolve=>{release=resolve;});
    const store={save:vi.fn(async(records,warnings,options)=>{if(store.save.mock.calls.length===1)await gate;return {schemaVersion:2,records,warnings,updatedAt:"2026-10-18T00:00:00Z",...options};})};
    const collector=new DouyinCollector({dataDirectory:".test",store,account:{id:"default",uid:"123"}});
    collector.snapshot={schemaVersion:2,records:createEmptyRecords(),chatMessages:[],chatConversations:[],warnings:[],updatedAt:null};
    const chat=[{id:"m1",conversationId:cid,type:"text",text:"hi"}], liked={...createEmptyRecords(),liked_videos:[{id:"v1"}]};
    collector.saveSnapshot(s=>[s.records,s.warnings,{chatMessages:chat,chatConversations:s.chatConversations}]);
    const second=collector.saveSnapshot(s=>[liked,s.warnings,{chatMessages:s.chatMessages,chatConversations:s.chatConversations}]);
    release();await second;
    expect(collector.snapshot.records).toBe(liked);expect(collector.snapshot.chatMessages).toBe(chat);
  });
  it("says the last chat batch was not saved when the stop-time save fails",async()=>{
    const friends=["a","b","c"].map(id=>({id:`0:1:${id}`,type:1,name:id}));
    const client={conversations:new Map(friends.map(f=>[f.id,f])),initialize:async()=>{},connect:async()=>{},close:async()=>{},
      messages:async({conversationId},{signal})=>{
        if(conversationId==="0:1:c") await new Promise((_,reject)=>signal.addEventListener("abort",()=>reject(signal.reason)));
        return {pageMessages:[{id:`m-${conversationId}`,conversationId,conversationType:"friend",type:"text",text:"hi",sentAt:"2026-10-01T00:00:00Z",senderId:"9"}],hasMore:false};
      }};
    const store={save:vi.fn(async(records,warnings,options)=>{if(store.save.mock.calls.length>1)throw Object.assign(new Error("busy"),{code:"EPERM"});return {schemaVersion:2,records,warnings,updatedAt:new Date().toISOString(),...options};})};
    const collector=new DouyinCollector({dataDirectory:".test",store,account:{id:"default",uid:"123"}});
    collector.snapshot={schemaVersion:2,records:createEmptyRecords(),chatMessages:[],chatConversations:[],warnings:[],updatedAt:null};
    collector.ensureDirectApi=vi.fn(async()=>({chatClient:client,session:{uid:"123"}}));
    try {
      expect(collector.startChatObservation()).toBe(true);
      await vi.waitFor(()=>expect(collector.status.chat.progress).toMatchObject({current:2,total:3}));
      await collector.stopChatObservation();
      expect(store.save).toHaveBeenCalledTimes(2);
      expect(collector.status.chat.message).toContain("没能存上");
    } finally {await collector.close();}
  });
  it("stores group pushes once outside the general snapshot and releases its socket without Chromium",async()=>{
    let socket;
    const {api,fetch}=directApiFixture((url,options)=>url.pathname.includes("get_message_by_init")
      ? {buffer:imResponse(2043,[m(1,[m(1,imConversation())]),m(1,[m(1,imConversation(gid,2)),m(2,imMessage("44444",{conversationId:gid,type:2,text:"群内容",time:1_780_000_000_000_000n}))]),n(2,0)])}
      : handler(url,options));
    api.chatClient=new DirectChatClient(api,{socketFactory:()=>{socket=new EventEmitter();socket.terminate=()=>socket.emit("close");queueMicrotask(()=>socket.emit("open"));return socket;}});
    const store={save:vi.fn(async(records,warnings,options)=>({schemaVersion:2,records,warnings,updatedAt:new Date().toISOString(),...options}))};
    const dataDirectory = await mkdtemp(path.join(tmpdir(), "group-push-"));
    const collector=new DouyinCollector({dataDirectory,store,account:{id:"default",uid:"123"}});
    collector.snapshot={schemaVersion:2,records:createEmptyRecords(),chatMessages:[],chatConversations:[{id:gid,kind:"group",name:"群聊",messageCount:12,ownMessageCount:5}],warnings:[],updatedAt:"2026-10-01T00:00:00Z"};
    collector.ensureDirectApi=vi.fn(async()=>api);collector.ensureBrowser=vi.fn(()=>{throw new Error("browser must not launch");});
    try {
      expect(collector.startChatObservation()).toBe(true);
      await vi.waitFor(()=>expect(collector.chat?.historyReady).toBe(true));
      expect(collector.snapshot.chatConversations.find(c=>c.id===cid)).toMatchObject({name:"联系人资料",avatarUrl:"https://p3.douyinpic.com/contact.jpg"});
      socket.emit("message",frame("22222"),true);socket.emit("message",frame("33333",{group:true,text:"群实时正文"}),true);socket.emit("message",frame("33333",{group:true,text:"群实时正文"}),true);
      await vi.waitFor(()=>expect(collector.snapshot.chatMessages.some(msg=>msg.text==="实时消息")).toBe(true));
      expect(JSON.stringify(collector.snapshot)).not.toContain("群实时正文");
      const saved=await collector.readChatMessages({conversationId:gid,forExport:true});
      expect(saved.messages.filter(row=>row.text==="群实时正文")).toHaveLength(1);
      expect(saved.messages.some(row=>row.text==="群内容")).toBe(true);
      expect(collector.snapshot.chatConversations.find(c=>c.id===gid).messageCount).toBe(13);
      const input={requestId:"request-http-entry-123",conversationId:cid,text:"本机测试"};
      await expect(collector.sendChatMessage(input)).rejects.toMatchObject({code:"chat_send_disabled",status:403});
      expect(fetch.mock.calls.filter(([url])=>url.includes("/message/send"))).toHaveLength(0);
      expect(collector.ensureBrowser).not.toHaveBeenCalled();
    } finally {await collector.stopChatObservation();await collector.close();await rm(dataDirectory,{recursive:true,force:true});}
    expect(collector.chatPromise).toBeNull();expect(collector.status.chat.state).toBe("idle");
  });
  it("marks credentials reconnect_required and stops chat when the live connection loses login", async () => {
    const { api } = directApiFixture((url, options) => {
      if (url.pathname.includes("get_message_by_init")) return { buffer: imResponse(2043, [n(2, 0)]) };
      return handler(url, options);
    });
    let onErrorCb;
    api.chatClient = {
      conversations: new Map(),
      initialize: async () => [],
      connect: async ({ onConnection, onError }) => { onConnection("connected"); onErrorCb = onError; },
      close: async () => {},
    };
    const store = { save: vi.fn(async (records, warnings, options) => ({ schemaVersion: 2, records, warnings, updatedAt: new Date().toISOString(), ...options })) };
    const collector = new DouyinCollector({ dataDirectory: ".test", store, account: { id: "default", uid: "123" } });
    collector.externalSessionState = "ready";
    collector.snapshot = { schemaVersion: 2, records: createEmptyRecords(), chatMessages: [], chatConversations: [], warnings: [], updatedAt: null };
    collector.ensureDirectApi = vi.fn(async () => api);
    try {
      expect(collector.startChatObservation()).toBe(true);
      await vi.waitFor(() => expect(collector.chat?.historyReady).toBe(true));
      onErrorCb(Object.assign(new Error("抖音登录已失效，请重新登录后再试。"), { code: "login_required" }));
      await vi.waitFor(() => expect(collector.status.chat.state).toBe("error"));
      expect(collector.status.chat.connection).toBeNull();
      expect(collector.status.chat.code).toBe("browser_reconnect_required");
      expect(collector.externalSessionState).toBe("reconnect_required");
    } finally { await collector.close(); await api.close(); }
  });
  it("rejects collector.sendChatMessage with chat_send_disabled even while chat observation is active", async () => {
    const { api } = directApiFixture((url, options) => handler(url, options));
    api.chatClient = new DirectChatClient(api, { socketFactory: () => { const s = new EventEmitter(); s.terminate = () => s.emit("close"); queueMicrotask(() => s.emit("open")); return s; } });
    const store = { save: vi.fn(async (records, warnings, options) => ({ schemaVersion: 2, records, warnings, updatedAt: new Date().toISOString(), ...options })) };
    const collector = new DouyinCollector({ dataDirectory: ".test", store, account: { id: "default", uid: "123" } });
    collector.externalSessionState = "ready";
    collector.snapshot = { schemaVersion: 2, records: createEmptyRecords(), chatMessages: [], chatConversations: [], warnings: [], updatedAt: null };
    collector.ensureDirectApi = vi.fn(async () => api);
    try {
      expect(collector.startChatObservation()).toBe(true);
      await vi.waitFor(() => expect(collector.chat?.historyReady).toBe(true));
      await expect(collector.sendChatMessage({ requestId: "req-collector-kick-1", conversationId: cid, text: "hi" }))
        .rejects.toMatchObject({ code: "chat_send_disabled", status: 403 });
    } finally { await collector.close(); await api.close(); }
  });
});
