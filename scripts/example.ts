import type { ScriptContext } from "../mod.ts";

/**
 * Example script demonstrating how to use script context
 * Run with: deno task start example
 */
export default async function run(context: ScriptContext): Promise<void> {
  console.log("=== Example Script ===\n");

  console.log("Context Information:");
  console.log(`  Working Directory: ${context.cwd}`);
  console.log(`  Timestamp: ${context.timestamp.toISOString()}`);
  console.log(`  Arguments: ${context.args.slice(1).join(", ") || "(none)"}`);

  console.log("\nEnvironment Variables:");
  const envKeys = Object.keys(context.env).sort();
  console.log(`  Total: ${envKeys.length} variables`);

  if (context.args.includes("--show-env")) {
    console.log("\nShowing all environment variables:");
    envKeys.forEach((key) => {
      console.log(`  ${key}=${context.env[key]}`);
    });
  } else {
    console.log("  (use --show-env to display all)");
  }

  console.log("\n✓ Script completed successfully");
}
