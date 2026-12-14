# Kilonova CLI, API & MCP Server

A TypeScript **API client**, **CLI**, **local JSON HTTP API bridge**, and **MCP (Model Context Protocol) server** for **[Kilonova](https://kilonova.ro)** (Romanian competitive programming platform), designed so AI models and developers can read problem statements, inspect I/O rules & limits, submit solutions, and poll grading verdicts end-to-end.

---

## Features

- **Full Kilonova v2 + v1 support**: Built directly against Kilonova's `/api/v2` OpenAPI layer and `/api` endpoints.
- **Romanian CP-aware I/O metadata**: Automatically highlights whether a problem uses `stdin`/`stdout` or file I/O (`<test_name>.in` / `<test_name>.out`) so AI models don't miss file I/O requirements.
- **Four ways to integrate**:
  1. **MCP Server (`kilonova-mcp` / `kilonova mcp`)** — plug directly into Claude Desktop, Claude Code, Cursor, Antigravity, Codex, etc.
  2. **CLI (`kilonova`)** — ergonomic terminal interface with `--json` output for scripting and agent tool calls.
  3. **Local JSON HTTP Bridge (`kilonova serve`)** — simple `127.0.0.1` JSON REST endpoints (no multipart form handling required).
  4. **TypeScript/ESM SDK (`kilonova-cli`)** — typed `KilonovaClient` class for Node.js apps and evaluation harnesses.

---

## Installation & Build

Requires Node.js >= 20.

```bash
npm install
npm run build
```

Optional global link so `kilonova` and `kilonova-mcp` are on your `PATH`:

```bash
npm link
```

---

## Authentication

Submitting solutions requires a Kilonova account. You can authenticate in any of three ways:

1. **CLI login (recommended — stores a 30-day session in `~/.config/kilonova-cli/credentials.json` with `0600` permissions):**
   ```bash
   kilonova auth login
   # or non-interactively:
   kilonova auth login --username your_user --password your_pass
   # or using an existing browser `kn-sessionid` cookie:
   kilonova auth login --session-id <your_kn_sessionid>
   ```
2. **Environment variables:**
   - `KILONOVA_SESSION` (or `KILONOVA_SESSION_ID` / `KILONOVA_API_KEY`) — Kilonova session ID
   - `KILONOVA_TOKEN` (or `KILONOVA_BEARER_TOKEN`) — Kilonova OAuth2 Bearer access token (`/api/v2`)
   - `KILONOVA_BASE_URL` — optional custom instance URL (defaults to `https://kilonova.ro`)
3. **Via MCP tool:** Call `kilonova_login` with `username` + `password` or `session_id`.

Verify auth status:
```bash
kilonova auth status
```

---

## 1. MCP Server (for AI Models)

Run over stdio via `kilonova-mcp` or `node /path/to/KilonovaCLI/dist/mcp-bin.js`.

### Example MCP Client Configuration

```json
{
  "mcpServers": {
    "kilonova": {
      "command": "node",
      "args": ["/path/to/KilonovaCLI/dist/mcp-bin.js"],
      "env": {
        "KILONOVA_SESSION": "optional-if-not-using-kilonova-auth-login"
      }
    }
  }
}
```

### Available MCP Tools

| Tool | Description |
| --- | --- |
| `kilonova_whoami` | Check auth status and logged-in user |
| `kilonova_login` | Authenticate with username/password or `session_id` |
| `kilonova_search_problems` | Search problems by fuzzy/exact name, IDs, language (`ro`/`en`), or tags |
| `kilonova_get_problem` | Get problem metadata, **I/O mode** (`stdin/stdout` vs `<test_name>.in/.out`), limits, allowed languages, tags, and statement markdown in one call |
| `kilonova_get_statement` | Fetch raw statement (Markdown/LaTeX text or PDF base64) |
| `kilonova_list_attachments` | List problem attachments (headers, graders, samples) |
| `kilonova_get_attachment` | Download an attachment by filename |
| `kilonova_submit` | Submit inline `code` or local `file_path`, auto-poll until judged, and return score, compiler output, subtasks, and per-test verdicts |
| `kilonova_get_submission` | Inspect (or wait on) a submission ID, optionally with decoded source code |
| `kilonova_list_submissions` | Filter submissions by problem, user, contest, language, or status |
| `kilonova_get_max_score` | Get your best score and subtask breakdown on a problem |
| `kilonova_list_contests` | List official/virtual contests (running, upcoming, ended) |
| `kilonova_get_contest` | Get contest metadata and problem list |
| `kilonova_list_tags` | List Kilonova problem tags |

### MCP Resources & Prompts

- Resources: `kilonova://problem/{problemId}`, `kilonova://submission/{submissionId}`
- Prompt: `solve-kilonova-problem` (guides an AI model through reading the statement, checking Romanian file I/O vs stdio, testing locally, submitting, and iterating on verdicts)

---

## 2. CLI Usage

Add `--json` to any command for structured JSON output.

```bash
# Search problems
kilonova problem search sum --limit 10

# Inspect problem metadata, limits, I/O mode, and allowed languages
kilonova problem get 1

# Print raw statement markdown (or save with -o)
kilonova problem statement 1 --lang en

# Submit a file and wait for the verdict (language auto-detected from extension)
kilonova submit 1 solution.cpp
kilonova submit 1 solution.py --lang python3
kilonova submit 1 --lang cpp20 --code '#include <iostream> ...'
cat solution.cpp | kilonova submit 1 - --lang cpp20

# Submit inside a contest without waiting
kilonova submit 42 solution.cpp --contest 100 --no-wait

# Check submission details or list recent submissions
kilonova submission get 1234147
kilonova submission list --problem 1 --limit 10

# Browse contests and tags
kilonova contest list --running
kilonova contest problems 3693
kilonova tags
```

---

## 3. Local JSON HTTP REST API Bridge

Start a local JSON server (binds to `127.0.0.1:3456` by default):

```bash
kilonova serve --port 3456
```

Endpoints:
- `GET  /health`
- `GET  /whoami`
- `POST /auth/login` — `{ "username": "...", "password": "..." }`
- `GET  /problems?q=sum&lang=en&limit=20`
- `GET  /problems/:id?include_statement=true&lang=en`
- `GET  /problems/:id/statement?lang=en&format=md`
- `POST /problems/:id/submit` — `{ "language": "cpp20", "code": "...", "wait": true }`
- `GET  /submissions?problem_id=1&username=...&limit=20`
- `GET  /submissions/:id?wait=true&include_code=false`
- `GET  /contests?running=true`

Per-request auth overrides are also supported via `Authorization: <session_id>`, `Authorization: Bearer <oauth_token>`, or `X-Kilonova-Session: <session_id>`.

---

## 4. Programmatic TypeScript/JS API

```ts
import { KilonovaClient, getProblemIOInfo, summarizeSubmission } from "kilonova-cli";

const client = new KilonovaClient();
await client.login(process.env.KILONOVA_USERNAME!, process.env.KILONOVA_PASSWORD!);

const problem = await client.getProblem(1);
console.log(getProblemIOInfo(problem));

const statement = await client.getProblemStatementContent(1, { lang: "en" });
console.log(statement.text);

const { submission } = await client.submitAndWait({
  problemId: 1,
  language: "cpp20",
  code: `#include <iostream>\nint main(){ long long a,b; std::cin>>a>>b; std::cout<<a+b<<"\\n"; }\n`,
});

console.log(summarizeSubmission(submission));
```

---

## Development & Tests

```bash
npm run typecheck
npm test
```
