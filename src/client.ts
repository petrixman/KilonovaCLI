import {
  loadStoredCredentials,
  resolveEnvCredentials,
} from "./auth-store.js";
import {
  defaultFilenameForLanguage,
  normalizeLanguage,
} from "./languages.js";
import type {
  ApiContest,
  ApiLanguage,
  ApiProblem,
  Attachment,
  ContestFilter,
  ContestSearchResult,
  DecimalValue,
  FullAttachment,
  FullSubmission,
  KilonovaAuthConfig,
  KilonovaClientOptions,
  Problem,
  ProblemIOInfo,
  ProblemList,
  ProblemSearchFilter,
  ProblemSearchResult,
  RemainingSubmissionCounts,
  ScoreBreakdown,
  StatementContent,
  StatementVariant,
  SubmissionFilter,
  SubmissionsListResponse,
  SubmitOptions,
  Tag,
  UserBrief,
  WaitSubmissionOptions,
} from "./types.js";

export const DEFAULT_BASE_URL = "https://kilonova.ro";
export const DEFAULT_USER_AGENT = "KilonovaCLI/0.1.0";

export class KilonovaError extends Error {
  readonly status: number;
  readonly endpoint: string;
  readonly details?: unknown;

  constructor(
    message: string,
    status: number,
    endpoint: string,
    details?: unknown,
  ) {
    super(message);
    this.name = "KilonovaError";
    this.status = status;
    this.endpoint = endpoint;
    this.details = details;
  }
}

interface V1Envelope<T> {
  status: "success" | "error";
  data: T;
}

interface V2ErrorBody {
  title?: string;
  detail?: string;
  status?: number;
  errors?: Array<{ location?: string; message?: string; value?: unknown }>;
}

export function getProblemIOInfo(
  problem: Pick<ApiProblem, "console_input" | "test_name">,
): ProblemIOInfo {
  if (problem.console_input) {
    return {
      mode: "stdio",
      input: "stdin",
      output: "stdout",
      note: "Read from standard input (stdin) and write to standard output (stdout).",
    };
  }
  const base = problem.test_name || "problem";
  return {
    mode: "file",
    input: `${base}.in`,
    output: `${base}.out`,
    note: `File I/O required! Read from "${base}.in" and write to "${base}.out" (do NOT use stdin/stdout).`,
  };
}

export function decodeSubmissionCode(
  submission: Pick<FullSubmission, "code">,
): string | null {
  if (!submission.code) return null;
  try {
    return Buffer.from(submission.code, "base64").toString("utf8");
  } catch {
    return null;
  }
}

