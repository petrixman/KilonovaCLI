export type DecimalValue = number | string;

export interface UserBrief {
  id: number;
  name: string;
  admin: boolean;
  proposer: boolean;
  display_name: string;
  generated: boolean;
}

export interface Tag {
  id: number;
  name: string;
  type: string;
}

export interface TagGroup {
  negate: boolean;
  tag_ids: number[] | null;
}

export interface ApiLanguage {
  internal_name: string;
  printable_name: string;
}

export interface StatementVariant {
  language: string;
  format: string;
  type: string;
  permalink: string;
  renderURL: string;
  lastUpdatedAt: string;
}

export type ScoringStrategy = "max_submission" | "sum_subtasks" | "acm-icpc" | "";
export type TaskType = "batch" | "communication" | "ai" | "";

export interface Problem {
  id: number;
  created_at: string;
  name: string;
  test_name: string;
  default_points: DecimalValue;
  visible: boolean;
  visible_tests: boolean;
  time_limit: number;
  /** Memory limit in KiB (KB). */
  memory_limit: number;
  /** Maximum source file size in bytes. */
  source_size: number;
  source_credits: string;
  score_scale: DecimalValue;
  /** True for stdin/stdout; false for <test_name>.in / <test_name>.out files. */
  console_input: boolean;
  score_precision: number;
  published_at: string | null;
  scoring_strategy: ScoringStrategy;
  task_type: TaskType;
  communication_processes?: number;
  review_requested_at?: string | null;
  review_requested_by?: number | null;
}

export interface ApiProblem {
  id: number;
  created_at: string;
  name: string;
  test_name: string;
  default_points: DecimalValue;
  visible: boolean;
  visible_tests: boolean;
  time_limit: number;
  /** Memory limit in KiB (KB). */
  memory_limit: number;
  /** Maximum source file size in bytes. */
  source_size: number;
  source_credits: string;
  score_scale: DecimalValue;
  /** True for stdin/stdout; false for <test_name>.in / <test_name>.out files. */
  console_input: boolean;
  score_precision: number;
  published_at: string | null;
  scoring_strategy: ScoringStrategy;
  task_type: TaskType;
  submitLanguages: ApiLanguage[] | null;
  statementVariants: StatementVariant[] | null;
  tags: Tag[] | null;
}

export interface FullSearchProblem {
  id: number;
  created_at: string;
  name: string;
  visible: boolean;
  visible_tests: boolean;
  time_limit: number;
  memory_limit: number;
  source_size: number;
  source_credits: string;
  published_at: string | null;
  task_type: TaskType;
  score_user_id: number | null;
  max_score: DecimalValue | null;
  is_editor: boolean;
  tags: Tag[] | null;
  solved_by: number;
  attempted_by: number;
  review_requested_at: string | null;
}

export interface ProblemSearchFilter {
  ids?: number[];
  name?: string;
  fuzzyName?: string;
  tags?: TagGroup[];
  lang?: "en" | "ro" | string;
  limit?: number;
  offset?: number;
  ordering?: string;
  descending?: boolean;
}

export interface ProblemSearchResult {
  problems: FullSearchProblem[] | null;
  count: number;
}

export interface Attachment {
  id: number;
  created_at: string;
  visible: boolean;
  private: boolean;
  exec: boolean;
  last_updated_at: string;
  last_updated_by: number | null;
  name: string;
  data_size: number;
}

export interface FullAttachment {
  metadata: Attachment;
  mime_type: string;
  /** Base64-encoded raw bytes returned by the API. */
  data: string;
}

export interface StatementContent {
  variant: StatementVariant;
  contentType: string;
  /** UTF-8 text for markdown/tex statements, or null for binary formats like PDF. */
  text: string | null;
  /** Base64 content for binary formats (e.g., PDF). */
  base64?: string;
}

export type SubmissionStatus =
  | ""
  | "creating"
  | "waiting"
  | "working"
  | "finished"
  | "reevaling";

export interface SubTest {
  id: number;
  created_at: string;
  done: boolean;
  skipped: boolean;
  verdict: string;
  time: number;
  /** Memory used in KiB. */
  memory: number;
  percentage: DecimalValue;
  test_id: number | null;
  submission_id: number;
  visible_id: number;
  score: DecimalValue;
}

