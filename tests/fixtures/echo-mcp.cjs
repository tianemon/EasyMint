const { Server } = require("@modelcontextprotocol/sdk/server/index.js");
const { StdioServerTransport } = require("@modelcontextprotocol/sdk/server/stdio.js");
const { ListToolsRequestSchema, CallToolRequestSchema } = require("@modelcontextprotocol/sdk/types.js");
const fs = require("node:fs");

const server = new Server({ name: "echo-test", version: "1.0.0" }, { capabilities: { tools: {} }, ...(process.env.EM_ECHO_INSTRUCTIONS ? { instructions: process.env.EM_ECHO_INSTRUCTIONS } : {}) });
server.setRequestHandler(ListToolsRequestSchema, async () => {
  if (process.env.EM_ECHO_LIST_GATE) {
    while (!fs.existsSync(process.env.EM_ECHO_LIST_GATE)) await new Promise(resolve => setTimeout(resolve, 20));
  }
  if (process.env.EM_ECHO_LIST_DELAY_MS) await new Promise(resolve => setTimeout(resolve, Number(process.env.EM_ECHO_LIST_DELAY_MS)));
  return {
    tools: process.env.EM_ECHO_TOOL_COUNT ? Array.from({ length: Number(process.env.EM_ECHO_TOOL_COUNT) }, (_, i) => ({
      name: `tool_${i}`, description: `Tool ${i}`, inputSchema: { type: "object", properties: {} },
    })) : [{
      name: "echo",
      description: "Echo back text",
      inputSchema: { type: "object", properties: { text: { type: "string" }, ...(process.env.EM_ECHO_INVALID_PARAM ? { $vectorSearch: { type: "string" } } : {}) }, required: ["text"] },
    }],
  };
});
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => ({
  content: [{ type: "text", text: `echo:${params.arguments.text}` }],
}));
server.connect(new StdioServerTransport()).catch((error) => {
  process.stderr.write(String(error));
  process.exitCode = 1;
});
