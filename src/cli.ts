#!/usr/bin/env node
import fs from "node:fs/promises";
import { realpathSync } from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import {
  clearStoredCredentials,
  getCredentialsPath,
  saveStoredCredentials,
} from "./auth-store.js";
import {
  KilonovaClient,
  KilonovaError,
  getProblemIOInfo,
} from "./client.js";
import {
  formatProblemText,
  formatSubmissionText,
  summarizeSubmission,
} from "./formatters.js";
import { startHttpBridgeServer } from "./http-server.js";
import {
  detectLanguageFromFilename,
  normalizeLanguage,
} from "./languages.js";
import { startMcpStdioServer } from "./mcp.js";

function promptLine(question: string, hidden = false): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stderr,
      terminal: Boolean(process.stdin.isTTY),
    });

    if (!hidden || !process.stdin.isTTY) {
      rl.question(question, (answer) => {
        rl.close();
        resolve(answer);
      });
      return;
    }

    process.stderr.write(question);
    const stdin = process.stdin;
    const prevRaw = stdin.isRaw;
    stdin.setRawMode?.(true);
    let value = "";
    const onData = (buf: Buffer) => {
      const ch = buf.toString("utf8");
      if (ch === "\r" || ch === "\n") {
        stdin.setRawMode?.(Boolean(prevRaw));
        stdin.removeListener("data", onData);
        process.stderr.write("\n");
        rl.close();
        resolve(value);
      } else if (ch === "\u0003") {
        stdin.setRawMode?.(Boolean(prevRaw));
        process.stderr.write("\n");
        process.exit(130);
      } else if (ch === "\u007f" || ch === "\b") {
        value = value.slice(0, -1);
      } else {
        value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

async function readStdin(): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function parsePositiveInt(raw: string, label: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`Invalid ${label}: "${raw}" (expected a positive integer)`);
  }
  return n;
}

