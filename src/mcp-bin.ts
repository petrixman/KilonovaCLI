#!/usr/bin/env node
import { startMcpStdioServer } from "./mcp.js";

startMcpStdioServer().catch((err) => {
  console.error("Fatal MCP server error:", err);
  process.exit(1);
});
