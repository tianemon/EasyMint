// All data stays in memory. No API key, filesystem, account or network connection.
export function responses(scene, demo) {
  const start = Date.now(),
    model = "deepseek-v4-flash",
    provider = "deepseek",
    level = "high",
    version = __DEMO_RELEASE__;
  const root = "/demo/" + demo.project,
    project = {
      id: "bread",
      name: demo.project,
      path: root,
      exists: true,
      createdAt: start,
      updatedAt: start,
    };
  const sessionId = "menu",
    sessions = [
      {
        title: demo.session,
        sessionId,
        createdAt: start,
        updatedAt: start,
        projectPath: root,
        messageCount: 2,
      },
    ];
  const settings = {
    setupComplete: scene !== "start",
    uiLanguage: "zh-CN",
    ...(new URLSearchParams(location.search).get("sample")==="image" ? {nativeAi:{
      customImages:[{id:"em-image-example",name:"示例生图",protocol:"openai",baseUrl:"https://example.invalid/v1",model:"gpt-image-2",apiKey:"demo-only"}],
    }} : {}),
    mobileConnectionGuideDismissed: true,
    projectCreationGuideDismissed: true,
    defaultProjectDir: "/demo",
    model,
    availableModels: [model],
    chatThinkingLevel: level,
    apiProviders: {
      current: provider,
      configs: {
        deepseek: {
          id: provider,
          presetId: provider,
          name: "DeepSeek",
          model,
          models: [model],
          authType: "apiKey",
          baseUrl: "https://api.deepseek.com",
        },
      },
    },
  };
  if (!settings.setupComplete) {
    settings.apiProviders = null;
    settings.availableModels = [];
  }
  const conv = (items) =>
    items.map((s, i) => {
      let role = i % 2 ? "assistant" : "user",
        timestamp =
          start -
          Math.floor((items.length - i - 1) / 2) * 84000 +
          (i % 2 ? 0 : -900);
      return {
        type: role,
        uuid: "faceb00" + i,
        created_at: timestamp,
        message: {
          role,
          timestamp,
          content: role === "user" ? s : [{ type: "text", text: s }],
          ...(role === "assistant"
            ? {
                durationMs: [0, 18600, 0, 9200, 0, 11200][i],
                model,
                provider,
                thinkingLevel: level,
                stopReason: "stop",
              }
            : {}),
        },
      };
    });
  const text = conv(
    scene === "updated"
      ? [
          demo.prompt,
          demo.answer,
          demo.request,
          demo.result + " [打开菜单](menu.html)",
        ]
      : [demo.prompt, demo.answer],
  );
  if (scene === "updated") text[2].message.details = { source: "mintbot", messageId: "demo-forward" };
  const vals = {
    "scheduledTasks.reviews": [],
    "agent.readChatQueue": [],
    "sessionCache.read": {
      model,
      thinkingLevel: level,
      permissionMode: "standard",
    },
    "assets.timeline": [],
    "turnFileChanges.list": [],
    "agent.getSandboxPreparation": null,
    "agent.getThinkingLevels": {
      level,
      available: ["low", "medium", "high"],
    },
    "agent.contextImageStats": { ok: true, candidates: [], encodedBytes: 0 },
    "env.state": {
      revision: 1,
      report: null,
      checking: false,
      probeFailed: false,
      operation: null,
      failures: [],
    },
    "app.hasUpdate": false,
    // Only the public renderer snapshots predating the sidebar cleanup request these responses.
    ...(["1.10.2","1.10.3","1.10.4","1.11.0"].includes(__DEMO_RELEASE__) ? {
      "task.read": { tasks: [] },
      "process.detect": [],
    } : {}),
    "memory.sessionMode": "record",
    "pin.get": [],
    "conversation.get": {
      main: {
        nickname: "Mint",
        avatar: "",
        userAddress: "",
        personality: "",
        rules: "",
      },
      modes: [],
    },
    "conversation.getModes": [],
    "mintBot.profile": { name: "MiBo", style: "maid" },
    "mintBot.pendingMobilePairs": [],
    "mobileTerminal.listPending": [],
    "composerDrafts.readPasted": [],
    "settings.get": settings,
    "settings.piImport": { found: false },
    "settings.getUiLanguage": { locale: "zh-CN", preference: "zh-CN" },
    "settings.getThinkingLevels": ["low", "medium", "high"],
    "agent.getPiModels": [{ id: model, name: "DeepSeek V4 Flash" }],
    "agent.getModelThinkingSupport": ["low", "medium", "high"],
    "agent.getModelInfo": {
      id: model,
      name: "DeepSeek V4 Flash",
      contextWindow: 272000,
      maxTokens: 8192,
    },
    "agent.sessionStats": {
      userMessages: 3,
      assistantMessages: 3,
      toolCalls: 4,
      totalMessages: 6,
      tokens: {
        input: 19243,
        output: 3777,
        cacheRead: 0,
        cacheWrite: 0,
        total: 23020,
      },
      contextUsage: { percent: 8.46, tokens: 23020, contextWindow: 272000 },
    },
    "agent.getRunningState": {
      delegations: { count: 0, tasks: [] },
      shells: [],
    },
    "agent.getBufferedStream": [],
    "agent.getDelegations": [],
    "agent.busyState": {
      chatId: "run",
      busy: false,
      pendingAsks: [],
      compacting: false,
      running: false,
    },
    "conv.messages": text,
    "conv.list": sessions,
    "conv.get": sessions[0],
    "project.get": project,
    "project.list": [project],
    "composerDrafts.read": "",
    "voiceInput.configured": true,
    "voiceInput.keyLength": 21,
    "win.isMaximized": false,
    "provider.usage": {
      ok: true,
      providerId: provider,
      rows: [
        { unit: "money", currency: "CNY", value: "32.80", label: "balance" },
      ],
    },

    "mintBot.availability": {
      enabled: true,
      generation: "film",
      revision: 1,
      link: { state: "unconfigured" },
    },
    "mintBot.unread": 0,
    "task.listSubagents": [],
    "task.getSubagentHistory": [],
    "task.getSubagentMessages": [],
    "todos.list": [],
    "assets.list": [],
    "assets.sessions": [],
    "assets.versions": [],
    "file.list": [],
    "pin.list": [],
    "pins.list": [],
    "app.version": version,
    "app.getVersion": version,
  };

  return { vals, settings, project, sessions, conv, start, model, sessionId };
}
