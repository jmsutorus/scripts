/**
 * Main entry point for Deno scripts runner
 * Run with: deno task start [script-name]
 */

import { parseArgs } from "@std/cli/parse-args";

interface ScriptContext {
  args: string[];
  env: Record<string, string>;
  cwd: string;
  timestamp: Date;
}

async function createContext(): Promise<ScriptContext> {
  return {
    args: Deno.args,
    env: Object.fromEntries(Object.entries(Deno.env.toObject())),
    cwd: Deno.cwd(),
    timestamp: new Date(),
  };
}

async function runScript(scriptName: string, context: ScriptContext): Promise<void> {
  const scriptPath = `./scripts/${scriptName}.ts`;

  try {
    const script = await import(scriptPath);

    if (typeof script.default === "function") {
      await script.default(context);
    } else if (typeof script.run === "function") {
      await script.run(context);
    } else {
      console.error(`Script ${scriptName} does not export a default or run function`);
      Deno.exit(1);
    }
  } catch (error) {
    if (error instanceof Error) {
      console.error(`Error running script ${scriptName}:`, error.message);
    }
    Deno.exit(1);
  }
}

async function listScripts(): Promise<void> {
  console.log("\nAvailable scripts:");
  try {
    for await (const entry of Deno.readDir("./scripts")) {
      if (entry.isFile && entry.name.endsWith(".ts")) {
        console.log(`  - ${entry.name.replace(".ts", "")}`);
      }
    }
  } catch {
    console.log("  (no scripts found)");
  }
  console.log("");
}

async function main(): Promise<void> {
  const flags = parseArgs(Deno.args, {
    boolean: ["help", "list"],
    string: ["_"],
    alias: { h: "help", l: "list" },
  });

  if (flags.help) {
    console.log(`
Deno Scripts Runner

Usage:
  deno task start <script-name> [...args]
  deno task start --list
  deno task start --help

Options:
  -l, --list    List available scripts
  -h, --help    Show this help message

Examples:
  deno task start example
  deno task start process-data --input data.json
    `);
    return;
  }

  if (flags.list) {
    await listScripts();
    return;
  }

  const scriptName = flags._[0]?.toString();

  if (!scriptName) {
    console.error("Error: No script specified\n");
    console.log("Use --list to see available scripts or --help for usage");
    Deno.exit(1);
  }

  const context = await createContext();
  await runScript(scriptName, context);
}

if (import.meta.main) {
  main();
}

export type { ScriptContext };