export interface SubmissionSubTask {
  id: number;
  created_at: string;
  submission_id: number;
  user_id: number;
  subtask_id: number | null;
  problem_id: number;
  contest_id: number | null;
  visible_id: number;
  score: DecimalValue;
  final_percentage?: DecimalValue | null;
  score_scale: DecimalValue | null;
  score_precision: number;
  subtests: number[] | null;
}

export interface Submission {
  id: number;
  created_at: string;
  user_id: number;
  problem_id: number;
  language: string;
  code_size: number;
  status: SubmissionStatus;
  compile_error: boolean | null;
  compile_message?: string;
  contest_id: number | null;
  max_time: number;
  max_memory: number;
  score: DecimalValue;
  score_precision: number;
  score_scale: DecimalValue;
  compile_time: number | null;
  submission_type: string;
  icpc_verdict: string | null;
}

export interface FullSubmission extends Submission {
  author: UserBrief | null;
  problem: Problem | null;
  subtests: SubTest[] | null;
  subtasks: SubmissionSubTask[] | null;
  /** Base64-encoded source code when visible to the caller. */
  code: string;
  problem_editor: boolean;
}

export interface SubmissionsListResponse {
  submissions: Submission[] | null;
  count: number;
  truncated_count: boolean;
  users: Record<string, UserBrief>;
  problems: Record<string, Problem>;
}

export interface SubmissionFilter {
  id?: number;
  user_id?: number;
  username?: string;
  problem_id?: number;
  problem_list_id?: number;
  contest_id?: number;
  status?: SubmissionStatus;
  waiting?: boolean;
  lang?: string;
  compile_error?: boolean;
  from_authors?: boolean;
  limit?: number;
  offset?: number;
  ordering?: string;
  ascending?: boolean;
}

export interface SubmitOptions {
  problemId: number;
  language: string;
  code: string | Buffer;
  filename?: string;
  contestId?: number;
  extraCode?: string | Buffer;
  extraFilename?: string;
}

export interface WaitSubmissionOptions {
  pollIntervalMs?: number;
  timeoutMs?: number;
  onUpdate?: (submission: FullSubmission) => void;
}

export interface ScoreBreakdown {
  max_score: DecimalValue;
  problem: Problem;
  subtasks: SubmissionSubTask[];
  problem_editor: boolean;
  subtests: SubTest[];
}

export interface ApiContest {
  id: number;
  created_at: string;
  name: string;
  editors: UserBrief[] | null;
  testers: UserBrief[] | null;
  description: string;
  public_join: boolean;
  register_during_contest: boolean;
  hidden: boolean;
  public_leaderboard: boolean;
  leaderboard_style: string;
  leaderboard_freeze: string | null;
  icpc_submission_penalty: number;
  leaderboard_advanced_filter: boolean;
  submission_cooldown: number;
  question_cooldown: number;
  start_time: string;
  end_time: string;
  per_user_time: number;
  type: string;
  max_subs: number;
}

export interface ContestFilter {
  type?: "official" | "virtual" | string;
  future?: boolean;
  running?: boolean;
  ended?: boolean;
  limit?: number;
  offset?: number;
}

export interface ContestSearchResult {
  contests: ApiContest[] | null;
}

export interface RemainingSubmissionCounts {
  user_id: number;
  counts: Record<string, { limited: boolean; remaining: number }>;
}

export interface ProblemList {
  id: number;
  title: string;
  description: string;
  author_id: number;
  list: number[];
  sublists?: ProblemList[];
}

export interface KilonovaAuthConfig {
  /** Kilonova session ID (from /api/auth/login or browser kn-sessionid cookie). */
  sessionId?: string;
  /** OAuth2 Bearer access token (used on /api/v2). */
  bearerToken?: string;
}

export interface KilonovaClientOptions extends KilonovaAuthConfig {
  baseUrl?: string;
  userAgent?: string;
  timeoutMs?: number;
  /** If true, do not automatically read credentials from disk/env when not passed explicitly. */
  disableAutoAuth?: boolean;
}

export interface ProblemIOInfo {
  mode: "stdio" | "file";
  input: string;
  output: string;
  note: string;
}
