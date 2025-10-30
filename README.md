# scripts

Deno-based script runner with context management

## Setup

Ensure you have [Deno](https://deno.land/) installed:

```bash
# Windows (PowerShell)
irm https://deno.land/install.ps1 | iex

# macOS/Linux
curl -fsSL https://deno.land/install.sh | sh
```

## Usage

### Run a script

```bash
deno task start <script-name>
```

### List available scripts

```bash
deno task start --list
```

### Run example script

```bash
deno task start example
deno task start example --show-env
```

## Creating Scripts

Create a new TypeScript file in the `scripts/` directory:

```typescript
import type { ScriptContext } from "../mod.ts";

export default async function run(context: ScriptContext): Promise<void> {
  console.log("Hello from my script!");
  console.log("Arguments:", context.args.slice(1));
  console.log("Working directory:", context.cwd);
}
```

## Project Structure

```
.
├── deno.json          # Deno configuration and tasks
├── mod.ts             # Main entry point and script runner
├── scripts/           # Your executable scripts go here
├── utils/             # Shared utility functions
└── lib/               # Reusable library code
```

## Context

Each script receives a `ScriptContext` object with:

- `args`: Command-line arguments
- `env`: Environment variables
- `cwd`: Current working directory
- `timestamp`: Execution timestamp
