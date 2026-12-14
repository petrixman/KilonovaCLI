<p align="center">
  <img src="docs/icon.svg" alt="KilonovaCLI icon" width="112">
</p>

<h1 align="center">KilonovaCLI</h1>

<p align="center">
  CLI, MCP server, local JSON API, and TypeScript SDK for <a href="https://kilonova.ro">Kilonova</a> — so you and AI models can read problems and submit solutions from the terminal.
</p>

<p align="center">
  <img alt="Node.js 20+" src="https://img.shields.io/badge/Node.js-20%2B-339933?logo=node.js&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white">
  <img alt="MCP Server" src="https://img.shields.io/badge/MCP-Server-6366F1">
  <img alt="Kilonova API v2" src="https://img.shields.io/badge/Kilonova-API%20v2-38BDF8">
  <a href="LICENSE">
    <img alt="MIT License" src="https://img.shields.io/badge/License-MIT-blue.svg">
  </a>
</p>

**KilonovaCLI** talks directly to [Kilonova](https://kilonova.ro)'s `/api/v2` and `/api` backend. It lets you search problems, read Markdown statements, check whether a problem needs `stdin`/`stdout` or Romanian file I/O (`problem.in` / `problem.out`), submit code, and watch the verdict roll in — either from your terminal or directly from an AI model via **MCP**.

---

## Quick Start (2 minutes)

### 1. Install

Requires **Node.js 20+**.

```bash
git clone https://github.com/petrixman/KilonovaCLI.git
cd KilonovaCLI
npm install
npm run build
npm link
```

`npm link` puts the `kilonova` and `kilonova-mcp` commands on your `PATH` so you can run them from any folder.

> Prefer not to install globally? Replace `kilonova` in the commands below with `node /path/to/KilonovaCLI/dist/cli.js`.

### 2. Log in to Kilonova

```bash
kilonova auth login
```

Enter your Kilonova username (or email) and password. This saves a 30-day session token to `~/.config/kilonova-cli/credentials.json` (with `0600` permissions).

Check that it worked:

```bash
kilonova auth status
```

### 3. Read a problem and submit

```bash
# See time/memory limits, I/O mode (stdio vs .in/.out), and allowed languages
kilonova problem get 1

# Print the problem statement in Markdown
kilonova problem statement 1 --lang en

# Submit your file and wait for the verdict
kilonova submit 1 sol.cpp
```

Example output:

```text
Submitted #1234147 (cpp20). Waiting for grading...
Submission #1234147 (https://kilonova.ro/submissions/1234147)
Problem:  #1 - sum
Language: cpp20 | Status: finished
Score:    100 / 100
Runtime:  max 0.001s | max 512 KiB (0.5 MiB)
Tests (5/5 passed):
  # 1: Accepted | score=20 | 0.001s | 256 KiB
  # 2: Accepted | score=20 | 0.001s | 256 KiB
  # 3: Accepted | score=20 | 0.001s | 256 KiB
  # 4: Accepted | score=20 | 0.001s | 512 KiB
  # 5: Accepted | score=20 | 0.001s | 512 KiB
```

---

## CLI Guide

Every command supports `--json` for machine-readable output (put it before the subcommand, e.g. `kilonova --json submit 1 sol.cpp`).

### Submitting solutions

```bash
# Auto-detects language from file extension and waits for grading
kilonova submit <problemId> <file>

# Examples
kilonova submit 1 sol.cpp                        # .cpp -> cpp20
kilonova submit 1 sol.py                         # .py  -> python3
kilonova submit 1 sol.cpp --lang cpp17           # force C++17
kilonova submit 42 sol.cpp --contest 100         # submit inside a contest
kilonova submit 1 sol.cpp --no-wait              # return submission ID immediately
kilonova submit 1 --lang cpp20 --code 'int main(){}'   # inline source string
cat sol.cpp | kilonova submit 1 - --lang cpp20   # read code from stdin
kilonova submit 99 sub.csv --lang ai --extra train.py  # AI task with extra file
```

#### Auto-detected file extensions & language aliases

| Extension / Alias | Sent to Kilonova as |
| --- | --- |
| `.cpp`, `.cc`, `cpp`, `c++`, `c++20` | `cpp20` |
| `.cpp23`, `c++23` | `cpp23` |
| `.cpp17`, `c++17` | `cpp17` |
| `.cpp14`, `c++14` | `cpp14` |
| `.cpp11`, `c++11` | `cpp11` |
| `.c`, `gcc` | `c` |
| `.py`, `py`, `python` | `python3` |
| `.rs`, `rs` | `rust` |
| `.java` | `java` |
| `.kt`, `kt` | `kotlin` |
| `.go`, `go` | `golang` |
| `.js`, `js`, `node` | `nodejs` |
| `.pas`, `pas` | `pascal` |
| `.php` | `php` |
| `.jl`, `jl` | `julia` |
| `.lean`, `lean4` | `lean` |
| `.asm`, `asm` | `nasm` |
| `.ai`, `.csv` | `ai` |

To see the exact languages allowed for a specific problem:

```bash
kilonova problem languages 1
```

### Finding & reading problems

```bash
# Search problems by name
kilonova problem search sum --limit 10
kilonova problem search --lang en --order solved_by --desc

# Show limits, I/O mode (stdin/stdout vs file.in/file.out), tags, and languages
kilonova problem get 1

# Print raw statement markdown (or save to disk with -o)
kilonova problem statement 1
kilonova problem statement 1 --lang ro
kilonova problem statement 1 --lang ro --format pdf -o statement.pdf

# Inspect/download problem attachments (grader headers, sample files, etc.)
kilonova problem attachments 1
kilonova problem attachment 1 grader.h -o grader.h
```

### Checking submissions

```bash
# View verdict, score, compile errors, subtasks, and per-test details
kilonova submission get 1234147

# Include decoded source code (if visible to your account)
kilonova submission get 1234147 --code

# Wait for an in-progress submission to finish grading
kilonova submission wait 1234147

# List recent submissions with filters
kilonova submission list --problem 1 --limit 10
kilonova submission list --user your_username --limit 10
kilonova submission list --contest 100
```

### Contests & tags

```bash
kilonova contest list --running
kilonova contest list --future --type official
kilonova contest get 3693
kilonova contest problems 3693
kilonova contest register 3693
kilonova tags
```

### Authentication commands

```bash
kilonova auth login                                 # interactive prompt
kilonova auth login -u USER -p PASS                 # non-interactive
kilonova auth login --session-id <kn-sessionid>     # save browser cookie directly
kilonova auth status                                # check who is logged in
kilonova auth extend                                # extend 30-day session
kilonova auth logout                                # delete saved credentials
```

You can also skip `auth login` and pass environment variables instead:

| Variable | Purpose |
| --- | --- |
| `KILONOVA_SESSION` | Session ID (same as `kn-sessionid` cookie) |
| `KILONOVA_TOKEN` | OAuth2 Bearer token (for `/api/v2` endpoints) |
| `KILONOVA_BASE_URL` | Custom Kilonova instance (default: `https://kilonova.ro`) |
| `KILONOVA_CONFIG_PATH` | Custom credentials file path |

---

## Use with AI Models (MCP Server)

KilonovaCLI includes a built-in **Model Context Protocol (MCP)** server over `stdio`, so AI assistants (Claude Desktop, Claude Code, Cursor, Antigravity, Codex, etc.) can read statements, see exact Romanian file I/O requirements, submit code, and debug failed tests automatically.

### 1. Authenticate once (or pass `KILONOVA_SESSION` in env)

```bash
kilonova auth login
```

### 2. Add the MCP server to your AI client

If you ran `npm link`:

```json
{
  "mcpServers": {
    "kilonova": {
      "command": "kilonova-mcp"
    }
  }
}
```

Or without `npm link` (using the built file path directly):

```json
{
  "mcpServers": {
    "kilonova": {
      "command": "node",
      "args": ["/path/to/KilonovaCLI/dist/mcp-bin.js"],
      "env": {
        "KILONOVA_SESSION": "optional-if-already-logged-in-via-cli"
      }
    }
  }
}
```

### 3. Prompt your AI model

Once connected, you can simply ask:

> *"Use Kilonova MCP to fetch problem 1, check its I/O format and limits, solve it in C++20, and submit until it gets 100 points."*

Or invoke the built-in MCP prompt **`solve-kilonova-problem`** with `problem_id`.

### Available MCP Tools

| Tool | What it does |
| --- | --- |
| `kilonova_whoami` | Check auth status and current user |
| `kilonova_login` | Log in with username/password or `session_id` |
| `kilonova_search_problems` | Search problems by name, IDs, language, or tags |
| `kilonova_get_problem` | Fetch problem metadata, **I/O mode** (`stdin/stdout` vs `<name>.in/.out`), limits, allowed languages, and **full Markdown statement** in one call |
| `kilonova_get_statement` | Fetch a specific statement language/format |
| `kilonova_list_attachments` | List problem attachments (graders, headers, samples) |
| `kilonova_get_attachment` | Read or download an attachment |
| `kilonova_submit` | Submit inline `code` or `file_path`, wait for grading, and return score, compiler output, subtasks, and per-test verdicts |
| `kilonova_get_submission` | Get (or wait for) submission grading details |
| `kilonova_list_submissions` | Filter submissions by problem, user, contest, or language |
| `kilonova_get_max_score` | Get your best score and subtask breakdown on a problem |
| `kilonova_list_contests` | List running, upcoming, or ended contests |
| `kilonova_get_contest` | Get contest details and problem list |
| `kilonova_list_tags` | List available problem tags |

**MCP Resources:** `kilonova://problem/{problemId}`, `kilonova://submission/{submissionId}`

---

## Local JSON HTTP API

If you want to call Kilonova from Python, curl, or any agent without handling multipart file uploads yourself, start the local HTTP bridge (binds to `127.0.0.1` only):

```bash
kilonova serve --port 3456
```

Then call it with plain JSON:

```bash
# Get problem details + statement
curl "http://127.0.0.1:3456/problems/1?include_statement=true&lang=en"

# Submit code and wait for verdict
curl -X POST http://127.0.0.1:3456/problems/1/submit \
  -H "Content-Type: application/json" \
  -d '{
    "language": "cpp20",
    "code": "#include <iostream>\nint main(){long long a,b;std::cin>>a>>b;std::cout<<a+b<<\"\\n\";}\n",
    "wait": true
  }'
```

All routes:

* `GET  /health`
* `GET  /whoami`
* `POST /auth/login`
* `GET  /problems?q=sum&lang=en&limit=20`
* `GET  /problems/:id?include_statement=true&lang=en`
* `GET  /problems/:id/statement?lang=en&format=md`
* `POST /problems/:id/submit`
* `GET  /submissions?problem_id=1&username=...&limit=20`
* `GET  /submissions/:id?wait=true&include_code=false`
* `GET  /contests?running=true`

---

## TypeScript / Node.js SDK

```ts
import { KilonovaClient, getProblemIOInfo, summarizeSubmission } from "kilonova-cli";

const client = new KilonovaClient();
await client.login(process.env.KILONOVA_USERNAME!, process.env.KILONOVA_PASSWORD!);

const problem = await client.getProblem(1);
console.log(getProblemIOInfo(problem));
// { mode: "stdio", input: "stdin", output: "stdout", note: "..." }

const { submission } = await client.submitAndWait({
  problemId: 1,
  language: "cpp20",
  code: `#include <iostream>\nint main(){ long long a,b; std::cin>>a>>b; std::cout<<a+b<<"\\n"; }\n`,
});