export function isSubmissionTerminal(status: string): boolean {
  return status === "finished";
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class KilonovaClient {
  readonly baseUrl: string;
  readonly userAgent: string;
  readonly timeoutMs: number;
  private sessionId?: string;
  private bearerToken?: string;

  constructor(options: KilonovaClientOptions = {}) {
    const envCreds = options.disableAutoAuth ? {} : resolveEnvCredentials();
    const diskCreds = options.disableAutoAuth
      ? null
      : loadStoredCredentials();

    const rawBase =
      options.baseUrl ??
      envCreds.baseUrl ??
      diskCreds?.baseUrl ??
      DEFAULT_BASE_URL;
    this.baseUrl = rawBase.replace(/\/+$/, "");
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.timeoutMs = options.timeoutMs ?? 30_000;

    if (options.bearerToken !== undefined || options.sessionId !== undefined) {
      this.bearerToken = options.bearerToken;
      this.sessionId = options.sessionId;
    } else if (envCreds.bearerToken || envCreds.sessionId) {
      this.bearerToken = envCreds.bearerToken;
      this.sessionId = envCreds.sessionId;
    } else if (diskCreds) {
      this.bearerToken = diskCreds.bearerToken;
      this.sessionId = diskCreds.sessionId;
    }
  }

  setAuth(auth: KilonovaAuthConfig): void {
    this.sessionId = auth.sessionId;
    this.bearerToken = auth.bearerToken;
  }

  getAuthState(): {
    authenticated: boolean;
    method: "oauth" | "session" | "guest";
  } {
    if (this.bearerToken) {
      return { authenticated: true, method: "oauth" };
    }
    if (this.sessionId) {
      return { authenticated: true, method: "session" };
    }
    return { authenticated: false, method: "guest" };
  }

  private buildHeaders(
    mode: "v1" | "v2" | "guest" | "asset",
    extra: Record<string, string> = {},
  ): Record<string, string> {
    const headers: Record<string, string> = {
      "User-Agent": this.userAgent,
      ...extra,
    };

    if (mode === "guest") {
      headers["Authorization"] = "guest";
      return headers;
    }

    if (mode === "asset") {
      if (this.sessionId) {
        headers["Cookie"] = `kn-sessionid=${this.sessionId}`;
      }
      return headers;
    }

    if (mode === "v2") {
      if (this.bearerToken) {
        headers["Authorization"] = `Bearer ${this.bearerToken}`;
      } else if (this.sessionId) {
        headers["Authorization"] = this.sessionId;
      } else {
        headers["Authorization"] = "guest";
      }
      return headers;
    }

    // v1 API only recognizes session IDs (not OAuth Bearer tokens)
    if (this.sessionId) {
      headers["Authorization"] = this.sessionId;
    } else {
      headers["Authorization"] = "guest";
    }
    return headers;
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw new KilonovaError(
          `Request timed out after ${this.timeoutMs}ms`,
          408,
          url,
        );
      }
      throw new KilonovaError(
        `Network error: ${err instanceof Error ? err.message : String(err)}`,
        0,
        url,
        err,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private async requestV1<T>(
    method: "GET" | "POST",
    endpoint: string,
    options?: {
      query?: Record<string, unknown>;
      jsonBody?: unknown;
      forceGuest?: boolean;
    },
  ): Promise<T> {
    let url = `${this.baseUrl}/api${endpoint}`;
    if (options?.query) {
      const params = new URLSearchParams();
      for (const [key, val] of Object.entries(options.query)) {
        if (val === undefined || val === null) continue;
        if (Array.isArray(val)) {
          for (const item of val) {
            params.append(key, String(item));
          }
        } else {
          params.set(key, String(val));
        }
      }
      const qs = params.toString();
      if (qs) url += `?${qs}`;
    }

    const extraHeaders: Record<string, string> = {
      Accept: "application/json",
    };
    let body: BodyInit | undefined;
    if (options?.jsonBody !== undefined) {
      extraHeaders["Content-Type"] = "application/json";
      body = JSON.stringify(options.jsonBody);
    }

    const res = await this.fetchWithTimeout(url, {
      method,
      headers: this.buildHeaders(
        options?.forceGuest ? "guest" : "v1",
        extraHeaders,
      ),
      body,
    });

    const text = await res.text();
    let parsed: V1Envelope<T> | null = null;
    try {
      parsed = JSON.parse(text) as V1Envelope<T>;
    } catch {
      // Non-JSON response
    }

    if (!res.ok || (parsed && parsed.status === "error")) {
      const msg =
        parsed && parsed.status === "error"
          ? typeof parsed.data === "string"
            ? parsed.data
            : JSON.stringify(parsed.data)
          : text.trim() || `HTTP ${res.status} ${res.statusText}`;
      throw new KilonovaError(msg, res.status, endpoint, parsed ?? text);
    }

    if (!parsed || typeof parsed !== "object" || !("data" in parsed)) {
      throw new KilonovaError(
        `Unexpected response format from /api${endpoint}`,
        res.status,
        endpoint,
        text,
      );
    }
    return parsed.data;
  }

  private async requestV2<T>(
    method: "GET" | "POST",
    endpoint: string,
    options?: {
      jsonBody?: unknown;
      formData?: FormData;
    },
  ): Promise<T> {
    const url = `${this.baseUrl}/api/v2${endpoint}`;
    const extraHeaders: Record<string, string> = {
      Accept: "application/json",
    };
    let body: BodyInit | undefined;
    if (options?.formData) {
      body = options.formData;
    } else if (options?.jsonBody !== undefined) {
      extraHeaders["Content-Type"] = "application/json";
      body = JSON.stringify(options.jsonBody);
    }

    const res = await this.fetchWithTimeout(url, {
      method,
      headers: this.buildHeaders("v2", extraHeaders),
      body,
    });

    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // Non-JSON
    }

    if (!res.ok) {
      const errBody = parsed as V2ErrorBody | null;
      let msg =
        errBody?.detail ||
        errBody?.title ||
        text.trim() ||
        `HTTP ${res.status} ${res.statusText}`;
      if (errBody?.errors && errBody.errors.length > 0) {
        const subErrors = errBody.errors
          .map((e) =>
            e.location ? `${e.location}: ${e.message}` : (e.message ?? ""),
          )
          .filter(Boolean)
          .join("; ");
        if (subErrors) msg = `${msg} (${subErrors})`;
      }
      throw new KilonovaError(msg, res.status, `/api/v2${endpoint}`, parsed ?? text);
    }

    return parsed as T;
  }

  // ==================== Auth ====================

  /**
   * Logs into Kilonova with username/email and password, returning the session ID
   * and setting it on this client instance.
   */
  async login(
    username: string,
    password: string,
    persistent = true,
  ): Promise<string> {
    const sessionId = await this.requestV1<string>("POST", "/auth/login", {
      forceGuest: true,
      jsonBody: {
        username,
        password,
        persistent,
      },
    });
    this.sessionId = sessionId;
    this.bearerToken = undefined;
    return sessionId;
  }

  /**
   * Extends the current session expiration and returns the new expiration timestamp.
   */
  async extendSession(): Promise<string> {
    return this.requestV1<string>("POST", "/auth/extendSession");
  }

  /**
   * Returns the currently authenticated user's brief profile.
   */
  async whoami(): Promise<UserBrief> {
    return this.requestV1<UserBrief>("GET", "/user/self/");
  }

  async getUserByName(username: string): Promise<UserBrief> {
    return this.requestV1<UserBrief>(
      "GET",
      `/user/byName/${encodeURIComponent(username)}/`,
    );
  }

  async getSolvedProblems(username?: string): Promise<Problem[]> {
    const endpoint = username
      ? `/user/byName/${encodeURIComponent(username)}/solvedProblems`
      : "/user/self/solvedProblems";
    return this.requestV1<Problem[]>("GET", endpoint);
  }

  // ==================== Problems ====================

  async searchProblems(
    filter: ProblemSearchFilter = {},
  ): Promise<ProblemSearchResult> {
    return this.requestV2<ProblemSearchResult>("POST", "/problems", {
      jsonBody: filter,
    });
  }

  async getProblem(problemId: number): Promise<ApiProblem> {
    return this.requestV2<ApiProblem>("GET", `/problems/${problemId}`);
  }

  async getProblemLanguages(problemId: number): Promise<ApiLanguage[]> {
    const langs = await this.requestV2<ApiLanguage[] | null>(
      "GET",
      `/problems/${problemId}/languages`,
    );
    return langs ?? [];
  }

  async getProblemStatements(problemId: number): Promise<StatementVariant[]> {
    const variants = await this.requestV2<StatementVariant[] | null>(
      "GET",
      `/problems/${problemId}/statements`,
    );
    return variants ?? [];
  }

  /**
   * Fetches a problem's statement content.
   * Prefers Markdown over PDF, and respects preferred language (e.g. "en" or "ro").
   */
  async getProblemStatementContent(
    problemId: number,
    options: { lang?: string; format?: string } = {},
  ): Promise<StatementContent> {
    const variants = await this.getProblemStatements(problemId);
    if (variants.length === 0) {
      throw new KilonovaError(
        `Problem ${problemId} has no available statement variants`,
        404,
        `/api/v2/problems/${problemId}/statements`,
      );
    }

    const chosen = selectStatementVariant(variants, options);
    const res = await this.fetchWithTimeout(chosen.permalink, {
      method: "GET",
      headers: this.buildHeaders("asset"),
    });

    if (res.ok) {
      const contentType =
        res.headers.get("content-type") ?? "application/octet-stream";
      const buf = Buffer.from(await res.arrayBuffer());
      if (chosen.format === "pdf" || contentType.includes("application/pdf")) {
        return {
          variant: chosen,
          contentType,
          text: null,
          base64: buf.toString("base64"),
        };
      }
      return {
        variant: chosen,
        contentType,
        text: buf.toString("utf8"),
      };
    }

    // Fallback: extract attachment filename from permalink and fetch via v1 API
    const match = chosen.permalink.match(/\/attachment\/([^/?#]+)/);
    if (match) {
      const attName = decodeURIComponent(match[1]);
      const full = await this.getProblemAttachmentByName(problemId, attName);
      const buf = Buffer.from(full.data, "base64");
      if (chosen.format === "pdf" || full.mime_type.includes("application/pdf")) {
        return {
          variant: chosen,
          contentType: full.mime_type,
          text: null,
          base64: full.data,
        };
      }
      return {
        variant: chosen,
        contentType: full.mime_type,
        text: buf.toString("utf8"),
      };
    }

    throw new KilonovaError(
      `Failed to fetch statement (${res.status} ${res.statusText})`,
      res.status,
      chosen.permalink,
    );
  }

  async getProblemAttachments(problemId: number): Promise<Attachment[]> {
    const res = await this.requestV1<Attachment[] | null>(
      "GET",
      `/problem/${problemId}/get/attachments`,
    );
    return res ?? [];
  }

  async getProblemAttachmentByName(
    problemId: number,
    attachmentName: string,
  ): Promise<FullAttachment> {
    return this.requestV1<FullAttachment>(
      "GET",
      `/problem/${problemId}/get/attachmentByName/${encodeURIComponent(attachmentName)}`,
    );
  }

  async getProblemAttachmentById(
    problemId: number,
    attachmentId: number,
  ): Promise<FullAttachment> {
    return this.requestV1<FullAttachment>(
      "GET",
      `/problem/${problemId}/get/attachment/${attachmentId}`,
    );
  }

  async getProblemMaxScore(problemId: number): Promise<DecimalValue> {
    return this.requestV1<DecimalValue>("GET", `/problem/${problemId}/maxScore`);
  }

  async getProblemMaxScoreBreakdown(
    problemId: number,
    contestId?: number,
  ): Promise<ScoreBreakdown> {
    return this.requestV1<ScoreBreakdown>(
      "GET",
      `/problem/${problemId}/maxScoreBreakdown`,
      contestId !== undefined ? { query: { contestID: contestId } } : undefined,
    );
  }

  // ==================== Submissions ====================

  /**
   * Submits source code to a Kilonova problem via /api/v2/problems/{problemID}/submit.
   * Returns the newly created submission ID.
   */
  async submit(options: SubmitOptions): Promise<number> {
    const lang = normalizeLanguage(options.language);
    const filename = options.filename || defaultFilenameForLanguage(lang);
    const codeBytes =
      typeof options.code === "string"
        ? Buffer.from(options.code, "utf8")
        : options.code;

    const form = new FormData();
    form.set("language", lang);
    form.set("contest_id", String(options.contestId ?? 0));
    form.set(
      "code",
      new Blob([new Uint8Array(codeBytes)], { type: "application/octet-stream" }),
      filename,
    );

    if (options.extraCode !== undefined) {
      const extraBytes =
        typeof options.extraCode === "string"
          ? Buffer.from(options.extraCode, "utf8")
          : options.extraCode;
      form.set(
        "extra_code",
        new Blob([new Uint8Array(extraBytes)], {
          type: "application/octet-stream",
        }),
        options.extraFilename || "extra.py",
      );
    }

    return this.requestV2<number>(
      "POST",
      `/problems/${options.problemId}/submit`,
      { formData: form },
    );
  }

  async getSubmission(submissionId: number): Promise<FullSubmission> {
    return this.requestV2<FullSubmission>("GET", `/submissions/${submissionId}`);
  }

  /**
   * Polls a submission until grading finishes (status === "finished") or timeout is reached.
   */
  async waitForSubmission(
    submissionId: number,
    options: WaitSubmissionOptions = {},
  ): Promise<FullSubmission> {
    const pollIntervalMs = options.pollIntervalMs ?? 1500;
    const timeoutMs = options.timeoutMs ?? 120_000;
    const deadline = Date.now() + timeoutMs;

    let last = await this.getSubmission(submissionId);
    options.onUpdate?.(last);

    while (!isSubmissionTerminal(last.status)) {
      if (Date.now() >= deadline) {
        return last;
      }
      await sleep(Math.min(pollIntervalMs, Math.max(100, deadline - Date.now())));
      last = await this.getSubmission(submissionId);
      options.onUpdate?.(last);
    }
    return last;
  }

  async submitAndWait(
    submitOptions: SubmitOptions,
    waitOptions?: WaitSubmissionOptions,
  ): Promise<{ submissionId: number; submission: FullSubmission }> {
    const submissionId = await this.submit(submitOptions);
    const submission = await this.waitForSubmission(submissionId, waitOptions);
    return { submissionId, submission };
  }

  async listSubmissions(
    filter: SubmissionFilter = {},
  ): Promise<SubmissionsListResponse> {
    return this.requestV1<SubmissionsListResponse>("GET", "/submissions/get", {
      query: filter as Record<string, unknown>,
    });
  }

  // ==================== Contests & Tags & Lists ====================

  async listContests(
    filter: ContestFilter = {},
  ): Promise<ContestSearchResult> {
    return this.requestV2<ContestSearchResult>("POST", "/contests", {
      jsonBody: filter,
    });
  }

  async getContest(contestId: number): Promise<ApiContest> {
    return this.requestV2<ApiContest>("GET", `/contests/${contestId}`);
  }

  async getContestProblems(contestId: number): Promise<Problem[]> {
    const pbs = await this.requestV1<Problem[] | null>(
      "GET",
      `/contest/${contestId}/problems`,
    );
    return pbs ?? [];
  }

  async getContestLeaderboard(
    contestId: number,
    options: { frozen?: boolean } = {},
  ): Promise<unknown> {
    return this.requestV1<unknown>("GET", `/contest/${contestId}/leaderboard`, {
      query: options.frozen !== undefined ? { frozen: options.frozen } : undefined,
    });
  }

  async getContestRemainingSubmissions(
    contestId: number,
  ): Promise<RemainingSubmissionCounts> {
    return this.requestV1<RemainingSubmissionCounts>(
      "GET",
      `/contest/${contestId}/problemRemainingCount`,
    );
  }

  async registerForContest(contestId: number): Promise<string> {
    return this.requestV1<string>("POST", `/contest/${contestId}/register`);
  }

  async checkContestRegistration(contestId: number): Promise<unknown> {
    return this.requestV1<unknown>(
      "GET",
      `/contest/${contestId}/checkRegistration`,
    );
  }

  async listTags(type?: string): Promise<Tag[]> {
    const res = await this.requestV1<Tag[] | null>(
      "GET",
      "/tags/",
      type ? { query: { type } } : undefined,
    );
    return res ?? [];
  }

  async listProblemLists(root = true): Promise<ProblemList[]> {
    const res = await this.requestV1<ProblemList[] | null>(
      "GET",
      "/problemList/filter",
      { query: { root } },
    );
    return res ?? [];
  }

  async getProblemList(listId: number): Promise<ProblemList> {
    return this.requestV1<ProblemList>("GET", `/problemList/${listId}/`);
  }
}

export function selectStatementVariant(
  variants: StatementVariant[],
  options: { lang?: string; format?: string } = {},
): StatementVariant {
  const scored = variants.map((v) => {
    let score = 0;
    if (options.lang) {
      if (v.language === options.lang) score += 100;
    } else {
      // Default preference: English if requested by global tools, else Romanian
      if (v.language === "en") score += 20;
      if (v.language === "ro") score += 15;
    }

    if (options.format) {
      if (v.format === options.format) score += 50;
    } else {
      if (v.format === "md") score += 40;
      else if (v.format === "tex") score += 20;
      else if (v.format === "pdf") score += 5;
    }

    // Prefer primary/non-llm statement variants over secondary ones
    if (!v.type) score += 10;
    else if (v.type === "llm") score += 2;

    return { v, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored[0].v;
}
