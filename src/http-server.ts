import http from "node:http";
import { URL } from "node:url";
import {
  KilonovaClient,
  KilonovaError,
  getProblemIOInfo,
} from "./client.js";
import { summarizeSubmission } from "./formatters.js";
import type { KilonovaClientOptions } from "./types.js";

export interface HttpBridgeOptions extends KilonovaClientOptions {
  host?: string;
  port?: number;
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  const maxBytes = 2 * 1024 * 1024;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new KilonovaError("Request body too large (max 2 MiB)", 413, req.url ?? "/");
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new KilonovaError("Invalid JSON request body", 400, req.url ?? "/");
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

/**
 * Creates a local JSON REST HTTP bridge server wrapping KilonovaClient.
 * Allows any AI model, script, or tool to interact with Kilonova via simple JSON endpoints.
 */
export function createHttpBridgeServer(
  clientOrOptions?: KilonovaClient | KilonovaClientOptions,
): http.Server {
  const baseClient =
    clientOrOptions instanceof KilonovaClient
      ? clientOrOptions
      : new KilonovaClient(clientOrOptions);

  const clientForRequest = (req: http.IncomingMessage): KilonovaClient => {
    const authHeader = req.headers["authorization"];
    const sessionHeader = req.headers["x-kilonova-session"];
    if (typeof sessionHeader === "string" && sessionHeader) {
      return new KilonovaClient({
        baseUrl: baseClient.baseUrl,
        userAgent: baseClient.userAgent,
        timeoutMs: baseClient.timeoutMs,
        sessionId: sessionHeader,
        disableAutoAuth: true,
      });
    }
    if (typeof authHeader === "string" && authHeader) {
      if (authHeader.startsWith("Bearer ")) {
        return new KilonovaClient({
          baseUrl: baseClient.baseUrl,
          userAgent: baseClient.userAgent,
          timeoutMs: baseClient.timeoutMs,
          bearerToken: authHeader.slice(7).trim(),
          disableAutoAuth: true,
        });
      }
      return new KilonovaClient({
        baseUrl: baseClient.baseUrl,
        userAgent: baseClient.userAgent,
        timeoutMs: baseClient.timeoutMs,
        sessionId: authHeader.trim(),
        disableAutoAuth: true,
      });
    }
    return baseClient;
  };

  return http.createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = parsedUrl.pathname.replace(/\/+$/, "") || "/";
    const client = clientForRequest(req);

    try {
      if (method === "GET" && pathname === "/health") {
        sendJson(res, 200, {
          ok: true,
          baseUrl: client.baseUrl,
          auth: client.getAuthState(),
        });
        return;
      }

      if (method === "GET" && pathname === "/whoami") {
        const user = await client.whoami();
        sendJson(res, 200, user);
        return;
      }

      if (method === "POST" && pathname === "/auth/login") {
        const body = (await readJsonBody(req)) as {
          username?: string;
          password?: string;
          persistent?: boolean;
        };
        if (!body.username || !body.password) {
          sendJson(res, 400, { error: "username and password are required" });
          return;
        }
        const sessionId = await client.login(
          body.username,
          body.password,
          body.persistent ?? true,
        );
        sendJson(res, 200, { sessionId });
        return;
      }

      if (method === "GET" && pathname === "/problems") {
        const q = parsedUrl.searchParams.get("q") ?? undefined;
        const lang = parsedUrl.searchParams.get("lang") ?? undefined;
        const limit = parsedUrl.searchParams.get("limit")
          ? Number(parsedUrl.searchParams.get("limit"))
          : 20;
        const offset = parsedUrl.searchParams.get("offset")
          ? Number(parsedUrl.searchParams.get("offset"))
          : 0;
        const result = await client.searchProblems({
          fuzzyName: q,
          lang,
          limit,
          offset,
        });
        sendJson(res, 200, result);
        return;
      }

      const problemMatch = pathname.match(/^\/problems\/(\d+)$/);
      if (method === "GET" && problemMatch) {
        const problemId = Number(problemMatch[1]);
        const problem = await client.getProblem(problemId);
        const includeStmt =
          parsedUrl.searchParams.get("include_statement") === "true";
        let statement = undefined;
        if (includeStmt) {
          statement = await client.getProblemStatementContent(problemId, {
            lang: parsedUrl.searchParams.get("lang") ?? undefined,
          });
        }
        sendJson(res, 200, {
          ...problem,
          io: getProblemIOInfo(problem),
          ...(statement ? { statement } : {}),
        });
        return;
      }

      const stmtMatch = pathname.match(/^\/problems\/(\d+)\/statement$/);
      if (method === "GET" && stmtMatch) {
        const problemId = Number(stmtMatch[1]);
        const content = await client.getProblemStatementContent(problemId, {
          lang: parsedUrl.searchParams.get("lang") ?? undefined,
          format: parsedUrl.searchParams.get("format") ?? undefined,
        });
        sendJson(res, 200, content);
        return;
      }

      const submitMatch = pathname.match(/^\/problems\/(\d+)\/submit$/);
      if (method === "POST" && submitMatch) {
        const problemId = Number(submitMatch[1]);
        const body = (await readJsonBody(req)) as {
          language?: string;
          code?: string;
          filename?: string;
          contest_id?: number;
          extra_code?: string;
          extra_filename?: string;
          wait?: boolean;
          timeout_seconds?: number;
        };
        if (!body.language || typeof body.code !== "string") {
          sendJson(res, 400, {
            error: "Both `language` and `code` (string) are required",
          });
          return;
        }
        const submissionId = await client.submit({
          problemId,
          language: body.language,
          code: body.code,
          filename: body.filename,
          contestId: body.contest_id,
          extraCode: body.extra_code,
          extraFilename: body.extra_filename,
        });
        if (body.wait) {
          const full = await client.waitForSubmission(submissionId, {
            timeoutMs: (body.timeout_seconds ?? 120) * 1000,
          });
          sendJson(res, 200, summarizeSubmission(full, client.baseUrl, false));
          return;
        }
        sendJson(res, 200, {
          submission_id: submissionId,
          url: `${client.baseUrl}/submissions/${submissionId}`,
        });
        return;
      }

      const subMatch = pathname.match(/^\/submissions\/(\d+)$/);
      if (method === "GET" && subMatch) {
        const subId = Number(subMatch[1]);
        const wait = parsedUrl.searchParams.get("wait") === "true";
        const includeCode =
          parsedUrl.searchParams.get("include_code") === "true";
        const sub = wait
          ? await client.waitForSubmission(subId)
          : await client.getSubmission(subId);
        sendJson(res, 200, summarizeSubmission(sub, client.baseUrl, includeCode));
        return;
      }

      if (method === "GET" && pathname === "/submissions") {
        const resSubs = await client.listSubmissions({
          problem_id: parsedUrl.searchParams.get("problem_id")
            ? Number(parsedUrl.searchParams.get("problem_id"))
            : undefined,
          username: parsedUrl.searchParams.get("username") ?? undefined,
          contest_id: parsedUrl.searchParams.get("contest_id")
            ? Number(parsedUrl.searchParams.get("contest_id"))
            : undefined,
          limit: parsedUrl.searchParams.get("limit")
            ? Number(parsedUrl.searchParams.get("limit"))
            : 20,
        });
        sendJson(res, 200, resSubs);
        return;
      }

      if (method === "GET" && pathname === "/contests") {
        const contests = await client.listContests({
          running: parsedUrl.searchParams.get("running") === "true" || undefined,
          future: parsedUrl.searchParams.get("future") === "true" || undefined,
          ended: parsedUrl.searchParams.get("ended") === "true" || undefined,
          type: parsedUrl.searchParams.get("type") ?? undefined,
          limit: parsedUrl.searchParams.get("limit")
            ? Number(parsedUrl.searchParams.get("limit"))
            : 20,
        });
        sendJson(res, 200, contests);
        return;
      }

      sendJson(res, 404, {
        error: "Route not found",
        routes: [
          "GET  /health",
          "GET  /whoami",
          "POST /auth/login",
          "GET  /problems?q=&lang=&limit=&offset=",
          "GET  /problems/:id?include_statement=true&lang=en",
          "GET  /problems/:id/statement?lang=en&format=md",
          "POST /problems/:id/submit",
          "GET  /submissions?problem_id=&username=&limit=",
          "GET  /submissions/:id?wait=true&include_code=false",
          "GET  /contests?running=true&future=true&ended=true",
        ],
      });
    } catch (err) {
      if (err instanceof KilonovaError) {
        sendJson(res, err.status >= 400 ? err.status : 502, {
          error: err.message,
          endpoint: err.endpoint,
          status: err.status,
        });
        return;
      }
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}

export async function startHttpBridgeServer(
  options: HttpBridgeOptions = {},
): Promise<{ server: http.Server; url: string }> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 3456;
  const server = createHttpBridgeServer(options);

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  return { server, url: `http://${host}:${actualPort}` };
}