console.log(summarizeSubmission(submission));
```

---

## Troubleshooting

### `kilonova: command not found`

Run `npm run build && npm link` inside the `KilonovaCLI` folder, or invoke it directly with `node dist/cli.js ...`.

### `401 Unauthorized` when submitting

You are not logged in or your session expired. Run `kilonova auth login` (or `kilonova auth status` to verify), or set `KILONOVA_SESSION`.

### Getting 0 points / Wrong Answer on a Romanian Olympiad problem

Check `kilonova problem get <id>` → **`I/O Mode`**. Many Romanian problems on Kilonova have `console_input: false` and require reading from `<test_name>.in` and writing to `<test_name>.out` instead of `stdin`/`stdout`.

### `Invalid language` error

Some problems restrict which languages can be submitted. Run `kilonova problem languages <problemId>` and pass one of the listed internal names with `--lang`.

---

## Development

```bash
npm install
npm run typecheck
npm test
```

### Project layout

```text
src/
  client.ts         Kilonova API v2 + v1 client, multipart submit, polling
  auth-store.ts     Local credentials storage (~/.config/kilonova-cli) & env resolution
  languages.ts      Language aliases, extension detection, default filenames
  formatters.ts     Human-readable text formatting & verdict translation
  cli.ts            `kilonova` CLI entry point (Commander)
  mcp.ts            MCP server (14 tools, 2 resource templates, 1 prompt)
  mcp-bin.ts        `kilonova-mcp` stdio entry point
  http-server.ts    Local 127.0.0.1 JSON HTTP API bridge
  types.ts          TypeScript types matching Kilonova's OpenAPI & Go structs
  index.ts          Public SDK exports
  test/
    kilonova.test.ts Unit & integration tests (mock server + in-memory MCP client)
docs/
  icon.svg          Project icon
```

## Privacy

Credentials are stored locally at `~/.config/kilonova-cli/credentials.json` (`0600`) and are only sent to `kilonova.ro` (or your configured `KILONOVA_BASE_URL`). The optional HTTP bridge binds to `127.0.0.1` by default.

## License

MIT — see [LICENSE](LICENSE).

KilonovaCLI is an independent community project and is not affiliated with or endorsed by Kilonova.