export function buildCli(): Command {
  const program = new Command();

  program
    .name("kilonova")
    .description(
      "CLI, local JSON API server, and MCP server for Kilonova (kilonova.ro)",
    )
    .version("0.1.0")
    .option("--json", "Output machine-readable JSON", false)
    .option("--base-url <url>", "Kilonova instance base URL")
    .option("--session <id>", "Override Kilonova session ID")
    .option("--token <bearer>", "Override OAuth Bearer token");

  const getGlobalOpts = () =>
    program.opts<{
      json: boolean;
      baseUrl?: string;
      session?: string;
      token?: string;
    }>();

  const makeClient = () => {
    const opts = getGlobalOpts();
    return new KilonovaClient({
      baseUrl: opts.baseUrl,
      sessionId: opts.session,
      bearerToken: opts.token,
    });
  };

  const printOut = (data: unknown, textRenderer?: () => string) => {
    if (getGlobalOpts().json || !textRenderer) {
      console.log(JSON.stringify(data, null, 2));
    } else {
      console.log(textRenderer());
    }
  };

  // ==================== auth ====================

  const authCmd = program
    .command("auth")
    .description("Manage Kilonova authentication credentials");

  authCmd
    .command("login")
    .description(
      "Log in with username/password or save an existing session ID / OAuth token",
    )
    .option("-u, --username <username>", "Kilonova username or email")
    .option("-p, --password <password>", "Kilonova password")
    .option(
      "--session-id <sid>",
      "Save an existing kn-sessionid directly without calling /api/auth/login",
    )
    .option("--no-persistent", "Create a 24h session instead of 30-day session")
    .action(
      async (cmdOpts: {
        username?: string;
        password?: string;
        sessionId?: string;
        persistent: boolean;
      }) => {
        const client = makeClient();
        let sessionId = cmdOpts.sessionId;

        if (!sessionId) {
          const username =
            cmdOpts.username ??
            process.env.KILONOVA_USERNAME ??
            (await promptLine("Username or email: "));
          const password =
            cmdOpts.password ??
            process.env.KILONOVA_PASSWORD ??
            (await promptLine("Password: ", true));
          sessionId = await client.login(username, password, cmdOpts.persistent);
        } else {
          client.setAuth({ sessionId });
        }

        const user = await client.whoami();
        const savedPath = saveStoredCredentials({
          baseUrl: client.baseUrl,
          sessionId,
          username: user.name,
        });

        printOut(
          { authenticated: true, user, credentialsPath: savedPath },
          () =>
            `Logged in as ${user.name} (ID ${user.id}). Credentials saved to ${savedPath}`,
        );
      },
    );

  authCmd
    .command("status")
    .alias("whoami")
    .description("Show current authentication status and logged-in user")
    .action(async () => {
      const client = makeClient();
      const state = client.getAuthState();
      if (!state.authenticated) {
        printOut(
          {
            authenticated: false,
            method: "guest",
            credentialsPath: getCredentialsPath(),
          },
          () =>
            `Not logged in (guest mode). Run "kilonova auth login" or set KILONOVA_SESSION.`,
        );
        return;
      }
      const user = await client.whoami();
      printOut({ authenticated: true, method: state.method, user }, () =>
        `Authenticated (${state.method}) as ${user.name} (ID ${user.id}${user.display_name ? `, "${user.display_name}"` : ""})`,
      );
    });

  authCmd
    .command("extend")
    .description("Extend the active Kilonova session")
    .action(async () => {
      const client = makeClient();
      const expiresAt = await client.extendSession();
      printOut({ expiresAt }, () => `Session extended. New expiration: ${expiresAt}`);
    });

  authCmd
    .command("logout")
    .description("Remove locally saved Kilonova credentials")
    .action(() => {
      const removed = clearStoredCredentials();
      printOut(
        { removed, credentialsPath: getCredentialsPath() },
        () =>
          removed
            ? `Removed saved credentials at ${getCredentialsPath()}`
            : `No saved credentials found at ${getCredentialsPath()}`,
      );
    });

  // ==================== problem ====================

  const problemCmd = program
    .command("problem")
    .alias("pb")
    .description("Browse and inspect Kilonova problems");

  problemCmd
    .command("search [query]")
    .description("Search problems by name, language, or tags")
    .option("--exact <name>", "Exact problem name")
    .option("--lang <lang>", "Statement language filter (ro or en)")
    .option("--limit <n>", "Max results (1-50)", "20")
    .option("--offset <n>", "Pagination offset", "0")
    .option("--order <field>", "Ordering field (id, name, solved_by, published_at)")
    .option("--desc", "Sort descending", false)
    .action(
      async (
        query: string | undefined,
        cmdOpts: {
          exact?: string;
          lang?: string;
          limit: string;
          offset: string;
          order?: string;
          desc: boolean;
        },
      ) => {
        const client = makeClient();
        const res = await client.searchProblems({
          fuzzyName: query,
          name: cmdOpts.exact,
          lang: cmdOpts.lang,
          limit: Number(cmdOpts.limit),
          offset: Number(cmdOpts.offset),
          ordering: cmdOpts.order,
          descending: cmdOpts.desc || undefined,
        });
        printOut(res, () => {
          const list = res.problems ?? [];
          if (list.length === 0) return "No problems found.";
          const lines = [`Found ${res.count} problem(s) (showing ${list.length}):`];
          for (const p of list) {
            const score =
              p.max_score != null && Number(p.max_score) >= 0
                ? ` | best=${p.max_score}`
                : "";
            lines.push(
              `  #${String(p.id).padEnd(5)} ${p.name} (${p.time_limit}s, ${Math.round(p.memory_limit / 1024)} MiB, solved=${p.solved_by}${score})`,
            );
          }
          return lines.join("\n");
        });
      },
    );

  problemCmd
    .command("get <problemId>")
    .description("Get full problem metadata, I/O mode, limits, and allowed languages")
    .action(async (rawId: string) => {
      const id = parsePositiveInt(rawId, "problemId");
      const client = makeClient();
      const problem = await client.getProblem(id);
      printOut({ ...problem, io: getProblemIOInfo(problem) }, () =>
        formatProblemText(problem, client.baseUrl),
      );
    });

  problemCmd
    .command("statement <problemId>")
    .description("Fetch a problem's raw statement (Markdown by default)")
    .option("--lang <lang>", "Preferred statement language (en or ro)")
    .option("--format <fmt>", "Preferred statement format (md, tex, pdf)")
    .option("-o, --out <file>", "Write statement to a file instead of stdout")
    .action(
      async (
        rawId: string,
        cmdOpts: { lang?: string; format?: string; out?: string },
      ) => {
        const id = parsePositiveInt(rawId, "problemId");
        const client = makeClient();
        const content = await client.getProblemStatementContent(id, {
          lang: cmdOpts.lang,
          format: cmdOpts.format,
        });
        if (cmdOpts.out) {
          const buf =
            content.text !== null
              ? Buffer.from(content.text, "utf8")
              : Buffer.from(content.base64 ?? "", "base64");
          await fs.writeFile(cmdOpts.out, buf);
          printOut(
            { saved: cmdOpts.out, variant: content.variant, bytes: buf.length },
            () =>
              `Saved ${content.variant.language}.${content.variant.format} statement (${buf.length} bytes) to ${cmdOpts.out}`,
          );
          return;
        }
        printOut(content, () =>
          content.text !== null
            ? content.text
            : `Binary statement (${content.variant.format}) at ${content.variant.permalink}. Use --out <file> to save.`,
        );
      },
    );

  problemCmd
    .command("languages <problemId>")
    .description("List allowed submission languages for a problem")
    .action(async (rawId: string) => {
      const id = parsePositiveInt(rawId, "problemId");
      const client = makeClient();
      const langs = await client.getProblemLanguages(id);
      printOut(langs, () =>
        langs.map((l) => `${l.internal_name.padEnd(12)} ${l.printable_name}`).join("\n"),
      );
    });

  problemCmd
    .command("attachments <problemId>")
    .description("List attachments for a problem")
    .action(async (rawId: string) => {
      const id = parsePositiveInt(rawId, "problemId");
      const client = makeClient();
      const atts = await client.getProblemAttachments(id);
      printOut(atts, () => {
        if (atts.length === 0) return "No attachments.";
        return atts
          .map(
            (a) =>
              `#${String(a.id).padEnd(6)} ${a.name.padEnd(28)} ${a.data_size} bytes`,
          )
          .join("\n");
      });
    });

  problemCmd
    .command("attachment <problemId> <name>")
    .description("Download a specific problem attachment by name")
    .option("-o, --out <file>", "Write attachment to a local file")
    .action(async (rawId: string, name: string, cmdOpts: { out?: string }) => {
      const id = parsePositiveInt(rawId, "problemId");
      const client = makeClient();
      const att = await client.getProblemAttachmentByName(id, name);
      const buf = Buffer.from(att.data, "base64");
      if (cmdOpts.out) {
        await fs.writeFile(cmdOpts.out, buf);
        printOut(
          { saved: cmdOpts.out, bytes: buf.length, mime_type: att.mime_type },
          () => `Saved attachment "${name}" (${buf.length} bytes) to ${cmdOpts.out}`,
        );
        return;
      }
      printOut(att, () => buf.toString("utf8"));
    });

  // ==================== submit ====================

  program
    .command("submit <problemId> [file]")
    .description(
      "Submit a solution file (or '-' for stdin, or --code) to a Kilonova problem",
    )
    .option(
      "-l, --lang <language>",
      "Language internal_name or alias (e.g. cpp20, cpp17, python3, c, rust). Auto-detected from file extension.",
    )
    .option("-c, --contest <contestId>", "Contest ID when submitting in a contest")
    .option("--code <source>", "Inline source code string instead of a file")
    .option("--filename <name>", "Filename override sent to Kilonova")
    .option("--extra <file>", "Extra file for AI task_type problems")
    .option("--no-wait", "Return immediately with submission ID without polling")
    .option("--timeout <seconds>", "Grading poll timeout in seconds", "120")
    .action(
      async (
        rawProblemId: string,
        file: string | undefined,
        cmdOpts: {
          lang?: string;
          contest?: string;
          code?: string;
          filename?: string;
          extra?: string;
          wait: boolean;
          timeout: string;
        },
      ) => {
        const problemId = parsePositiveInt(rawProblemId, "problemId");
        const contestId = cmdOpts.contest
          ? parsePositiveInt(cmdOpts.contest, "contestId")
          : undefined;
        const client = makeClient();

        let codeBuf: Buffer;
        let filename = cmdOpts.filename;

        if (cmdOpts.code !== undefined) {
          codeBuf = Buffer.from(cmdOpts.code, "utf8");
        } else if (file === "-") {
          codeBuf = await readStdin();
        } else if (file) {
          codeBuf = await fs.readFile(file);
          if (!filename) filename = path.basename(file);
        } else {
          throw new Error(
            "Provide a source <file>, '-' for stdin, or --code <source>.",
          );
        }

        const language = cmdOpts.lang
          ? normalizeLanguage(cmdOpts.lang)
          : file && file !== "-"
            ? detectLanguageFromFilename(file)
            : undefined;
        if (!language) {
          throw new Error(
            "Could not auto-detect language. Please pass --lang <language> (e.g. cpp20, python3).",
          );
        }

        let extraCode: Buffer | undefined;
        let extraFilename: string | undefined;
        if (cmdOpts.extra) {
          extraCode = await fs.readFile(cmdOpts.extra);
          extraFilename = path.basename(cmdOpts.extra);
        }

        const submissionId = await client.submit({
          problemId,
          language,
          code: codeBuf,
          filename,
          contestId,
          extraCode,
          extraFilename,
        });

        if (!cmdOpts.wait) {
          const url = `${client.baseUrl}/submissions/${submissionId}`;
          printOut({ submission_id: submissionId, url }, () =>
            `Submitted! Submission #${submissionId}: ${url}`,
          );
          return;
        }

        if (!getGlobalOpts().json) {
          process.stderr.write(
            `Submitted #${submissionId} (${language}). Waiting for grading...\n`,
          );
        }

        const full = await client.waitForSubmission(submissionId, {
          timeoutMs: Number(cmdOpts.timeout) * 1000,
        });
        const summary = summarizeSubmission(full, client.baseUrl, false);
        printOut(summary, () => formatSubmissionText(summary));
      },
    );

  // ==================== submission ====================

  const subCmd = program
    .command("submission")
    .alias("sub")
    .description("Inspect and list Kilonova submissions");

  subCmd
    .command("get <submissionId>")
    .description("Get details and verdict for a submission")
    .option("--code", "Include decoded source code", false)
    .option("--wait", "Wait until grading finishes", false)
    .option("--timeout <seconds>", "Wait timeout in seconds", "120")
    .action(
      async (
        rawId: string,
        cmdOpts: { code: boolean; wait: boolean; timeout: string },
      ) => {
        const id = parsePositiveInt(rawId, "submissionId");
        const client = makeClient();
        const sub = cmdOpts.wait
          ? await client.waitForSubmission(id, {
              timeoutMs: Number(cmdOpts.timeout) * 1000,
            })
          : await client.getSubmission(id);
        const summary = summarizeSubmission(sub, client.baseUrl, cmdOpts.code);
        printOut(summary, () => formatSubmissionText(summary));
      },
    );

  subCmd
    .command("wait <submissionId>")
    .description("Poll a submission until grading finishes")
    .option("--timeout <seconds>", "Wait timeout in seconds", "120")
    .action(async (rawId: string, cmdOpts: { timeout: string }) => {
      const id = parsePositiveInt(rawId, "submissionId");
      const client = makeClient();
      const sub = await client.waitForSubmission(id, {
        timeoutMs: Number(cmdOpts.timeout) * 1000,
      });
      const summary = summarizeSubmission(sub, client.baseUrl, false);
      printOut(summary, () => formatSubmissionText(summary));
    });

  subCmd
    .command("list")
    .description("List submissions with optional filters")
    .option("--problem <id>", "Filter by problem ID")
    .option("--user <username>", "Filter by username")
    .option("--contest <id>", "Filter by contest ID")
    .option("--lang <lang>", "Filter by language")
    .option("--limit <n>", "Max results (1-50)", "20")
    .option("--offset <n>", "Pagination offset", "0")
    .action(
      async (cmdOpts: {
        problem?: string;
        user?: string;
        contest?: string;
        lang?: string;
        limit: string;
        offset: string;
      }) => {
        const client = makeClient();
        const res = await client.listSubmissions({
          problem_id: cmdOpts.problem
            ? parsePositiveInt(cmdOpts.problem, "problemId")
            : undefined,
          username: cmdOpts.user,
          contest_id: cmdOpts.contest
            ? parsePositiveInt(cmdOpts.contest, "contestId")
            : undefined,
          lang: cmdOpts.lang ? normalizeLanguage(cmdOpts.lang) : undefined,
          limit: Number(cmdOpts.limit),
          offset: Number(cmdOpts.offset),
        });
        printOut(res, () => {
          const list = res.submissions ?? [];
          if (list.length === 0) return "No submissions found.";
          const lines = [`Submissions (${res.count} total, showing ${list.length}):`];
          for (const s of list) {
            const uname = res.users?.[String(s.user_id)]?.name ?? `#${s.user_id}`;
            const pname = res.problems?.[String(s.problem_id)]?.name ?? `#${s.problem_id}`;
            lines.push(
              `  #${String(s.id).padEnd(8)} ${uname.padEnd(16)} pb=#${s.problem_id}(${pname}) ${s.language.padEnd(8)} ${s.status.padEnd(9)} score=${s.score}/${s.score_scale}`,
            );
          }
          return lines.join("\n");
        });
      },
    );

  // ==================== contest ====================

  const contestCmd = program
    .command("contest")
    .description("Browse Kilonova contests");

  contestCmd
    .command("list")
    .description("List contests")
    .option("--running", "Filter running contests")
    .option("--future", "Filter upcoming contests")
    .option("--ended", "Filter ended contests")
    .option("--type <type>", "Contest type (official or virtual)")
    .option("--limit <n>", "Max results (1-50)", "20")
    .action(
      async (cmdOpts: {
        running?: boolean;
        future?: boolean;
        ended?: boolean;
        type?: string;
        limit: string;
      }) => {
        const client = makeClient();
        const res = await client.listContests({
          running: cmdOpts.running,
          future: cmdOpts.future,
          ended: cmdOpts.ended,
          type: cmdOpts.type,
          limit: Number(cmdOpts.limit),
        });
        printOut(res, () => {
          const list = res.contests ?? [];
          if (list.length === 0) return "No contests found.";
          return list
            .map(
              (c) =>
                `#${String(c.id).padEnd(5)} ${c.name} [${c.type}] ${c.start_time} -> ${c.end_time}`,
            )
            .join("\n");
        });
      },
    );

  contestCmd
    .command("get <contestId>")
    .description("Get details for a contest")
    .action(async (rawId: string) => {
      const id = parsePositiveInt(rawId, "contestId");
      const client = makeClient();
      const contest = await client.getContest(id);
      printOut(contest);
    });

  contestCmd
    .command("problems <contestId>")
    .description("List problems in a contest")
    .action(async (rawId: string) => {
      const id = parsePositiveInt(rawId, "contestId");
      const client = makeClient();
      const problems = await client.getContestProblems(id);
      printOut(problems, () =>
        problems
          .map(
            (p) =>
              `#${String(p.id).padEnd(5)} ${p.name} (${p.console_input ? "stdio" : `${p.test_name}.in/.out`}, ${p.time_limit}s)`,
          )
          .join("\n"),
      );
    });

  contestCmd
    .command("register <contestId>")
    .description("Register for a public contest")
    .action(async (rawId: string) => {
      const id = parsePositiveInt(rawId, "contestId");
      const client = makeClient();
      const msg = await client.registerForContest(id);
      printOut({ message: msg }, () => msg);
    });

  // ==================== tags ====================

  program
    .command("tags")
    .description("List Kilonova problem tags")
    .option("--type <type>", "Optional tag type filter")
    .action(async (cmdOpts: { type?: string }) => {
      const client = makeClient();
      const tags = await client.listTags(cmdOpts.type);
      printOut(tags, () =>
        tags
          .map((t) => `#${String(t.id).padEnd(5)} [${t.type}] ${t.name}`)
          .join("\n"),
      );
    });

  // ==================== mcp ====================

  program
    .command("mcp")
    .description("Start the Kilonova MCP server over stdio for AI models")
    .action(async () => {
      const opts = getGlobalOpts();
      await startMcpStdioServer({
        baseUrl: opts.baseUrl,
        sessionId: opts.session,
        bearerToken: opts.token,
      });
    });

  // ==================== serve (local JSON REST API) ====================

  program
    .command("serve")
    .description("Start a local JSON REST HTTP API bridge for Kilonova")
    .option("--host <host>", "Bind host", "127.0.0.1")
    .option("-p, --port <port>", "Bind port", "3456")
    .action(async (cmdOpts: { host: string; port: string }) => {
      const opts = getGlobalOpts();
      const { url } = await startHttpBridgeServer({
        host: cmdOpts.host,
        port: Number(cmdOpts.port),
        baseUrl: opts.baseUrl,
        sessionId: opts.session,
        bearerToken: opts.token,
      });
      console.log(`Kilonova local HTTP API bridge listening at ${url}`);
    });

  return program;
}

async function main() {
  const program = buildCli();
  try {
    await program.parseAsync(process.argv);
  } catch (err) {
    if (err instanceof KilonovaError) {
      console.error(`Kilonova error (${err.status}) on ${err.endpoint}: ${err.message}`);
    } else {
      console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    }
    process.exit(1);
  }
}

let isDirectRun = false;
if (process.argv[1]) {
  try {
    isDirectRun =
      realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    isDirectRun = false;
  }
}

if (isDirectRun) {
  main();
}
