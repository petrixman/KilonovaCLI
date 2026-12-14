import {
  decodeSubmissionCode,
  getProblemIOInfo,
  isSubmissionTerminal,
} from "./client.js";
import type {
  ApiProblem,
  FullSubmission,
  ProblemIOInfo,
} from "./types.js";

const VERDICT_LABELS: Record<string, string> = {
  "translate:success": "Accepted",
  "translate:wrong": "Wrong Answer",
  "translate:partial": "Partial Score",
  "translate:timeout": "Time Limit Exceeded",
  "translate:walltimeout": "Wall Time Limit Exceeded",
  "translate:memory_limit": "Memory Limit Exceeded",
  "translate:runtime_error": "Runtime Error",
  "translate:skipped": "Skipped",
  "translate:internal_error": "Internal Error",
};

export function humanizeVerdict(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (VERDICT_LABELS[trimmed]) return VERDICT_LABELS[trimmed];
  if (trimmed.startsWith("translate:")) {
    return trimmed
      .slice("translate:".length)
      .replace(/_/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return trimmed;
}

export interface SubmissionSummary {
  id: number;
  url: string;
  problemId: number;
  problemName?: string;
  author?: string;
  language: string;
  status: string;
  finished: boolean;
  score: number | string;
  scoreScale: number | string;
  compileError: boolean;
  compileMessage: string | null;
  icpcVerdict: string | null;
  maxTimeSec: number;
  maxMemoryKiB: number;
  maxMemoryMiB: number;
  tests: {
    total: number;
    passed: number;
    skipped: number;
    verdictCounts: Record<string, number>;
  };
  subtasks: Array<{
    visibleId: number;
    score: number | string;
    scoreScale: number | string | null;
    finalPercentage?: number | string | null;
    subtests: number[];
  }>;
  subtests: Array<{
    visibleId: number;
    verdict: string;
    score: number | string;
    timeSec: number;
    memoryKiB: number;
    done: boolean;
    skipped: boolean;
  }>;
  code?: string | null;
}

export function summarizeSubmission(
  sub: FullSubmission,
  baseUrl = "https://kilonova.ro",
  includeCode = false,
): SubmissionSummary {
  const subtests = sub.subtests ?? [];
  const subtasks = sub.subtasks ?? [];
  const verdictCounts: Record<string, number> = {};
  let passed = 0;
  let skipped = 0;

  for (const t of subtests) {
    if (t.skipped) skipped++;
    const verdict = humanizeVerdict(t.verdict) || (t.done ? "Unknown" : "Pending");
    verdictCounts[verdict] = (verdictCounts[verdict] ?? 0) + 1;
    const pct = Number(t.percentage);
    if (!Number.isNaN(pct) && pct >= 1) {
      passed++;
    } else if (verdict.toLowerCase() === "accepted" || verdict.toUpperCase() === "OK") {
      passed++;
    }
  }

  const summary: SubmissionSummary = {
    id: sub.id,
    url: `${baseUrl.replace(/\/+$/, "")}/submissions/${sub.id}`,
    problemId: sub.problem_id,
    problemName: sub.problem?.name,
    author: sub.author?.name,
    language: sub.language,
    status: sub.status,
    finished: isSubmissionTerminal(sub.status),
    score: sub.score,
    scoreScale: sub.score_scale,
    compileError: Boolean(sub.compile_error),
    compileMessage: sub.compile_message || null,
    icpcVerdict: sub.icpc_verdict,
    maxTimeSec: sub.max_time,
    maxMemoryKiB: sub.max_memory,
    maxMemoryMiB: Number((sub.max_memory / 1024).toFixed(2)),
    tests: {
      total: subtests.length,
      passed,
      skipped,
      verdictCounts,
    },
    subtasks: subtasks.map((st) => ({
      visibleId: st.visible_id,
      score: st.score,
      scoreScale: st.score_scale,
      finalPercentage: st.final_percentage ?? null,
      subtests: st.subtests ?? [],
    })),
    subtests: subtests.map((t) => ({
      visibleId: t.visible_id,
      verdict: humanizeVerdict(t.verdict),
      score: t.score,
      timeSec: t.time,
      memoryKiB: t.memory,
      done: t.done,
      skipped: t.skipped,
    })),
  };

  if (includeCode) {
    summary.code = decodeSubmissionCode(sub);
  }
  return summary;
}

export function formatProblemText(
  problem: ApiProblem,
  baseUrl = "https://kilonova.ro",
): string {
  const io: ProblemIOInfo = getProblemIOInfo(problem);
  const memMiB = (problem.memory_limit / 1024).toFixed(1);
  const langs = (problem.submitLanguages ?? [])
    .map((l) => `${l.internal_name} (${l.printable_name})`)
    .join(", ");
  const tags = (problem.tags ?? []).map((t) => t.name).join(", ");
  const variants = (problem.statementVariants ?? [])
    .map((v) => `${v.language}.${v.format}${v.type ? `[${v.type}]` : ""}`)
    .join(", ");

  const lines = [
    `Problem #${problem.id}: ${problem.name}`,
    `URL:         ${baseUrl.replace(/\/+$/, "")}/problems/${problem.id}`,
    `Task Type:   ${problem.task_type || "batch"} | Scoring: ${problem.scoring_strategy || "default"}`,
    `I/O Mode:    ${io.mode === "stdio" ? "stdin / stdout" : `FILES: ${io.input} -> ${io.output}`}`,
    `Limits:      Time ${problem.time_limit}s | Memory ${problem.memory_limit} KiB (${memMiB} MiB) | Source ${problem.source_size} B`,
    `Statements:  ${variants || "none"}`,
    `Languages:   ${langs || "none"}`,
  ];
  if (tags) lines.push(`Tags:        ${tags}`);
  if (problem.source_credits) lines.push(`Credits:     ${problem.source_credits}`);
  return lines.join("\n");
}

export function formatSubmissionText(summary: SubmissionSummary): string {
  const lines = [
    `Submission #${summary.id} (${summary.url})`,
    `Problem:  #${summary.problemId}${summary.problemName ? ` - ${summary.problemName}` : ""}`,
    `Language: ${summary.language} | Status: ${summary.status}`,
    `Score:    ${summary.score} / ${summary.scoreScale}${summary.icpcVerdict ? ` (ICPC: ${summary.icpcVerdict})` : ""}`,
    `Runtime:  max ${summary.maxTimeSec.toFixed(3)}s | max ${summary.maxMemoryKiB} KiB (${summary.maxMemoryMiB} MiB)`,
  ];

  if (summary.compileError) {
    lines.push("Compile Error: YES");
  }
  if (summary.compileMessage) {
    lines.push(`Compiler Output:\n${summary.compileMessage}`);
  }

  if (summary.subtasks.length > 0) {
    lines.push("Subtasks:");
    for (const st of summary.subtasks) {
      lines.push(
        `  Subtask #${st.visibleId}: score=${st.score}${st.scoreScale != null ? `/${st.scoreScale}` : ""} (tests: ${st.subtests.join(", ")})`,
      );
    }
  }

  if (summary.subtests.length > 0) {
    lines.push(
      `Tests (${summary.tests.passed}/${summary.tests.total} passed):`,
    );
    for (const t of summary.subtests) {
      const skipTag = t.skipped ? " [skipped]" : "";
      lines.push(
        `  #${String(t.visibleId).padStart(2, " ")}: ${t.verdict || "pending"}${skipTag} | score=${t.score} | ${t.timeSec.toFixed(3)}s | ${t.memoryKiB} KiB`,
      );
    }
  }

  if (summary.code) {
    lines.push(`\nSource Code:\n${summary.code}`);
  }

  return lines.join("\n");
}
