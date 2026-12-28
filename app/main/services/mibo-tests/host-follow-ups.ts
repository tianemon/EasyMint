import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { getCurrentSystemMessage, getCurrentTools, getSystemMessageText } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import type { InteractionSnapshot } from "../../../shared/mibo-persona";
import { botSessionFile } from "../mintbot-generation";
import { MintBotFollowUps } from "../mintbot-follow-ups";
import { readMintBotReaction } from "../mintbot-event-journal";
import type { MintBotTopicSummary, MintBotTopicView, MintBotView } from "../../../shared/mintbot";
import { MemoryService } from "../memory/service";
import type { MemoryBackend } from "../memory/background";
import { ScheduledTasks, type RunScheduledChat } from "../schedule/service";
import type { HostFixture } from "../mintbot-compaction-host.test";

export function registerFollowUps({ fixtureGeneration, fixture, fixtureIpc, gate, wireToolPrefix, toolNames, openTopicFixture }: HostFixture) {
  it("publishes a timed reminder in MiBo's original Pi conversation after the current reply", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "mibo-schedule-reminder-"));
    const busy = gate(), release = gate();
    const notify = vi.fn();
    let runScheduled: RunScheduledChat;
    const schedules = new ScheduledTasks({
      file: path.join(home, "schedules.sqlite"), notify, changed() {},
      workspace() { throw new Error("This reminder needs no workspace"); },
      execute: (task, run) => runScheduled(task, run),
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse("2026-12-06T07:59:00Z"));
    try {
      const { ipc, faux, runScheduled: run, inputs } = await openTopicFixture(home, schedules);
      runScheduled = run;
      const view = async () => await ipc("view") as MintBotView;
      const generation = (await view()).generation;
      const boundary = { generation, sequence: 0 };
      const reminder = "四点到了，记得联系印厂。";
      let chatTools: string[];
      let chatPrefix: string;
      faux.setResponses([
        async context => {
          chatTools = toolNames(context);
          chatPrefix = await wireToolPrefix(context);
          return fauxAssistantMessage(fauxToolCall("create_scheduled_task", {
            title: "联系印厂", instructions: "提醒我联系印厂。", kind: "reminder", repeat: "once", time: "16:00",
            date: "2026-12-06", timeZone: "Asia/Shanghai",
          }), { stopReason: "toolUse" });
        },
        fauxAssistantMessage("下午四点提醒你联系印厂。"),
        async () => {
          busy.release();
          await release.ready;
          return fauxAssistantMessage("另一件事说完了。");
        },
        async context => {
          expect(JSON.stringify(context.messages)).toContain("用户登记的定时提醒已触发");
          // The public declaration is stable; no file destination or live write authority is inherited.
          expect(toolNames(context)).toEqual(chatTools);
          expect(await wireToolPrefix(context)).toBe(chatPrefix);
          return fauxAssistantMessage(reminder);
        },
        context => {
          const messages = JSON.stringify(context.messages);
          expect(messages).toContain(reminder);
          expect(messages).not.toContain("用户登记的定时提醒已触发");
          return fauxAssistantMessage("可以，接着聊。");
        },
      ]);
      schedules.start();
      await ipc("send", { text: "下午四点提醒我联系印厂。", boundary });
      await vi.waitFor(() => expect(inputs.pending()).toBe(false));
      const [{ task }] = schedules.list();

      await ipc("send", { text: "先聊聊另一件事。", boundary });
      await busy.ready;
      vi.setSystemTime(task.nextAt!);
      schedules.wake();
      schedules.wake();
      expect(schedules.list()[0].runs).toMatchObject([{ state: "queued", result: null }]);
      expect((await view()).messages.some(message => message.text === reminder)).toBe(false);
      release.release();
      await vi.waitFor(() => expect(schedules.list()[0].runs).toMatchObject([{ state: "completed", result: reminder }]));
      expect((await view()).messages.slice(-2)).toMatchObject([
        { role: "assistant", text: "另一件事说完了。" }, { role: "assistant", text: reminder },
      ]);
      expect(notify).not.toHaveBeenCalled();

      await ipc("send", { text: "继续聊。", boundary });
      await vi.waitFor(async () => expect((await view()).messages.at(-1)?.text).toBe("可以，接着聊。"));
      expect(faux.state.callCount).toBe(5);
    } finally {
      release.release();
      await schedules.close();
      await fixture.pause?.(true);
      fixture.pause = undefined;
      fixture.handlers.clear();
      vi.useRealTimers();
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("wakes the original Pi session with the chat tools and delivers scheduled reactions to the originating message", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "mibo-scheduled-reaction-"));
    const notify = vi.fn();
    let execute: RunScheduledChat;
    const schedules = new ScheduledTasks({
      file: path.join(home, "schedules.sqlite"), notify, changed() {},
      workspace() { throw new Error("This plan uses the original chat"); },
      execute: (task, run) => execute(task, run),
    });
    const at = Date.parse("2026-12-06T01:00:00Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at - 60_000);
    fixture.fetchPage = async () => "本地测试页面";
    try {
      const { ipc, faux, base, inputs, runScheduled } = await openTopicFixture(home, schedules);
      execute = runScheduled;
      const view = async () => await ipc("view") as MintBotView;
      const generation = (await view()).generation;
      const boundary = { generation, sequence: 0 };
      const requestId = randomUUID();
      const file = botSessionFile(base, fixtureGeneration);
      let chatTools: string[];
      const react = (emoji: string) => fauxAssistantMessage(fauxToolCall("react_to_message", { emoji }), { stopReason: "toolUse" });
      // Pi converts a custom input to user-role text at the provider boundary.
      const wakeText = (context: Parameters<FauxResponseFactory>[0]) => context.messages.flatMap(message =>
        message.role === "user" && Array.isArray(message.content)
          ? message.content.flatMap(part => part.type === "text" && part.text.startsWith("[系统消息]-[定时任务]") ? [part.text] : [])
          : []);
      const assertWake = (context: Parameters<FauxResponseFactory>[0]) => {
        expect(toolNames(context)).toEqual(chatTools);
        const event = wakeText(context);
        expect(event).toHaveLength(1);
        expect(event[0]).toContain(planId);
        return event[0];
      };
      faux.setResponses([
        context => {
          chatTools = toolNames(context);
          expect(chatTools).toEqual(expect.arrayContaining(["create_scheduled_task", "read_scheduled_tasks",
            "update_scheduled_task", "mintbot_follow_up", "react_to_message", "project_session_read", "web_fetch"]));
          return fauxAssistantMessage(fauxToolCall("create_scheduled_task", {
            title: "给原消息贴表情", instructions: "给登记计划的消息贴一个表情。", kind: "agent",
            repeat: "once", date: "2026-12-06", timeZone: "Asia/Shanghai", time: "09:00", newSession: false,
          }), { stopReason: "toolUse" });
        },
        fauxAssistantMessage("九点给这条消息贴表情。"),
        fauxAssistantMessage("这件事也可以。"),
        context => {
          const wake = assertWake(context);
          expect(wake).toContain("2026-12-06 09:00（Asia/Shanghai）");
          return fauxAssistantMessage(fauxToolCall("read_scheduled_tasks", { id: planId }), { stopReason: "toolUse" });
        },
        context => {
          const result = context.messages.at(-1);
          const body = result?.role === "toolResult" ? result.content.find(block => block.type === "text")?.text : undefined;
          expect(JSON.parse(body ?? "{}")).toMatchObject({ id: planId, latest: { state: "running" } });
          return react("😺");
        },
        context => {
          const wake = assertWake(context);
          expect(wake).toContain("上一次同一计划的结果");
          expect(wake).toContain("😺");
          return react("🎉");
        },
        context => { assertWake(context); return react("✅"); },
        context => {
          expect(toolNames(context)).toEqual(chatTools);
          expect(wakeText(context)).toEqual([]);
          return fauxAssistantMessage("可以接着聊。");
        },
      ]);
      schedules.start();
      await ipc("send", { text: "九点给这条消息贴一个表情。", requestId, boundary });
      await vi.waitFor(() => expect(inputs.pending()).toBe(false));
      const { task } = schedules.list()[0];
      const planId = task.id;
      const sessionId = SessionManager.open(file, base).getSessionId();
      const topics = await ipc("topics") as MintBotTopicSummary[];
      expect(topics.filter(topic => topic.scheduleId === planId)).toMatchObject([{ id: planId, state: "waiting", updatedAt: expect.any(Number) }]);
      expect(topics.find(topic => topic.id === planId)?.updatedAt).toBeGreaterThanOrEqual(at - 60_000);
      expect((await ipc("topic", { topicId: planId, historyLimit: 8 }) as MintBotTopicView).messages)
        .toEqual(expect.arrayContaining([expect.objectContaining({ role: "user", requestId })]));
      await ipc("send", { text: "先聊另一件事。", boundary });
      await vi.waitFor(() => expect(inputs.pending()).toBe(false));

      vi.setSystemTime(at);
      schedules.wake();
      await vi.waitFor(() => expect(schedules.read(planId, generation)?.runs[0]).toMatchObject({ state: "completed", result: "😺" }));
      expect((await view()).messages.map(message => message.reaction)).toEqual(["😺", undefined, undefined, undefined]);
      expect((await view()).replyCount).toBe(3);
      expect(await ipc("topic", { topicId: planId })).toMatchObject({ topic: {
        id: planId, state: "completed", progress: [{ text: "已完成" }],
      } });

      schedules.runNow(planId);
      await vi.waitFor(() => expect(schedules.read(planId, generation)?.runs[0]).toMatchObject({ state: "completed", result: "🎉" }));
      expect((await view()).messages[0]).toMatchObject({ requestId, reaction: "🎉" });
      expect((await view()).replyCount).toBe(4);

      schedules.patch(planId, { notification: "none" }, generation);
      schedules.runNow(planId);
      await vi.waitFor(() => expect(schedules.read(planId, generation)?.runs[0]).toMatchObject({ state: "completed", result: "✅" }));
      expect((await view()).messages[0]).toMatchObject({ requestId, reaction: "🎉" });
      expect((await view()).replyCount).toBe(4);
      expect(notify).not.toHaveBeenCalled();

      await ipc("send", { text: "继续聊。", boundary: { ...boundary, topicId: planId } });
      await vi.waitFor(async () => expect((await view()).messages.at(-1)?.text).toBe("可以接着聊。"));
      expect((await ipc("topic", { topicId: planId, historyLimit: 12 }) as MintBotTopicView).messages)
        .toEqual(expect.arrayContaining([expect.objectContaining({ role: "user", text: "继续聊。" }),
          expect.objectContaining({ role: "assistant", text: "可以接着聊。" })]));
      const reopened = SessionManager.open(file, base);
      expect(reopened.getSessionId()).toBe(sessionId);
      const receipts = reopened.getBranch().filter(entry => entry.type === "custom_message" && entry.customType === "mintbot-scheduled");
      expect(receipts).toMatchObject(Array.from({ length: 3 }, () => ({ display: false, details: { planId } })));
      expect(JSON.stringify(receipts)).not.toContain("上一次同一计划的结果");
      expect(reopened.getBranch().flatMap(entry => readMintBotReaction(entry) ?? [])).toEqual([
        { requestId, emoji: "😺" }, { requestId, emoji: "🎉" },
      ]);
    } finally {
      await schedules.close();
      await fixture.pause?.(true);
      fixture.pause = undefined;
      fixture.handlers.clear();
      fixture.fetchPage = undefined;
      vi.useRealTimers();
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  }, 15_000);

  it("keeps explicit follow-up checks quiet until there is progress, and delivers after the current reply", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "mibo-follow-up-roundtrip-"));
    const notified = vi.fn();
    const fetching = gate(), releaseFetch = gate(), foreground = gate(), finishForeground = gate();
    const url = "https://example.test/releases", unchanged = "当前发行说明仍未列出目标量化。", progress = "新版支持导入目标量化的两个分片。";
    const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
    vi.useFakeTimers({ toFake: ["Date"] });
    const readings=[unchanged,"第二段 第三段 第四段"];
    fixture.fetchPage = async () => readings.shift()!;
    try {
      const { ipc, faux, base, inputs } = await openTopicFixture(home, undefined, undefined, notified);
      const view = async () => await ipc("view") as MintBotView;
      const topicId = randomUUID();
      inputs.topics.record(topicId, { id: "watch-topic", title: "Strata 的量化兼容性" }, []);
      const boundary = { generation: (await view()).generation, sequence: 0, topicId };
      const ack = "我会留意 Strata 对这份量化的支持。";
      faux.setResponses([
        call("mintbot_follow_up", { action: "record", title: "Strata 格式支持", condition: "确认能否直接导入现有量化分片。", sources: [url,url+"/2",url+"/3",url+"/4"] }),
        fauxAssistantMessage(ack),
        call("web_fetch", { url }),
        call("web_fetch", { url }),
        call("record_follow_up_check", { kind: "unchanged", summary: unchanged,
          evidence: [unchanged,"第二段","第三段","第四段"].map(excerpt=>({url,excerpt})) }),
      ]);
      await ipc("send", { text: "等 Strata 确定支持我已有的量化时告诉我。", boundary });
      await vi.waitFor(async () => expect((await view()).messages.at(-1)?.text).toBe(ack));
      await vi.waitFor(() => expect(inputs.followUps.list()[0]?.verified?.summary).toBe(unchanged));
      const watch = inputs.followUps.list()[0]!;
      expect(watch.verified?.evidence).toHaveLength(4);
      expect(watch.sources).toHaveLength(4);
      expect(faux.state.callCount).toBe(5);
      expect(notified.mock.calls.map(([id]) => id.split("/")[1])).toEqual(["reply"]);
      expect((await view()).messages.filter(message => message.role === "assistant").map(message => message.text)).toEqual([ack]);
      expect(readFileSync(botSessionFile(base, fixtureGeneration), "utf8")).not.toContain(unchanged);

      const asked = "刚查过发布说明，目标量化暂时没有新的支持证据。";
      faux.setResponses([context => {
        const messages = JSON.stringify(context.messages);
        expect(messages).toContain("后台关注核查（供本轮参考）");
        expect(messages).toContain(unchanged);
        return call("mintbot_follow_up", { action: "read", id: watch.id });
      }, context => {
        expect(JSON.stringify(context.messages)).toContain(unchanged);
        return fauxAssistantMessage(asked);
      }]);
      await ipc("send", { text: "之前那条最近查过吗？", boundary });
      await vi.waitFor(async () => expect((await view()).messages.at(-1)?.text).toBe(asked));
      await vi.waitFor(async () => expect((await view()).busy).toBe(false));

      fixture.fetchPage = async () => { fetching.release(); await releaseFetch.ready; return progress; };
      const unrelated = "我们继续聊别的话题。";
      const report = "之前你问的 Strata 有进展了。发布说明确认可以导入这两个分片。";
      let chatPrefix: string;
      faux.setResponses([
        call("web_fetch", { url }),
        async context => {
          chatPrefix = await wireToolPrefix(context);
          expect(JSON.stringify(context.messages)).not.toContain("后台关注核查（供本轮参考）");
          foreground.release();
          await finishForeground.ready;
          return fauxAssistantMessage(unrelated);
        },
        call("record_follow_up_check", { kind: "progress", summary: progress, fact: "两份分片可以导入", complete: true,
          evidence: [{ url, excerpt: progress }] }),
        async context => {
          expect(JSON.stringify(context.messages)).toContain(progress);
          expect(toolNames(context)).toContain("note_follow_up");
          expect(await wireToolPrefix(context)).toBe(chatPrefix);
          return fauxAssistantMessage(report);
        },
      ]);
      vi.setSystemTime(new Date(watch.nextAt! + 1000));
      fixture.resume!();
      await fetching.ready;
      await ipc("send", { text: "中午好，聊聊别的吧。" });
      await foreground.ready;
      releaseFetch.release();
      await vi.waitFor(() => expect(inputs.followUps.read(watch.id)?.notice?.state).toBe("ready"));
      expect((await view()).messages.some(message => message.text === report)).toBe(false);
      finishForeground.release();
      await vi.waitFor(async () => expect((await view()).messages.at(-1)?.text).toBe(report));
      expect((await view()).messages.filter(message => message.role === "assistant").map(message => message.text))
        .toEqual([ack, asked, unrelated, report]);
      expect(inputs.followUps.read(watch.id)).toMatchObject({ closed: true, lastReported: { fact: "两份分片可以导入" } });
      expect(readFileSync(botSessionFile(base, fixtureGeneration), "utf8")).not.toContain(progress);

      await fixture.pause!(true);
      const reopened = await openTopicFixture(home, undefined, undefined, notified);
      await vi.waitFor(async () => {
        const history = await reopened.ipc("view") as MintBotView;
        expect(history.messages.filter(message => message.text === report)).toHaveLength(1);
      });
      expect(reopened.faux.state.callCount).toBe(0);
      expect(notified.mock.calls.map(([id]) => id.split("/")[1])).toEqual(["reply", "reply", "reply", "follow-up"]);
      const nextReply = "我们继续聊之前的话题。";
      reopened.faux.setResponses([context => {
        const tools = getCurrentTools(context.messages).map(tool => tool.name);
        expect(tools).toContain("mintbot_follow_up");
        expect(tools).toContain("note_follow_up");
        expect(getSystemMessageText(getCurrentSystemMessage(context.messages)!)).not.toContain("当前是后台关注取得新证据后的回报");
        expect(JSON.stringify(context.messages)).not.toContain(progress);
        return fauxAssistantMessage(nextReply);
      }]);
      await reopened.ipc("send", { text: "回到刚才那个话题吧。" });
      await vi.waitFor(async () => expect((await reopened.ipc("view") as MintBotView).messages.at(-1)?.text).toBe(nextReply));
    } finally {
      releaseFetch.release();
      finishForeground.release();
      await fixture.pause?.(true);
      fixture.fetchPage = undefined;
      vi.useRealTimers();
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  }, 10_000);

  it("reviews discovery candidates before daily follow-up, without memory, growth or dependence on the discovery switch", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "mibo-memory-research-"));
    const hour = 3_600_000;
    const opened = new Date(2026, 11, 6, 3).getTime();
    const question = "Strata 是否支持导入我已下载的量化分片？";
    const source = "https://example.test/strata/releases";
    const unchanged = "当前官方说明暂未列出目标量化。";
    const supported = "当前发行说明确认能直接导入目标量化分片。";
    const answer = "之前那份量化可以试了，Strata 已明确支持直接导入。";
    const completeMemory=vi.fn<MemoryBackend["runtime"]["completeSimple"]>(async()=>{throw new Error("Unexpected memory call");});
    let memory: MemoryService | undefined;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(opened);
    try {
      const owner=randomUUID(),peer=randomUUID();
      const features={"automatic-discovery":true,"follow-up":true,web:true,memory:false,"memory-maintenance":false};
      const f = await openTopicFixture(home, undefined, completeMemory, undefined,owner,peer,undefined,undefined,true,features);
      const { ipc, faux, inputs, base } = f;
      memory = f.memory!;
      const before=memory.readDocument("bot");
      const view = async () => await ipc("view") as MintBotView;
      const reply = "这要看官方发行说明里的支持范围。";
      const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
      const lead={title:"Strata 量化导入",condition:question,baseline:"已下载分片，尚未核实兼容性。",
        decision:"决定能否复用现有分片。",sources:[source],scenario:"在选评估方案时要决定是否复用已有量化。",firstCheckInHours:0};
      const rejected={...lead,title:"临时无关候选",condition:"顺口提及的一次性提醒。",scenario:"仅是今天临时提醒。"};
      faux.setResponses([context=>{
        expect(getCurrentTools(context.messages).map(tool=>tool.name)).not.toContain("record_follow_up_signal");
        return fauxAssistantMessage("外部设备也没有自动跟进授权。");
      }]);
      await fixtureIpc(peer)("send",{text:"我想知道问的 Strata 公开兼容性。"});
      await vi.waitFor(()=>expect(inputs.pending()).toBe(false));
      expect(inputs.followUps.list()).toEqual([]);
      faux.setResponses([context => {
        const available=getCurrentTools(context.messages);
        const discovery=available.find(tool=>tool.name==="record_follow_up_signal");
        expect(discovery?.description).toContain("未来有一个具体、可由公开资料核实的变化或结果");
        expect(discovery?.description).toContain("为什么会在意、会影响什么决定");
        expect(discovery?.description).toMatch(/一次性提醒.*顺口提起.*临时测试.*没有对应事件/u);
        expect(discovery?.parameters).toMatchObject({required:expect.arrayContaining(["condition","decision","scenario"])});
        expect(available.map(tool=>tool.name)).not.toContain("record_memory_candidate");
        expect(available.map(tool=>tool.name)).not.toContain("record_growth_signal");
        const watch = available.find(tool => tool.name === "mintbot_follow_up")!;
        expect(watch.parameters).not.toMatchObject({ properties: { action: { enum: expect.arrayContaining(["observe"]) } } });
        return call("record_follow_up_signal",lead);
      },call("record_follow_up_signal",lead),call("record_follow_up_signal",rejected),fauxAssistantMessage(reply)]);
      await ipc("send", { text: "我想试 Strata，还不知道这个量化能不能导入。如果支持，我就复用现有文件。" });
      await vi.waitFor(async () => expect((await view()).messages.at(-1)?.text).toBe(reply));
      await vi.waitFor(() => expect(inputs.pending()).toBe(false));
      expect(inputs.followUps.list()).toEqual([]);
      expect(inputs.discovery.pending()).toBe(2);
      expect(memory.readDocument("bot").content).toBe(before.content);
      expect(existsSync(path.join(base,"personalization-growth-candidates.json"))).toBe(false);
      expect(existsSync(path.join(base,"personalization-memory-candidates.json"))).toBe(false);
      await ipc("reset-personalization");
      expect(inputs.discovery.pending()).toBe(2);
      const {settings,revision}=await ipc("persona-settings") as InteractionSnapshot;
      await ipc("save-persona-settings",{revision,action:"save",settings:{...settings,characters:{
        maid:{mode:"simple",enabled:true,growing:false,traits:[],notes:{},growthText:"私下成长样本"},
      }}});
      const beforeReview=faux.state.callCount;
      vi.setSystemTime(opened + hour - 1000);
      fixture.resume?.();
      expect(faux.state.callCount).toBe(beforeReview);
      expect(inputs.followUps.list()).toEqual([]);

      const readings=[unchanged,"第二段 第三段 第四段"];
    fixture.fetchPage = async () => readings.shift()!;
      faux.setResponses([ctx=>{
        const request=JSON.stringify(ctx.messages);
        expect(request).not.toContain("我想试 Strata");
        expect(request).not.toContain("私下成长样本");
        expect(request).not.toContain(before.hash);
        const user=ctx.messages.filter(row=>row.role==="user").at(-1)!;
        const packet=JSON.parse(typeof user.content==="string"?user.content:(user.content[0] as {text:string}).text);
        expect(packet.candidates).toHaveLength(2);
        const chosen=packet.candidates.find((row:{id:string;condition:string})=>row.condition===question);
        const discarded=packet.candidates.find((row:{id:string;condition:string})=>row.condition===rejected.condition);
        const {scenario:_scenario,...adopt}=lead;
        return fauxAssistantMessage(JSON.stringify({decisions:[
          {id:chosen.id,action:"adopt",question:{...adopt,
            reportWhen:"确认能直接导入再告诉我。",stopWhen:"可由发行说明明确确认。"}},
          {id:discarded.id,action:"discard"},
        ]}));
      },context=>{
        const request=JSON.stringify(context.messages);
        expect(request).toContain(question);
        expect(request).toContain("可由发行说明明确确认");
        expect(request).not.toContain("我想试 Strata");
        expect(request).not.toContain("MiBo 对用户的理解");
        return call("web_fetch", { url: source });
      },call("record_follow_up_check", { kind: "unchanged", summary: unchanged, evidence: [{ url: source, excerpt: unchanged }] })]);
      vi.setSystemTime(opened + hour);
      fixture.resume?.();
      await vi.waitFor(() => expect(inputs.followUps.list()[0]).toMatchObject({ condition: question,
        settings:{intervalMinutes:1440},verified:{summary:unchanged} }));
      expect(inputs.followUps.list()[0]!.nextAt!-inputs.followUps.list()[0]!.checked!.at).toBe(24*hour);
      expect(inputs.followUps.list()).toHaveLength(1);
      expect(inputs.discovery.pending()).toBe(0);
      const acceptedId=inputs.followUps.list()[0]!.id;
      const checkedCount=faux.state.callCount;
      fixture.resume?.();
      expect(faux.state.callCount).toBe(checkedCount);

      faux.setResponses([call("record_follow_up_signal",{...lead,title:"待关闭后放弃的线索",condition:"另一个芯片将公布接口。"}),fauxAssistantMessage("先留了一条待审核线索。")]);
      await ipc("send",{text:"另一个芯片以后会公布接口，这影响后续选型。"});
      await vi.waitFor(async()=>expect((await view()).messages.at(-1)?.text).toBe("先留了一条待审核线索。"));
      expect(inputs.discovery.pending()).toBe(1);
      features["automatic-discovery"]=false;
      const switchOffReply="可以明确安排关注，但不再自动发现新事项。";
      faux.setResponses([context=>{
        const available=getCurrentTools(context.messages).map(tool=>tool.name);
        expect(available).not.toContain("record_follow_up_signal");
        expect(available).toContain("mintbot_follow_up");
        return fauxAssistantMessage(switchOffReply);
      }]);
      await ipc("send",{text:"我今天还在比较另一个芯片的规格。"});
      await vi.waitFor(async()=>expect((await view()).messages.at(-1)?.text).toBe(switchOffReply));
      expect(inputs.followUps.list()).toHaveLength(1);


      fixture.resume?.();
      await vi.waitFor(()=>expect(inputs.discovery.pending()).toBe(0));
      expect(inputs.followUps.list()[0]?.id).toBe(acceptedId);

      fixture.fetchPage = async () => supported;
      faux.setResponses([call("web_fetch", { url: source }), call("record_follow_up_check", {
        kind: "progress", summary: supported, fact: "官方明确支持目标量化", complete: true,
        evidence: [{ url: source, excerpt: supported }],
      }), context => {
        const request=JSON.stringify(context.messages);
        expect(request).toContain(supported);
        expect(request).not.toContain("我想试 Strata");
        expect(request).not.toContain("我今天还在比较另一个芯片");
        expect(request).not.toContain("私下成长样本");
        expect(getCurrentTools(context.messages).map(tool=>tool.name)).not.toContain("memory");
        return fauxAssistantMessage(answer);
      }]);
      vi.setSystemTime(opened + 25 * hour + 500);
      fixture.resume?.();
      await vi.waitFor(async () => expect((await view()).messages.at(-1)?.text).toBe(answer));
      expect(inputs.followUps.list()[0]).toMatchObject({ id:acceptedId,closed: true, lastReported: { fact: "官方明确支持目标量化" } });
      fixture.resume?.();
      expect((await view()).messages.filter(message => message.text === answer)).toHaveLength(1);
      expect(readFileSync(botSessionFile(base, fixtureGeneration), "utf8")).not.toContain(supported);
      vi.setSystemTime(opened + 26 * hour);
      fixture.resume?.();
      expect(completeMemory).not.toHaveBeenCalled();
      const explicit="按要求安排了。";
      faux.setResponses([context=>{
        expect(getCurrentTools(context.messages).map(tool=>tool.name)).toContain("mintbot_follow_up");
        return fauxAssistantMessage(fauxToolCall("mintbot_follow_up",{action:"record",title:"明确交代的关注",
          condition:"等公开公告更新。",sources:[source]},{id:"explicit_with_discovery_off"}),{stopReason:"toolUse"});
      },context=>{
        expect(context.messages.filter(row=>row.role==="toolResult").at(-1)).toMatchObject({role:"toolResult",isError:false,content:[{type:"text",text:expect.stringContaining("明确交代的关注")}]});
        return fauxAssistantMessage(explicit);
      }]);
      await ipc("send",{text:"请帮我关注这个公告的后续。"});
      await vi.waitFor(async()=>expect((await view()).messages.at(-1)?.text).toBe(explicit));
      expect(inputs.followUps.list().find(item=>item.title==="明确交代的关注")).toMatchObject({closed:false});
    } finally {
      await fixture.pause?.(true);
      await memory?.close();
      fixture.fetchPage = undefined;
      fixture.handlers.clear();
      vi.useRealTimers();
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  }, 10_000);

  it("saves and updates an explicit follow-up by its returned ID without any confirmation or lookup", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "mibo-direct-follow-up-"));
    try {
      const { ipc, faux, inputs } = await openTopicFixture(home);
      const view = async () => await ipc("view") as MintBotView;
      let id: string;
      const revised = "确认 Windows 上已经支持导入。";
      faux.setResponses([
        fauxAssistantMessage(fauxToolCall("mintbot_follow_up", { action: "record", title: "版本", condition: "核对版本变化。" }), { stopReason: "toolUse" }),
        context => {
          const result = [...context.messages].reverse().find(entry => entry.role === "toolResult");
          const content = result?.role === "toolResult" ? result.content[0] : undefined;
          id = JSON.parse(content?.type === "text" ? content.text : "{}").id;
          expect(id).toBe(inputs.followUps.list()[0]?.id);
          return fauxAssistantMessage("我会留意这个版本。");
        },
        () => fauxAssistantMessage(fauxToolCall("mintbot_follow_up", { action: "update", id, condition: revised }), { stopReason: "toolUse" }),
        fauxAssistantMessage("我改成只留意 Windows 上的支持情况了。"),
        fauxAssistantMessage(fauxToolCall("read_bot_history", { action: "search", query: "版本更新了告诉我" }), { stopReason: "toolUse" }),
        context => {
          const result = [...context.messages].reverse().find(entry => entry.role === "toolResult");
          const content = result?.role === "toolResult" ? result.content[0] : undefined;
          expect(JSON.parse(content?.type === "text" ? content.text : "{}").matches[0].plans).toEqual([{ kind: "follow_up", id }]);
          return fauxAssistantMessage("找到了原来的关注事项。" );
        },
      ]);
      await ipc("send", { text: "版本更新了告诉我。" });
      await vi.waitFor(() => expect(inputs.pending()).toBe(false));
      await ipc("send", { text: "刚才那个关注改一下，只要 Windows 上已经支持导入。" });
      await vi.waitFor(async () => expect((await view()).messages.at(-1)?.text).toBe("我改成只留意 Windows 上的支持情况了。"));
      expect(inputs.followUps.list()).toMatchObject([{ id: id!, condition: revised, version: 2 }]);
      await ipc("send", { text: "回查我们第一次登记那条关注的消息。" });
      await vi.waitFor(async () => expect((await view()).messages.at(-1)?.text).toBe("找到了原来的关注事项。"));
    } finally {
      await fixture.pause?.(true);
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("retries a failed follow-up in the same process and leaves a user-stopped reply closed after restart", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "mibo-follow-up-retry-"));
    const entered = gate(), release = gate();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      const { ipc, faux, base, inputs } = await openTopicFixture(home);
      const view = async () => await ipc("view") as MintBotView;
      const stageProgress = (title: string) => {
        const url = "https://example.test/release";
        const item = inputs.followUps.add({ title, condition: "核对公开支持。", sources: [url] }, { requestId: randomUUID(), operation: "fixture" });
        const check = inputs.followUps.claimCheck(item.nextAt!)!;
        expect(inputs.followUps.finishCheck(check, { kind: "progress", summary: title, fact: title, complete: true,
          evidence: [{ url, excerpt: "已核对的原文。" }] }, Date.now())).toBe(true);
        return { item, id: check.checkId };
      };
      const found = stageProgress("待交付的支持信息");
      const reply = "之前关注的功能已经有官方支持。";
      faux.setResponses([
        fauxAssistantMessage("先回答你刚才的话。"),
        fauxAssistantMessage("", { stopReason: "error", errorMessage: "本地模拟一次失败" }),
        context => {
          expect(JSON.stringify(context.messages)).toContain("待交付的支持信息");
          return fauxAssistantMessage(reply);
        },
      ]);
      await ipc("send", { text: "普通聊天。" });
      await vi.waitFor(() => expect(inputs.followUps.read(found.item.id)?.notice).toMatchObject({ id: found.id, state: "ready", failures: 1 }));
      expect((await view()).messages.some(message => message.text === reply)).toBe(false);
      const retryAt = inputs.followUps.read(found.item.id)!.notice!.retryAt!;
      await vi.advanceTimersByTimeAsync(retryAt - Date.now());
      await vi.waitFor(async () => expect((await view()).messages.filter(message => message.text === reply)).toHaveLength(1));
      expect(inputs.followUps.read(found.item.id)).toMatchObject({ closed: true, lastReported: { fact: "待交付的支持信息" } });

      const acknowledged = stageProgress("已发布但回执未写入");
      const acknowledgedReply = "已经发布的回报只应该出现一次。";
      const beforeAcknowledged = faux.state.callCount;
      const failedWrite = vi.spyOn(MintBotFollowUps.prototype, "finishNotice").mockImplementationOnce(() => { throw new Error("本地模拟回执写入失败"); });
      try {
        faux.setResponses([fauxAssistantMessage("先接一下当前消息。"), fauxAssistantMessage(acknowledgedReply)]);
        await ipc("send", { text: "继续验证投递回执。" });
        await vi.waitFor(() => expect(inputs.followUps.read(acknowledged.item.id)?.notice).toMatchObject({ id: acknowledged.id, failures: 1 }));
        const reconcileAt = inputs.followUps.read(acknowledged.item.id)!.notice!.retryAt!;
        await vi.advanceTimersByTimeAsync(reconcileAt - Date.now());
        await vi.waitFor(() => expect(inputs.followUps.read(acknowledged.item.id)?.notice).toBeUndefined());
        expect(faux.state.callCount).toBe(beforeAcknowledged + 2);
        expect((await view()).messages.filter(message => message.text === acknowledgedReply)).toHaveLength(1);
      } finally { failedWrite.mockRestore(); }

      const stopped = stageProgress("停止的回报");
      faux.setResponses([fauxAssistantMessage("接着普通聊天。"), async () => {
        entered.release();
        await release.ready;
        return fauxAssistantMessage("这条回报已被停止。");
      }]);
      await ipc("send", { text: "接着聊。" });
      await vi.advanceTimersByTimeAsync(1);
      await entered.ready;
      await ipc("stop-reply", stopped.id);
      release.release();
      await vi.waitFor(async () => expect((await view()).busy).toBe(false));
      expect(inputs.followUps.read(stopped.item.id)?.notice).toBeUndefined();

      await fixture.pause!(true);
      const reopened = await openTopicFixture(home);
      const history = await reopened.ipc("view") as MintBotView;
      expect(history.messages.filter(message => message.text === reply)).toHaveLength(1);
      expect(history.messages.filter(message => message.text === acknowledgedReply)).toHaveLength(1);
      expect(history.messages.some(message => message.text === "这条回报已被停止。")).toBe(false);
      expect(reopened.faux.state.callCount).toBe(0);
      const journal = SessionManager.open(botSessionFile(base, fixtureGeneration), base).getBranch();
      expect(journal.filter(entry => entry.type === "custom" && entry.customType === "mintbot-follow-up-end"
        && (entry.data as { runId?: string } | undefined)?.runId === found.id)).toHaveLength(1);
    } finally {
      release.release();
      await fixture.pause?.(true);
      vi.useRealTimers();
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  }, 12_000);
}
