import fs from "node:fs/promises";
import path from "node:path";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { saveStoredCredentials } from "./auth-store.js";
import {
  KilonovaClient,
  KilonovaError,
  getProblemIOInfo,
} from "./client.js";
import { summarizeSubmission } from "./formatters.js";
import { detectLanguageFromFilename, normalizeLanguage } from "./languages.js";
import type { KilonovaClientOptions } from "./types.js";

function okJson(data: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

function failTool(err: unknown) {
  if (err instanceof KilonovaError) {
    const hint =
      err.status === 401
        ? "\nHint: Authenticate first via `kilonova auth login`, set KILONOVA_SESSION / KILONOVA_TOKEN env vars, or call kilonova_login."
        : "";
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: `Kilonova API error (${err.status}) on ${err.endpoint}: ${err.message}${hint}`,
        },
      ],
    };
  }
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: `Error: ${err instanceof Error ? err.message : String(err)}`,
      },
    ],
  };
}

export function createKilonovaMcpServer(
  clientOrOptions?: KilonovaClient | KilonovaClientOptions,
): McpServer {
  const client =
    clientOrOptions instanceof KilonovaClient
      ? clientOrOptions
      : new KilonovaClient(clientOrOptions);

  const server = new McpServer({
    name: "kilonova",
    version: "0.1.0",
  });

  // ==================== Auth Tools ====================

  server.registerTool(
    "kilonova_whoami",
    {
      title: "Check Kilonova Auth Status",
      description:
        "Check whether the Kilonova MCP server is authenticated and return the currently logged-in user profile.",
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const auth = client.getAuthState();
        if (!auth.authenticated) {
          return okJson({
            authenticated: false,
            method: "guest",
            baseUrl: client.baseUrl,
            hint: "Authenticate by running `kilonova auth login`, setting KILONOVA_SESSION or KILONOVA_TOKEN, or calling kilonova_login.",
          });
        }
        try {
          const user = await client.whoami();
          return okJson({
            authenticated: true,
            method: auth.method,
            baseUrl: client.baseUrl,
            user,
          });
        } catch (err) {
          if (auth.method === "oauth") {
            return okJson({
              authenticated: true,
              method: "oauth",
              baseUrl: client.baseUrl,
              note: "OAuth bearer tokens work on /api/v2 endpoints (submit, problems, contests) while /api/user/self requires a session token.",
            });
          }
          throw err;
        }
      } catch (err) {
        return failTool(err);
      }
    },
  );

  server.registerTool(
    "kilonova_login",
    {
      title: "Log in to Kilonova",
      description:
        "Authenticate with Kilonova using username/email and password (or provide a session_id directly). Optionally saves the session locally for reuse.",
      inputSchema: {
        username: z.string().optional().describe("Kilonova username or email"),
        password: z.string().optional().describe("Kilonova account password"),
        session_id: z
          .string()
          .optional()
          .describe("Existing Kilonova session ID (kn-sessionid) to use directly"),
        save: z
          .boolean()
          .optional()
          .default(true)
          .describe("Save credentials to ~/.config/kilonova-cli/credentials.json"),
      },
    },
    async ({ username, password, session_id, save }) => {
      try {
        let sid: string;
        if (session_id) {
          client.setAuth({ sessionId: session_id });
          sid = session_id;
        } else if (username && password) {
          sid = await client.login(username, password, true);
        } else {
          return {
            isError: true,
            content: [
              {
                type: "text" as const,
                text: "Provide either (username and password) or session_id.",
              },
            ],
          };
        }

        const user = await client.whoami();
        if (save) {
          saveStoredCredentials({
            baseUrl: client.baseUrl,
            sessionId: sid,
            username: user.name,
          });
        }
        return okJson({
          authenticated: true,
          user,
          saved: Boolean(save),
        });
      } catch (err) {
        return failTool(err);
      }
    },
  );

  // ==================== Problem Tools ====================

  server.registerTool(
    "kilonova_search_problems",
    {
      title: "Search Kilonova Problems",
      description:
        "Search or list competitive programming problems on Kilonova by name, fuzzy query, IDs, statement language, or tag IDs.",
      inputSchema: {
        query: z
          .string()
          .optional()
          .describe("Fuzzy problem name search string"),
        exact_name: z.string().optional().describe("Exact problem name filter"),
        ids: z.array(z.number().int()).optional().describe("Filter by problem IDs"),
        lang: z
          .enum(["ro", "en"])
          .optional()
          .describe("Filter by statement language ('ro' or 'en')"),
        tag_ids: z
          .array(z.number().int())
          .optional()
          .describe("Include problems having all of these tag IDs"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .default(15)
          .describe("Max results to return (1-50)"),
        offset: z.number().int().min(0).optional().default(0),
        ordering: z
          .string()
          .optional()
          .describe("Sort field (e.g. 'id', 'name', 'solved_by', 'published_at')"),
        descending: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async ({
      query,
      exact_name,
      ids,
      lang,
      tag_ids,
      limit,
      offset,
      ordering,
      descending,
    }) => {
      try {
        const res = await client.searchProblems({
          fuzzyName: query,
          name: exact_name,
          ids,
          lang,
          tags:
            tag_ids && tag_ids.length > 0
              ? [{ negate: false, tag_ids }]
              : undefined,
          limit,
          offset,
          ordering,
          descending,
        });
        return okJson({
          count: res.count,
          problems: (res.problems ?? []).map((p) => ({
            id: p.id,
            name: p.name,
            url: `${client.baseUrl}/problems/${p.id}`,
            task_type: p.task_type,
            time_limit_sec: p.time_limit,
            memory_limit_kib: p.memory_limit,
            solved_by: p.solved_by,
            attempted_by: p.attempted_by,
            max_score: p.max_score,
            tags: (p.tags ?? []).map((t) => ({ id: t.id, name: t.name })),
          })),
        });
      } catch (err) {
        return failTool(err);
      }
    },
  );

  server.registerTool(
    "kilonova_get_problem",
    {
      title: "Get Kilonova Problem Details & Statement",
      description:
        "Fetch full metadata for a Kilonova problem including I/O mode (CRITICAL: stdin/stdout vs <test_name>.in/.out file I/O), time/memory/source limits, allowed submission languages, tags, and (by default) the full statement markdown.",
      inputSchema: {
        problem_id: z.number().int().positive().describe("Kilonova problem ID"),
        include_statement: z
          .boolean()
          .optional()
          .default(true)
          .describe("Whether to also fetch and include the statement text"),
        statement_lang: z
          .enum(["en", "ro"])
          .optional()
          .describe("Preferred statement language ('en' or 'ro')"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ problem_id, include_statement, statement_lang }) => {
      try {
        const problem = await client.getProblem(problem_id);
        const io = getProblemIOInfo(problem);

        let statement: {
          language: string;
          format: string;
          permalink: string;
          text: string | null;
          note?: string;
        } | null = null;

        if (include_statement && (problem.statementVariants?.length ?? 0) > 0) {
          try {
            const content = await client.getProblemStatementContent(problem_id, {
              lang: statement_lang,
            });
            statement = {
              language: content.variant.language,
              format: content.variant.format,
              permalink: content.variant.permalink,
              text: content.text,
              ...(content.text === null
                ? {
                    note: `Statement is binary (${content.variant.format}). Fetch permalink or use kilonova_get_statement.`,
                  }
                : {}),
            };
          } catch (stmtErr) {
            statement = {
              language: statement_lang ?? "unknown",
              format: "error",
              permalink: "",
              text: null,
              note: `Could not fetch statement: ${stmtErr instanceof Error ? stmtErr.message : String(stmtErr)}`,
            };
          }
        }

        return okJson({
          id: problem.id,
          name: problem.name,
          url: `${client.baseUrl}/problems/${problem.id}`,
          io,
          task_type: problem.task_type,
          scoring_strategy: problem.scoring_strategy,
          limits: {
            time_limit_sec: problem.time_limit,
            memory_limit_kib: problem.memory_limit,
            memory_limit_mib: Number((problem.memory_limit / 1024).toFixed(2)),
            source_size_bytes: problem.source_size,
          },
          score_scale: problem.score_scale,
          default_points: problem.default_points,
          visible_tests: problem.visible_tests,
          source_credits: problem.source_credits,
          submit_languages: problem.submitLanguages ?? [],
          statement_variants: problem.statementVariants ?? [],
          tags: problem.tags ?? [],
          statement,
        });
      } catch (err) {
        return failTool(err);
      }
    },
  );

  server.registerTool(
    "kilonova_get_statement",
    {
      title: "Get Kilonova Problem Statement",
      description:
        "Fetch the raw statement text (Markdown/LaTeX) or base64 (PDF) for a Kilonova problem.",
      inputSchema: {
        problem_id: z.number().int().positive(),
        lang: z.enum(["en", "ro"]).optional(),
        format: z.enum(["md", "pdf", "tex"]).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ problem_id, lang, format }) => {
      try {
        const content = await client.getProblemStatementContent(problem_id, {
          lang,
          format,
        });
        return okJson(content);
      } catch (err) {
        return failTool(err);
      }
    },
  );

  server.registerTool(
    "kilonova_list_attachments",
    {
      title: "List Problem Attachments",
      description:
        "List attachments for a Kilonova problem (e.g., grader headers for interactive/communication problems, sample files, statement files).",
      inputSchema: {
        problem_id: z.number().int().positive(),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ problem_id }) => {
      try {
        const attachments = await client.getProblemAttachments(problem_id);
        return okJson({ problem_id, attachments });
      } catch (err) {
        return failTool(err);
      }
    },
  );

  server.registerTool(
    "kilonova_get_attachment",
    {
      title: "Get Problem Attachment Content",
      description:
        "Download a problem attachment by filename. Returns UTF-8 text for text files and base64 for binary files.",
      inputSchema: {
        problem_id: z.number().int().positive(),
        name: z.string().min(1).describe("Attachment filename"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ problem_id, name }) => {
      try {
        const att = await client.getProblemAttachmentByName(problem_id, name);
        const buf = Buffer.from(att.data, "base64");
        const isText =
          att.mime_type.startsWith("text/") ||
          att.mime_type.includes("json") ||
          att.mime_type.includes("xml") ||
          att.mime_type.includes("javascript") ||
          /\.(h|hpp|c|cpp|py|md|txt|in|out|csv|tex|pas|rs|java|kt|go)$/i.test(
            att.metadata.name,
          );
        return okJson({
          metadata: att.metadata,
          mime_type: att.mime_type,
          ...(isText
            ? { text: buf.toString("utf8") }
            : { base64: att.data }),
        });
      } catch (err) {
        return failTool(err);
      }
    },
  );

  // ==================== Submission Tools ====================

  server.registerTool(
    "kilonova_submit",
    {
      title: "Submit Solution to Kilonova",
      description:
        "Submit source code to a Kilonova problem and (by default) wait for grading to complete, returning the score, compiler output, subtask breakdown, and per-test verdicts. Provide either `code` (inline source string) or `file_path` (path on disk).",
      inputSchema: {
        problem_id: z.number().int().positive().describe("Target Kilonova problem ID"),
        language: z
          .string()
          .optional()
          .describe(
            "Kilonova language internal_name or alias (e.g. 'cpp20', 'cpp17', 'cpp23', 'python3', 'c', 'rust', 'java', 'golang', 'nodejs', 'pascal', 'ai'). Auto-detected from file_path if omitted.",
          ),
        code: z
          .string()
          .optional()
          .describe("Source code string to submit (mutually exclusive with file_path)"),
        file_path: z
          .string()
          .optional()
          .describe("Path to a local source file to submit"),
        filename: z
          .string()
          .optional()
          .describe("Optional filename override sent to Kilonova (e.g. 'Main.java')"),
        contest_id: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Optional contest ID when submitting during a contest"),
        extra_code: z
          .string()
          .optional()
          .describe("Optional extra code string (only allowed for AI task_type problems)"),
        extra_file_path: z
          .string()
          .optional()
          .describe("Optional local file path for extra_code (only for AI tasks)"),
        wait: z
          .boolean()
          .optional()
          .default(true)
          .describe("Wait and poll until grading finishes (recommended)"),
        timeout_seconds: z
          .number()
          .min(5)
          .max(300)
          .optional()
          .default(120)
          .describe("Maximum seconds to wait for grading when wait=true"),
      },
    },
    async ({
      problem_id,
      language,
      code,
      file_path,
      filename,
      contest_id,
      extra_code,
      extra_file_path,
      wait,
      timeout_seconds,
    }) => {
      try {
        if (!code && !file_path) {
          return {
            isError: true,
            content: [
              {
                type: "text" as const,
                text: "Either `code` or `file_path` must be provided.",
              },
            ],
          };
        }

        let codeBuf: string | Buffer;
        let resolvedFilename = filename;
        if (file_path) {
          codeBuf = await fs.readFile(file_path);
          if (!resolvedFilename) {
            resolvedFilename = path.basename(file_path);
          }
        } else {
          codeBuf = code!;
        }

        let resolvedLang = language
          ? normalizeLanguage(language)
          : file_path
            ? detectLanguageFromFilename(file_path)
            : undefined;
        if (!resolvedLang) {
          return {
            isError: true,
            content: [
              {
                type: "text" as const,
                text: "Could not determine language. Specify `language` (e.g. 'cpp20', 'python3', 'c', 'rust', 'java').",
              },
            ],
          };
        }

        let extraBuf: string | Buffer | undefined = extra_code;
        let extraFilename: string | undefined;
        if (extra_file_path) {
          extraBuf = await fs.readFile(extra_file_path);
          extraFilename = path.basename(extra_file_path);
        }

        const submissionId = await client.submit({
          problemId: problem_id,
          language: resolvedLang,
          code: codeBuf,
          filename: resolvedFilename,
          contestId: contest_id,
          extraCode: extraBuf,
          extraFilename,
        });

        if (!wait) {
          return okJson({
            submission_id: submissionId,
            url: `${client.baseUrl}/submissions/${submissionId}`,
            status: "submitted",
          });
        }

        const full = await client.waitForSubmission(submissionId, {
          timeoutMs: timeout_seconds * 1000,
        });
        return okJson(summarizeSubmission(full, client.baseUrl, false));
      } catch (err) {
        return failTool(err);
      }
    },
  );

  server.registerTool(
    "kilonova_get_submission",
    {
      title: "Get Submission Result",
      description:
        "Fetch detailed grading results for a Kilonova submission (score, compile errors, subtasks, per-test verdicts/time/memory, and optionally decoded source code).",
      inputSchema: {
        submission_id: z.number().int().positive(),
        wait: z
          .boolean()
          .optional()
          .default(false)
          .describe("If true, poll until grading finishes"),
        include_code: z
          .boolean()
          .optional()
          .default(false)
          .describe("Include decoded source code if visible"),
        timeout_seconds: z.number().min(5).max(300).optional().default(120),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ submission_id, wait, include_code, timeout_seconds }) => {
      try {
        const sub = wait
          ? await client.waitForSubmission(submission_id, {
              timeoutMs: timeout_seconds * 1000,
            })
          : await client.getSubmission(submission_id);
        return okJson(summarizeSubmission(sub, client.baseUrl, include_code));
      } catch (err) {
        return failTool(err);
      }
    },
  );

  server.registerTool(
    "kilonova_list_submissions",
    {
      title: "List Kilonova Submissions",
      description:
        "List submissions filtered by problem_id, username, contest_id, language, or status.",
      inputSchema: {
        problem_id: z.number().int().positive().optional(),
        username: z.string().optional(),
        user_id: z.number().int().positive().optional(),
        contest_id: z.number().int().positive().optional(),
        lang: z.string().optional(),
        status: z
          .enum(["creating", "waiting", "working", "finished", "reevaling"])
          .optional(),
        limit: z.number().int().min(1).max(50).optional().default(15),
        offset: z.number().int().min(0).optional().default(0),
      },
      annotations: { readOnlyHint: true },
    },
    async ({
      problem_id,
      username,
      user_id,
      contest_id,
      lang,
      status,
      limit,
      offset,
    }) => {
      try {
        const res = await client.listSubmissions({
          problem_id,
          username,
          user_id,
          contest_id,
          lang: lang ? normalizeLanguage(lang) : undefined,
          status,
          limit,
          offset,
        });
        return okJson({
          count: res.count,
          truncated: res.truncated_count,
          submissions: (res.submissions ?? []).map((s) => ({
            id: s.id,
            url: `${client.baseUrl}/submissions/${s.id}`,
            created_at: s.created_at,
            user: res.users?.[String(s.user_id)]?.name ?? s.user_id,
            problem_id: s.problem_id,
            problem_name: res.problems?.[String(s.problem_id)]?.name,
            language: s.language,
            status: s.status,
            score: s.score,
            score_scale: s.score_scale,
            compile_error: s.compile_error,
            max_time_sec: s.max_time,
            max_memory_kib: s.max_memory,
          })),
        });
      } catch (err) {
        return failTool(err);
      }
    },
  );

  server.registerTool(
    "kilonova_get_max_score",
    {
      title: "Get Best Score on Problem",
      description:
        "Get the authenticated user's maximum score and subtask breakdown for a Kilonova problem.",
      inputSchema: {
        problem_id: z.number().int().positive(),
        contest_id: z.number().int().positive().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ problem_id, contest_id }) => {
      try {
        const breakdown = await client.getProblemMaxScoreBreakdown(
          problem_id,
          contest_id,
        );
        return okJson(breakdown);
      } catch (err) {
        return failTool(err);
      }
    },
  );

  // ==================== Contest & Tag Tools ====================

  server.registerTool(
    "kilonova_list_contests",
    {
      title: "List Kilonova Contests",
      description:
        "List official or virtual contests on Kilonova (running, upcoming, or ended).",
      inputSchema: {
        type: z.enum(["official", "virtual"]).optional(),
        running: z.boolean().optional(),
        future: z.boolean().optional(),
        ended: z.boolean().optional(),
        limit: z.number().int().min(1).max(50).optional().default(15),
        offset: z.number().int().min(0).optional().default(0),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        const res = await client.listContests(args);
        return okJson(res);
      } catch (err) {
        return failTool(err);
      }
    },
  );

  server.registerTool(
    "kilonova_get_contest",
    {
      title: "Get Contest Details & Problems",
      description:
        "Fetch metadata and problem list for a Kilonova contest.",
      inputSchema: {
        contest_id: z.number().int().positive(),
        include_problems: z.boolean().optional().default(true),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ contest_id, include_problems }) => {
      try {
        const contest = await client.getContest(contest_id);
        let problems = null;
        if (include_problems) {
          try {
            problems = await client.getContestProblems(contest_id);
          } catch {
            problems = null;
          }
        }
        return okJson({ contest, problems });
      } catch (err) {
        return failTool(err);
      }
    },
  );

  server.registerTool(
    "kilonova_list_tags",
    {
      title: "List Kilonova Problem Tags",
      description:
        "List available problem tags on Kilonova (useful for filtering problems in kilonova_search_problems).",
      inputSchema: {
        type: z.string().optional().describe("Optional tag type filter"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ type }) => {
      try {
        const tags = await client.listTags(type);
        return okJson({ count: tags.length, tags });
      } catch (err) {
        return failTool(err);
      }
    },
  );

  // ==================== Resources ====================

  server.registerResource(
    "kilonova-problem",
    new ResourceTemplate("kilonova://problem/{problemId}", {
      list: undefined,
    }),
    {
      title: "Kilonova Problem",
      description: "Metadata, I/O rules, limits, and statement for a Kilonova problem",
      mimeType: "application/json",
    },
    async (uri, variables) => {
      const problemId = Number(variables.problemId);
      const problem = await client.getProblem(problemId);
      let statementText: string | null = null;
      try {
        const stmt = await client.getProblemStatementContent(problemId);
        statementText = stmt.text;
      } catch {
        statementText = null;
      }
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(
              {
                ...problem,
                io: getProblemIOInfo(problem),
                statementText,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  server.registerResource(
    "kilonova-submission",
    new ResourceTemplate("kilonova://submission/{submissionId}", {
      list: undefined,
    }),
    {
      title: "Kilonova Submission",
      description: "Detailed grading summary for a Kilonova submission",
      mimeType: "application/json",
    },
    async (uri, variables) => {
      const submissionId = Number(variables.submissionId);
      const sub = await client.getSubmission(submissionId);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(
              summarizeSubmission(sub, client.baseUrl, true),
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  // ==================== Prompts ====================

  server.registerPrompt(
    "solve-kilonova-problem",
    {
      title: "Solve a Kilonova Problem",
      description:
        "Structured workflow for an AI model to read, solve, test, and submit a Kilonova competitive programming problem.",
      argsSchema: {
        problem_id: z.string().describe("Kilonova problem ID"),
        language: z
          .string()
          .optional()
          .describe("Preferred programming language (e.g. cpp20, python3)"),
      },
    },
    ({ problem_id, language }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Solve Kilonova problem #${problem_id}${language ? ` using ${language}` : ""}.`,
              "",
              "Follow these steps:",
              `1. Call kilonova_get_problem(problem_id=${problem_id}, include_statement=true) to read the problem statement, limits, allowed languages, and especially the \`io\` field.`,
              "2. Pay strict attention to `io.mode`: many Romanian competitive programming problems require file I/O (`<test_name>.in` and `<test_name>.out`) instead of stdin/stdout!",
              "3. If the task is interactive/communication/AI or references helper files, call kilonova_list_attachments and kilonova_get_attachment.",
              "4. Design an optimal algorithm within the time and memory limits, implement it, and verify it locally on the sample test cases.",
              `5. Submit your solution with kilonova_submit(problem_id=${problem_id}, language=..., code=..., wait=true).`,
              "6. Inspect the verdict, score, compile output, and per-subtask/subtest feedback. If it does not achieve full score, diagnose and iterate.",
            ].join("\n"),
          },
        },
      ],
    }),
  );

  return server;
}

export async function startMcpStdioServer(
  options?: KilonovaClientOptions,
): Promise<void> {
  const server = createKilonovaMcpServer(options);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
