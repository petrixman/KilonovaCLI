import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  clearStoredCredentials,
  loadStoredCredentials,
  saveStoredCredentials,
} from "../auth-store.js";
import {
  KilonovaClient,
  KilonovaError,
  decodeSubmissionCode,
  getProblemIOInfo,
  selectStatementVariant,
} from "../client.js";
import { humanizeVerdict, summarizeSubmission } from "../formatters.js";
import { createHttpBridgeServer } from "../http-server.js";
import {
  defaultFilenameForLanguage,
  detectLanguageFromFilename,
  normalizeLanguage,
} from "../languages.js";
import { createKilonovaMcpServer } from "../mcp.js";
import type { FullSubmission, StatementVariant } from "../types.js";

describe("languages helpers", () => {
  it("normalizes common aliases to Kilonova internal names", () => {
    assert.equal(normalizeLanguage("cpp"), "cpp20");
    assert.equal(normalizeLanguage("C++17"), "cpp17");
    assert.equal(normalizeLanguage("py"), "python3");
    assert.equal(normalizeLanguage("python3"), "python3");
    assert.equal(normalizeLanguage("go"), "golang");
    assert.equal(normalizeLanguage("rs"), "rust");
    assert.equal(normalizeLanguage("customLang"), "customLang");
  });

  it("detects languages from file paths", () => {
    assert.equal(detectLanguageFromFilename("sol.cpp"), "cpp20");
    assert.equal(detectLanguageFromFilename("/tmp/a.py"), "python3");
    assert.equal(detectLanguageFromFilename("Main.java"), "java");
    assert.equal(detectLanguageFromFilename("solution.rs"), "rust");
    assert.equal(detectLanguageFromFilename("noext"), undefined);
  });

  it("picks sensible default filenames", () => {
    assert.equal(defaultFilenameForLanguage("cpp20"), "main.cpp");
    assert.equal(defaultFilenameForLanguage("java"), "Main.java");
    assert.equal(defaultFilenameForLanguage("ai"), "submit.csv");
  });
});

describe("problem I/O & statement helpers", () => {
  it("distinguishes stdin/stdout from Romanian file I/O", () => {
    const stdio = getProblemIOInfo({ console_input: true, test_name: "sum" });
    assert.equal(stdio.mode, "stdio");
    assert.equal(stdio.input, "stdin");
    assert.equal(stdio.output, "stdout");

    const fileIo = getProblemIOInfo({ console_input: false, test_name: "adunare" });
    assert.equal(fileIo.mode, "file");
    assert.equal(fileIo.input, "adunare.in");
    assert.equal(fileIo.output, "adunare.out");
  });

  it("prefers markdown and requested language when selecting statements", () => {
    const variants: StatementVariant[] = [
      {
        language: "ro",
        format: "pdf",
        type: "",
        permalink: "https://kilonova.ro/assets/problem/1/attachment/statement-ro.pdf",
        renderURL: "",
        lastUpdatedAt: "2024-01-01T00:00:00Z",
      },
      {
        language: "ro",
        format: "md",
        type: "",
        permalink: "https://kilonova.ro/assets/problem/1/attachment/statement-ro.md",
        renderURL: "",
        lastUpdatedAt: "2024-01-01T00:00:00Z",
      },
      {
        language: "en",
        format: "md",
        type: "llm",
        permalink: "https://kilonova.ro/assets/problem/1/attachment/statement-en-llm.md",
        renderURL: "",
        lastUpdatedAt: "2024-01-01T00:00:00Z",
      },
    ];

    assert.equal(
      selectStatementVariant(variants, { lang: "ro" }).format,
      "md",
    );
    assert.equal(
      selectStatementVariant(variants, { lang: "en" }).language,
      "en",
    );
    assert.equal(
      selectStatementVariant(variants, { lang: "ro", format: "pdf" }).format,
      "pdf",
    );
  });

  it("humanizes Kilonova translate:* verdict codes", () => {
    assert.equal(humanizeVerdict("translate:success"), "Accepted");
    assert.equal(humanizeVerdict("translate:wrong"), "Wrong Answer");
    assert.equal(humanizeVerdict("translate:timeout"), "Time Limit Exceeded");
    assert.equal(humanizeVerdict("translate:memory_limit"), "Memory Limit Exceeded");
    assert.equal(humanizeVerdict("translate:runtime_error"), "Runtime Error");
    assert.equal(humanizeVerdict("Custom checker message"), "Custom checker message");
  });
});

describe("auth-store", () => {
  it("saves, loads, and clears credentials in custom KILONOVA_CONFIG_PATH", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "kn-cli-test-"));
    const cfgPath = path.join(tmpDir, "credentials.json");
    const prev = process.env.KILONOVA_CONFIG_PATH;
    process.env.KILONOVA_CONFIG_PATH = cfgPath;
    try {
      assert.equal(loadStoredCredentials(), null);
      saveStoredCredentials({
        baseUrl: "https://kilonova.ro",
        sessionId: "sess-123",
        username: "tester",
      });
      const loaded = loadStoredCredentials();
      assert.equal(loaded?.sessionId, "sess-123");
      assert.equal(loaded?.username, "tester");
      assert.equal(clearStoredCredentials(), true);
      assert.equal(loadStoredCredentials(), null);
    } finally {
      if (prev === undefined) delete process.env.KILONOVA_CONFIG_PATH;
      else process.env.KILONOVA_CONFIG_PATH = prev;
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("KilonovaClient, HTTP bridge, and MCP server integration", () => {
  let mockServer: http.Server;
  let mockBaseUrl: string;
  let pollCount = 0;
  let lastSubmitRawBody = "";
  let lastSubmitAuth = "";
  let lastLoginAuth = "";
  let lastAssetCookie = "";

  const makeMockSubmission = (status: FullSubmission["status"]): FullSubmission => ({
    id: 4242,
    created_at: "2026-01-01T00:00:00Z",
    user_id: 7,
    problem_id: 1,
    language: "cpp20",
    code_size: 64,
    status,
    compile_error: false,
    compile_message: "",
    contest_id: null,
    max_time: status === "finished" ? 0.012 : 0,
    max_memory: status === "finished" ? 2048 : 0,
    score: status === "finished" ? 100 : 0,
    score_precision: 0,
    score_scale: 100,
    compile_time: 0.42,
    submission_type: "classic",
    icpc_verdict: null,
    author: {
      id: 7,
      name: "ai_solver",
      admin: false,
      proposer: false,
      display_name: "AI Solver",
      generated: false,
    },
    problem: {
      id: 1,
      created_at: "2020-08-24T17:54:10Z",
      name: "adunare",
      test_name: "adunare",
      default_points: 0,
      visible: true,
      visible_tests: false,
      time_limit: 1,
      memory_limit: 65536,
      source_size: 30000,
      source_credits: "",
      score_scale: 100,
      console_input: false,
      score_precision: 0,
      published_at: "2023-07-06T20:22:56Z",
      scoring_strategy: "max_submission",
      task_type: "batch",
    },
    subtests:
      status === "finished"
        ? [
            {
              id: 101,
              created_at: "2026-01-01T00:00:01Z",
              done: true,
              skipped: false,
              verdict: "Accepted",
              time: 0.012,
              memory: 2048,
              percentage: 1,
              test_id: 1,
              submission_id: 4242,
              visible_id: 1,
              score: 100,
            },
          ]
        : [],
    subtasks: [],
    code: Buffer.from("int main(){return 0;}", "utf8").toString("base64"),
    problem_editor: false,
  });

  before(async () => {
    mockServer = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const chunks: Buffer[] = [];
      for await (const c of req) {
        chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      }
      const rawBody = Buffer.concat(chunks).toString("utf8");

      const json = (status: number, body: unknown) => {
        const s = JSON.stringify(body);
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(s);
      };

      if (req.method === "POST" && url.pathname === "/api/auth/login") {
        lastLoginAuth = String(req.headers["authorization"] ?? "");
        const parsed = JSON.parse(rawBody) as { username?: string; password?: string };
        if (parsed.username === "ai_solver" && parsed.password === "secret") {
          json(200, { status: "success", data: "mock-session-token" });
          return;
        }
        json(401, { status: "error", data: "Invalid credentials" });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/user/self/") {
        if (req.headers["authorization"] !== "mock-session-token") {
          json(401, { status: "error", data: "You must be authenticated to do this" });
          return;
        }
        json(200, {
          status: "success",
          data: {
            id: 7,
            name: "ai_solver",
            admin: false,
            proposer: false,
            display_name: "AI Solver",
            generated: false,
          },
        });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/v2/problems/1") {
        json(200, {
          id: 1,
          created_at: "2020-08-24T17:54:10Z",
          name: "adunare",
          test_name: "adunare",
          default_points: 0,
          visible: true,
          visible_tests: false,
          time_limit: 1,
          memory_limit: 65536,
          source_size: 30000,
          source_credits: "ONI",
          score_scale: 100,
          console_input: false,
          score_precision: 0,
          published_at: "2023-07-06T20:22:56Z",
          scoring_strategy: "max_submission",
          task_type: "batch",
          submitLanguages: [
            { internal_name: "cpp20", printable_name: "C++20" },
            { internal_name: "python3", printable_name: "Python 3" },
          ],
          statementVariants: [
            {
              language: "en",
              format: "md",
              type: "",
              permalink: `${mockBaseUrl}/assets/problem/1/attachment/statement-en.md`,
              renderURL: `${mockBaseUrl}/assets/problem/1/attachment/statement-en.md?format=html`,
              lastUpdatedAt: "2025-01-01T00:00:00Z",
            },
          ],
          tags: [{ id: 1, name: "Intro", type: "other" }],
        });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/v2/problems/1/statements") {
        json(200, [
          {
            language: "en",
            format: "md",
            type: "",
            permalink: `${mockBaseUrl}/assets/problem/1/attachment/statement-en.md`,
            renderURL: `${mockBaseUrl}/assets/problem/1/attachment/statement-en.md?format=html`,
            lastUpdatedAt: "2025-01-01T00:00:00Z",
          },
        ]);
        return;
      }

      if (
        req.method === "GET" &&
        url.pathname === "/assets/problem/1/attachment/statement-en.md"
      ) {
        lastAssetCookie = String(req.headers["cookie"] ?? "");
        res.writeHead(200, { "Content-Type": "text/markdown; charset=utf-8" });
        res.end("# Adunare\n\nCompute A + B from adunare.in to adunare.out.\n");
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/v2/problems/1/submit") {
        lastSubmitAuth = String(req.headers["authorization"] ?? "");
        lastSubmitRawBody = rawBody;
        if (
          lastSubmitAuth !== "mock-session-token" &&
          lastSubmitAuth !== "Bearer oauth-abc"
        ) {
          json(401, { title: "Unauthorized", detail: "You must be authenticated to do this" });
          return;
        }
        pollCount = 0;
        json(200, 4242);
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/v2/submissions/4242") {
        pollCount++;
        const status = pollCount >= 2 ? "finished" : "working";
        json(200, makeMockSubmission(status));
        return;
      }

      json(404, { status: "error", data: "Not found" });
    });

    await new Promise<void>((resolve) => {
      mockServer.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = mockServer.address();
    assert(addr && typeof addr === "object");
    mockBaseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  });

  it("authenticates, fetches problem + statement, submits multipart, and polls until finished", async () => {
    const client = new KilonovaClient({
      baseUrl: mockBaseUrl,
      disableAutoAuth: true,
    });

    const sid = await client.login("ai_solver", "secret");
    assert.equal(sid, "mock-session-token");
    assert.equal(lastLoginAuth, "guest");

    const me = await client.whoami();
    assert.equal(me.name, "ai_solver");

    const stmt = await client.getProblemStatementContent(1, { lang: "en" });
    assert.match(stmt.text ?? "", /Compute A \+ B/);
    assert.equal(lastAssetCookie, "kn-sessionid=mock-session-token");

    const { submissionId, submission } = await client.submitAndWait(
      {
        problemId: 1,
        language: "cpp",
        code: "#include <fstream>\nint main(){}\n",
      },
      { pollIntervalMs: 10, timeoutMs: 5000 },
    );
    assert.equal(submissionId, 4242);
    assert.equal(lastSubmitAuth, "mock-session-token");
    assert.match(lastSubmitRawBody, /name="language"\r\n\r\ncpp20/);
    assert.match(lastSubmitRawBody, /name="contest_id"\r\n\r\n0/);
    assert.match(lastSubmitRawBody, /filename="main\.cpp"/);
    assert.equal(submission.status, "finished");
    assert.equal(submission.score, 100);
    assert.equal(decodeSubmissionCode(submission), "int main(){return 0;}");

    const summary = summarizeSubmission(submission, mockBaseUrl, true);
    assert.equal(summary.tests.passed, 1);
    assert.equal(summary.tests.total, 1);
    assert.equal(summary.code, "int main(){return 0;}");
  });

  it("supports OAuth Bearer tokens on v2 submit and throws KilonovaError on 401", async () => {
    const oauthClient = new KilonovaClient({
      baseUrl: mockBaseUrl,
      bearerToken: "oauth-abc",
      disableAutoAuth: true,
    });
    const subId = await oauthClient.submit({
      problemId: 1,
      language: "py",
      code: "print(1+2)\n",
    });
    assert.equal(subId, 4242);
    assert.equal(lastSubmitAuth, "Bearer oauth-abc");

    const guestClient = new KilonovaClient({
      baseUrl: mockBaseUrl,
      disableAutoAuth: true,
    });
    await assert.rejects(
      () => guestClient.submit({ problemId: 1, language: "cpp20", code: "" }),
      (err: unknown) => err instanceof KilonovaError && err.status === 401,
    );
  });

  it("exposes local JSON REST API bridge endpoints", async () => {
    const bridge = createHttpBridgeServer({
      baseUrl: mockBaseUrl,
      sessionId: "mock-session-token",
      disableAutoAuth: true,
    });
    await new Promise<void>((resolve) => bridge.listen(0, "127.0.0.1", () => resolve()));
    const addr = bridge.address();
    assert(addr && typeof addr === "object");
    const bridgeUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const pbRes = await fetch(`${bridgeUrl}/problems/1?include_statement=true`);
      assert.equal(pbRes.status, 200);
      const pbData = (await pbRes.json()) as {
        io: { mode: string; input: string };
        statement: { text: string };
      };
      assert.equal(pbData.io.mode, "file");
      assert.equal(pbData.io.input, "adunare.in");
      assert.match(pbData.statement.text, /Compute A \+ B/);

      const subRes = await fetch(`${bridgeUrl}/problems/1/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          language: "cpp20",
          code: "int main(){return 0;}",
          wait: true,
        }),
      });
      assert.equal(subRes.status, 200);
      const subData = (await subRes.json()) as { id: number; score: number; finished: boolean };
      assert.equal(subData.id, 4242);
      assert.equal(subData.score, 100);
      assert.equal(subData.finished, true);
    } finally {
      await new Promise<void>((resolve) => bridge.close(() => resolve()));
    }
  });

  it("serves tools, resources, and prompts over MCP protocol", async () => {
    const mcpServer = createKilonovaMcpServer({
      baseUrl: mockBaseUrl,
      sessionId: "mock-session-token",
      disableAutoAuth: true,
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "test-ai-model", version: "1.0.0" });

    await Promise.all([
      mcpServer.connect(serverTransport),
      mcpClient.connect(clientTransport),
    ]);

    try {
      const tools = await mcpClient.listTools();
      const toolNames = tools.tools.map((t) => t.name);
      assert(toolNames.includes("kilonova_get_problem"));
      assert(toolNames.includes("kilonova_submit"));
      assert(toolNames.includes("kilonova_whoami"));

      const pbResult = await mcpClient.callTool({
        name: "kilonova_get_problem",
        arguments: { problem_id: 1, include_statement: true },
      });
      assert(!pbResult.isError);
      const pbText = (pbResult.content as Array<{ type: string; text: string }>)[0].text;
      const pbJson = JSON.parse(pbText) as {
        io: { mode: string; input: string; output: string };
        statement: { text: string };
      };
      assert.equal(pbJson.io.mode, "file");
      assert.equal(pbJson.io.input, "adunare.in");
      assert.equal(pbJson.io.output, "adunare.out");
      assert.match(pbJson.statement.text, /Compute A \+ B/);

      const subResult = await mcpClient.callTool({
        name: "kilonova_submit",
        arguments: {
          problem_id: 1,
          language: "cpp20",
          code: "#include <fstream>\nint main(){}\n",
          wait: true,
        },
      });
      assert(!subResult.isError);
      const subText = (subResult.content as Array<{ type: string; text: string }>)[0].text;
      const subJson = JSON.parse(subText) as {
        id: number;
        score: number;
        status: string;
        tests: { passed: number; total: number };
      };
      assert.equal(subJson.id, 4242);
      assert.equal(subJson.score, 100);
      assert.equal(subJson.status, "finished");
      assert.equal(subJson.tests.passed, 1);

      const res = await mcpClient.readResource({ uri: "kilonova://problem/1" });
      assert.equal(res.contents.length, 1);
      assert.match((res.contents[0] as { text: string }).text, /adunare\.in/);

      const prompt = await mcpClient.getPrompt({
        name: "solve-kilonova-problem",
        arguments: { problem_id: "1", language: "cpp20" },
      });
      assert.equal(prompt.messages.length, 1);
      assert.match(
        (prompt.messages[0].content as { text: string }).text,
        /kilonova_submit/,
      );
    } finally {
      await mcpClient.close();
      await mcpServer.close();
    }
  });
});
