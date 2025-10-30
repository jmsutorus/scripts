/**
 * Markdown File Processor
 * Processes markdown files to standardize front matter and clean content
 */

import { parseArgs } from "@std/cli/parse-args";
import { join, relative } from "@std/path";
import { walk } from "@std/fs";
import { parse as parseYaml, stringify as stringifyYaml } from "@std/yaml";

interface ProcessorOptions {
  folder: string;
  recursive: boolean;
  dryRun: boolean;
  backup: boolean;
  verbose: boolean;
}

interface ParsedMarkdown {
  filePath: string;
  hasFrontMatter: boolean;
  frontMatter: Record<string, unknown> | null;
  content: string;
  rawContent: string;
  parseError?: string;
}

interface ParseResult {
  success: number;
  failed: number;
  parsed: ParsedMarkdown[];
  errors: Array<{ file: string; error: string }>;
}

interface FrontMatterConfig {
  fieldMappings: Record<string, string>;
  requiredFields: Record<string, unknown>;
  fieldsToRemove: string[];
}

interface TransformedMarkdown extends ParsedMarkdown {
  transformedFrontMatter: Record<string, unknown> | null;
  wasTransformed: boolean;
}

interface TransformResult {
  success: number;
  failed: number;
  transformed: TransformedMarkdown[];
  stats: {
    fieldsRenamed: number;
    fieldsAdded: number;
    fieldsRemoved: number;
  };
}

interface ProcessedMarkdown extends TransformedMarkdown {
  transformedContent: string;
  contentStats: {
    colBlocksRemoved: number;
    blankLinesRemoved: number;
    originalLength: number;
    transformedLength: number;
  };
}

interface ContentTransformResult {
  success: number;
  processed: ProcessedMarkdown[];
  totalStats: {
    colBlocksRemoved: number;
    blankLinesRemoved: number;
  };
}

interface WriteResult {
  success: number;
  failed: number;
  written: Array<{
    filePath: string;
    backedUp: boolean;
    skipped: boolean;
    error?: string;
  }>;
}

interface RenameResult {
  success: number;
  failed: number;
  skipped: number;
  renamed: Array<{
    oldPath: string;
    newPath: string;
    error?: string;
  }>;
}

/**
 * Default Front Matter Configuration
 * Customize these values to match your specific needs
 */
const DEFAULT_CONFIG: FrontMatterConfig = {
  // Maps old field names to new standardized names
  fieldMappings: {
    "director": "creator",
    "author": "creator",
    "played": "completed",
    "read": "completed",
    "watched": "completed",
    "visited": "completed",
    "year": "released",
    "plot": "description",
    "categories": "genre"
  },

  // Fields that must exist with their default values
  requiredFields: {
    "category": '',
    "released": '',
    "poster": '',
    "completed": '',
    "rating": 0,
    "length": '',
    "genre": '',
    "tags": ''
  },

  // Fields to remove entirely
  fieldsToRemove: [
    "Progress_Bar",
  ],
};

/**
 * Phase 1: File Discovery
 * Recursively finds all .md files in the specified folder
 */
async function discoverMarkdownFiles(
  folderPath: string,
  recursive: boolean = true,
): Promise<string[]> {
  const markdownFiles: string[] = [];

  try {
    // Check if the folder exists
    const folderInfo = await Deno.stat(folderPath);
    if (!folderInfo.isDirectory) {
      throw new Error(`Path ${folderPath} is not a directory`);
    }

    // Walk through the directory
    const walkOptions = {
      maxDepth: recursive ? Infinity : 1,
      includeFiles: true,
      includeDirs: false,
      followSymlinks: false,
      exts: ["md"],
    };

    for await (const entry of walk(folderPath, walkOptions)) {
      if (entry.isFile && entry.path.endsWith(".md")) {
        markdownFiles.push(entry.path);
      }
    }

    // Sort files for consistent processing order
    markdownFiles.sort();
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      throw new Error(`Folder not found: ${folderPath}`);
    }
    throw error;
  }

  return markdownFiles;
}

/**
 * Phase 2: File Parsing
 * Parses a markdown file to extract front matter and content
 */
async function parseMarkdownFile(filePath: string): Promise<ParsedMarkdown> {
  const result: ParsedMarkdown = {
    filePath,
    hasFrontMatter: false,
    frontMatter: null,
    content: "",
    rawContent: "",
  };

  try {
    // Read the file content
    const rawContent = await Deno.readTextFile(filePath);
    result.rawContent = rawContent;

    // Check for front matter (starts with ---)
    const frontMatterRegex = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/;
    const match = rawContent.match(frontMatterRegex);

    if (match) {
      result.hasFrontMatter = true;
      const frontMatterText = match[1];
      result.content = match[2];

      try {
        // Parse YAML front matter
        const parsed = parseYaml(frontMatterText);
        result.frontMatter = parsed as Record<string, unknown>;
      } catch (yamlError) {
        result.parseError = `YAML parsing error: ${
          yamlError instanceof Error ? yamlError.message : String(yamlError)
        }`;
      }
    } else {
      // No front matter, entire content is body
      result.content = rawContent;
    }
  } catch (error) {
    result.parseError = `File read error: ${
      error instanceof Error ? error.message : String(error)
    }`;
  }

  return result;
}

/**
 * Parses multiple markdown files
 */
async function parseMarkdownFiles(
  files: string[],
  verbose: boolean = false,
): Promise<ParseResult> {
  const result: ParseResult = {
    success: 0,
    failed: 0,
    parsed: [],
    errors: [],
  };

  for (const file of files) {
    if (verbose) {
      console.log(`  Parsing: ${file}`);
    }

    const parsed = await parseMarkdownFile(file);
    result.parsed.push(parsed);

    if (parsed.parseError) {
      result.failed++;
      result.errors.push({ file, error: parsed.parseError });
    } else {
      result.success++;
    }
  }

  return result;
}

/**
 * Checks if a file path is in a specific subfolder
 */
function isInSubfolder(filePath: string, folderName: string): boolean {
  const pathParts = filePath.split(/[/\\]/);
  return pathParts.includes(folderName);
}

/**
 * Phase 3: Front Matter Transformation
 * Transforms front matter based on configuration
 */
function transformFrontMatter(
  frontMatter: Record<string, unknown> | null,
  config: FrontMatterConfig,
  filePath: string,
): {
  transformed: Record<string, unknown>;
  stats: { renamed: number; added: number; removed: number };
} {
  const stats = { renamed: 0, added: 0, removed: 0 };
  const transformed: Record<string, unknown> = {};

  // Start with empty object if no front matter
  const source = frontMatter || {};

  // Step 1: Apply field mappings (rename fields)
  for (const [oldName, newName] of Object.entries(config.fieldMappings)) {
    if (oldName in source) {
      transformed[newName] = source[oldName];
      if (oldName !== newName) {
        stats.renamed++;
      }
    }
  }

  // Step 2: Add any unmapped fields that aren't in fieldsToRemove
  for (const [key, value] of Object.entries(source)) {
    // Skip if already mapped or should be removed
    if (
      !Object.keys(config.fieldMappings).includes(key) &&
      !config.fieldsToRemove.includes(key)
    ) {
      transformed[key] = value;
    }
  }

  // Track removed fields
  for (const field of config.fieldsToRemove) {
    if (field in source) {
      stats.removed++;
    }
  }

  // Step 3: Add required fields if missing
  for (const [field, defaultValue] of Object.entries(config.requiredFields)) {
    if (!(field in transformed)) {
      transformed[field] = defaultValue;
      stats.added++;
    }
  }

  // Step 4: Apply folder-based category assignment
  // If file is in a "Books" subfolder, set category to "Books"
  if (isInSubfolder(filePath, "Books")) {
    if (!('category' in transformed) || transformed.category === '') {
      transformed.category = "Books";
      stats.added++;
    } else if (transformed.category !== "Books") {
      // Update existing category
      transformed.category = "Books";
    }
  }

  return { transformed, stats };
}

/**
 * Transforms parsed markdown files
 */
function transformMarkdownFiles(
  parsed: ParsedMarkdown[],
  config: FrontMatterConfig,
  verbose: boolean = false,
): TransformResult {
  const result: TransformResult = {
    success: 0,
    failed: 0,
    transformed: [],
    stats: {
      fieldsRenamed: 0,
      fieldsAdded: 0,
      fieldsRemoved: 0,
    },
  };

  for (const file of parsed) {
    if (verbose) {
      console.log(`  Transforming: ${file.filePath}`);
    }

    const transformedFile: TransformedMarkdown = {
      ...file,
      transformedFrontMatter: null,
      wasTransformed: false,
    };

    // Skip files that had parse errors
    if (file.parseError) {
      result.failed++;
      result.transformed.push(transformedFile);
      continue;
    }

    // Transform front matter
    const { transformed, stats } = transformFrontMatter(file.frontMatter, config, file.filePath);
    transformedFile.transformedFrontMatter = transformed;
    transformedFile.wasTransformed = true;

    // Update global stats
    result.stats.fieldsRenamed += stats.renamed;
    result.stats.fieldsAdded += stats.added;
    result.stats.fieldsRemoved += stats.removed;

    result.success++;
    result.transformed.push(transformedFile);
  }

  return result;
}

/**
 * Phase 4: Content Transformation
 * Removes ````col blocks from content
 */
function removeColBlocks(content: string): { transformed: string; blocksRemoved: number } {
  let blocksRemoved = 0;

  // Regex pattern to match ````col ... ```` blocks
  // This matches ````col followed by optional whitespace/newlines, content, and closing ````
  const colBlockRegex = /````col\s*\n[\s\S]*?\n````/g;

  const transformed = content.replace(colBlockRegex, () => {
    blocksRemoved++;
    return ""; // Remove the block entirely
  });

  return { transformed, blocksRemoved };
}

/**
 * Phase 4: Content Transformation
 * Removes ````col blocks from content
 */
function removeAdNoteBlocks(content: string): { transformed: string; blocksAdNoteRemoved: number } {
  let blocksAdNoteRemoved = 0;

  // Regex pattern to match ```ad-note ... ``` blocks
  // This matches ```ad-note followed by optional whitespace/newlines, content, and closing ```
  const colBlockRegex = /```ad-note\s*\n[\s\S]*?\n```/g;

  const transformed = content.replace(colBlockRegex, () => {
    blocksAdNoteRemoved++;
    return ""; // Remove the block entirely
  });

  // Regex pattern to match ```ad-question ... ``` blocks
  // This matches ```ad-question followed by optional whitespace/newlines, content, and closing ```
  const adQuestionBlockRegex = /```ad-question\s*\n[\s\S]*?\n```/g;

  const adQuestionTransformed = transformed.replace(adQuestionBlockRegex, () => {
    blocksAdNoteRemoved++;
    return ""; // Remove the block entirely
  });

  return { transformed: adQuestionTransformed, blocksAdNoteRemoved };
}

/**
 * Cleans up excessive blank lines (more than 2 consecutive blank lines)
 */
function cleanupBlankLines(content: string): { cleaned: string; linesRemoved: number } {
  const originalLines = content.split("\n");
  const cleanedLines: string[] = [];
  let consecutiveBlankLines = 0;
  let linesRemoved = 0;

  for (const line of originalLines) {
    const isBlank = line.trim() === "";

    if (isBlank) {
      consecutiveBlankLines++;
      // Allow up to 2 consecutive blank lines
      if (consecutiveBlankLines <= 2) {
        cleanedLines.push(line);
      } else {
        linesRemoved++;
      }
    } else {
      consecutiveBlankLines = 0;
      cleanedLines.push(line);
    }
  }

  return { cleaned: cleanedLines.join("\n"), linesRemoved };
}

/**
 * Transforms content for all files
 */
function transformContent(
  transformed: TransformedMarkdown[],
  verbose: boolean = false,
): ContentTransformResult {
  const result: ContentTransformResult = {
    success: 0,
    processed: [],
    totalStats: {
      colBlocksRemoved: 0,
      blankLinesRemoved: 0,
    },
  };

  for (const file of transformed) {
    if (verbose) {
      console.log(`  Processing content: ${file.filePath}`);
    }

    const originalContent = file.content;
    const originalLength = originalContent.length;

    // Step 1: Remove ````col blocks
    const { transformed: afterColRemoval, blocksRemoved } = removeColBlocks(originalContent);

    // Step 2: Clean up excessive blank lines
    const { cleaned: finalContent, linesRemoved } = cleanupBlankLines(afterColRemoval);

    const processedFile: ProcessedMarkdown = {
      ...file,
      transformedContent: finalContent,
      contentStats: {
        colBlocksRemoved: blocksRemoved,
        blankLinesRemoved: linesRemoved,
        originalLength,
        transformedLength: finalContent.length,
      },
    };

    result.processed.push(processedFile);
    result.success++;

    // Update totals
    result.totalStats.colBlocksRemoved += blocksRemoved;
    result.totalStats.blankLinesRemoved += linesRemoved;

    // ------------------------------------

    const updatedContent: string = finalContent;

    // ------------------------------------

    // Step 1: Remove ````ad-note blocks
    const { transformed: afterAdNoteRemoval, blocksAdNoteRemoved } = removeAdNoteBlocks(updatedContent);

    // Step 2: Clean up excessive blank lines
    const { cleaned: finalUpdatedContent, linesRemoved: linesAdNoteRemoved } = cleanupBlankLines(afterAdNoteRemoval);

    const updatedProcessedFile: ProcessedMarkdown = {
      ...file,
      transformedContent: finalUpdatedContent,
      contentStats: {
        colBlocksRemoved: blocksAdNoteRemoved,
        blankLinesRemoved: linesAdNoteRemoved,
        originalLength,
        transformedLength: finalUpdatedContent.length,
      },
    };

    result.processed.push(updatedProcessedFile);
    result.success++;

    // Update totals
    result.totalStats.colBlocksRemoved += blocksAdNoteRemoved;
    result.totalStats.blankLinesRemoved += linesAdNoteRemoved;
  }

  return result;
}

/**
 * Phase 5: File Writing
 * Combines front matter and content into final markdown format
 */
function combineMarkdown(
  frontMatter: Record<string, unknown> | null,
  content: string,
): string {
  if (!frontMatter || Object.keys(frontMatter).length === 0) {
    // No front matter, return content only
    return content;
  }

  // Serialize front matter to YAML
  const yamlContent = stringifyYaml(frontMatter, {
    lineWidth: -1, // Don't wrap lines
    skipInvalid: true,
  }).trim();

  // Combine with front matter delimiters
  return `---\n${yamlContent}\n---\n${content}`;
}

/**
 * Creates a backup of a file
 */
async function createBackup(filePath: string): Promise<void> {
  const backupPath = `${filePath}.bak`;
  await Deno.copyFile(filePath, backupPath);
}

/**
 * Writes processed markdown files to disk
 */
async function writeFiles(
  processed: ProcessedMarkdown[],
  options: { dryRun: boolean; backup: boolean; verbose: boolean },
): Promise<WriteResult> {
  const result: WriteResult = {
    success: 0,
    failed: 0,
    written: [],
  };

  for (const file of processed) {
    const fileResult = {
      filePath: file.filePath,
      backedUp: false,
      skipped: false,
      error: undefined as string | undefined,
    };

    try {
      // Skip files that had parse errors
      if (file.parseError) {
        fileResult.skipped = true;
        fileResult.error = "Skipped due to parse error";
        result.written.push(fileResult);
        continue;
      }

      // Combine transformed front matter and content
      const finalContent = combineMarkdown(
        file.transformedFrontMatter,
        file.transformedContent,
      );

      // Check if content actually changed
      const contentChanged = finalContent !== file.rawContent;

      if (!contentChanged) {
        if (options.verbose) {
          console.log(`  ⊘ ${file.filePath} (no changes)`);
        }
        fileResult.skipped = true;
        result.written.push(fileResult);
        continue;
      }

      // Dry run mode - don't actually write
      if (options.dryRun) {
        if (options.verbose) {
          console.log(`  ⊙ ${file.filePath} (would be written - dry run)`);
        }
        fileResult.skipped = true;
        result.written.push(fileResult);
        result.success++;
        continue;
      }

      // Create backup if requested
      if (options.backup) {
        await createBackup(file.filePath);
        fileResult.backedUp = true;
      }

      // Write the file
      await Deno.writeTextFile(file.filePath, finalContent);

      if (options.verbose) {
        console.log(`  ✓ ${file.filePath} (written${fileResult.backedUp ? ", backup created" : ""})`);
      }

      result.success++;
      result.written.push(fileResult);
    } catch (error) {
      fileResult.error = error instanceof Error ? error.message : String(error);
      result.failed++;
      result.written.push(fileResult);

      if (options.verbose) {
        console.log(`  ✗ ${file.filePath} (error: ${fileResult.error})`);
      }
    }
  }

  return result;
}

/**
 * Displays the list of discovered files
 */
function displayDiscoveredFiles(files: string[], basePath: string, verbose: boolean): void {
  console.log(`\n📁 Discovered ${files.length} markdown file(s):`);

  if (files.length === 0) {
    console.log("  (no markdown files found)");
    return;
  }

  console.log("");
  for (const file of files) {
    if (verbose) {
      // Show full path in verbose mode
      console.log(`  ✓ ${file}`);
    } else {
      // Show relative path for cleaner output
      const relativePath = relative(basePath, file);
      console.log(`  ✓ ${relativePath}`);
    }
  }
  console.log("");
}

/**
 * Displays parsing results
 */
function displayParseResults(
  parseResult: ParseResult,
  basePath: string,
  verbose: boolean,
): void {
  console.log(`\n📄 Parsing Results:`);
  console.log(`  ✓ Successfully parsed: ${parseResult.success} file(s)`);
  console.log(`  ✗ Failed to parse: ${parseResult.failed} file(s)`);

  if (verbose || parseResult.failed > 0) {
    console.log("");
    for (const parsed of parseResult.parsed) {
      const relativePath = relative(basePath, parsed.filePath);

      if (parsed.parseError) {
        console.log(`  ✗ ${relativePath}`);
        console.log(`    Error: ${parsed.parseError}`);
      } else {
        console.log(`  ✓ ${relativePath}`);
        console.log(`    Front matter: ${parsed.hasFrontMatter ? "Yes" : "No"}`);

        if (parsed.hasFrontMatter && parsed.frontMatter && verbose) {
          const fieldCount = Object.keys(parsed.frontMatter).length;
          console.log(`    Fields: ${fieldCount}`);
          for (const [key, value] of Object.entries(parsed.frontMatter)) {
            const displayValue = typeof value === "string"
              ? value.length > 50 ? `${value.substring(0, 50)}...` : value
              : JSON.stringify(value);
            console.log(`      - ${key}: ${displayValue}`);
          }
        }

        if (verbose) {
          const contentLength = parsed.content.length;
          const contentLines = parsed.content.split("\n").length;
          console.log(`    Content: ${contentLength} characters, ${contentLines} lines`);
        }
      }
      console.log("");
    }
  }

  // Display errors summary
  if (parseResult.errors.length > 0 && !verbose) {
    console.log("\nErrors:");
    for (const error of parseResult.errors) {
      const relativePath = relative(basePath, error.file);
      console.log(`  ✗ ${relativePath}: ${error.error}`);
    }
    console.log("");
  }
}

/**
 * Displays transformation results
 */
function displayTransformResults(
  transformResult: TransformResult,
  basePath: string,
  verbose: boolean,
): void {
  console.log(`\n🔧 Transformation Results:`);
  console.log(`  ✓ Successfully transformed: ${transformResult.success} file(s)`);
  console.log(`  ✗ Skipped (errors): ${transformResult.failed} file(s)`);
  console.log(`\n  📊 Statistics:`);
  console.log(`     Fields renamed: ${transformResult.stats.fieldsRenamed}`);
  console.log(`     Fields added: ${transformResult.stats.fieldsAdded}`);
  console.log(`     Fields removed: ${transformResult.stats.fieldsRemoved}`);

  if (verbose) {
    console.log("");
    for (const file of transformResult.transformed) {
      const relativePath = relative(basePath, file.filePath);

      if (!file.wasTransformed) {
        console.log(`  ⊘ ${relativePath} (skipped due to parse error)`);
        continue;
      }

      console.log(`  ✓ ${relativePath}`);

      if (file.transformedFrontMatter) {
        console.log(`    Transformed fields:`);

        // Show before/after comparison for renamed fields
        const originalKeys = file.frontMatter ? Object.keys(file.frontMatter) : [];
        const transformedKeys = Object.keys(file.transformedFrontMatter);

        for (const [key, value] of Object.entries(file.transformedFrontMatter)) {
          const displayValue = typeof value === "string"
            ? value.length > 40 ? `${value.substring(0, 40)}...` : value
            : JSON.stringify(value);

          // Check if this field was added
          const wasAdded = !originalKeys.includes(key) &&
            !Object.entries(DEFAULT_CONFIG.fieldMappings).some(([oldName, newName]) =>
              newName === key && originalKeys.includes(oldName)
            );

          if (wasAdded) {
            console.log(`      + ${key}: ${displayValue} (added)`);
          } else {
            console.log(`      - ${key}: ${displayValue}`);
          }
        }

        // Show removed fields
        if (file.frontMatter) {
          for (const key of Object.keys(file.frontMatter)) {
            if (DEFAULT_CONFIG.fieldsToRemove.includes(key)) {
              console.log(`      × ${key} (removed)`);
            }
          }
        }
      }
      console.log("");
    }
  }
}

/**
 * Displays content transformation results
 */
function displayContentResults(
  contentResult: ContentTransformResult,
  basePath: string,
  verbose: boolean,
): void {
  console.log(`\n📝 Content Transformation Results:`);
  console.log(`  ✓ Files processed: ${contentResult.success}`);
  console.log(`\n  📊 Statistics:`);
  console.log(`     \`\`\`\`col blocks removed: ${contentResult.totalStats.colBlocksRemoved}`);
  console.log(`     Excessive blank lines cleaned: ${contentResult.totalStats.blankLinesRemoved}`);

  if (verbose) {
    console.log("");
    for (const file of contentResult.processed) {
      const relativePath = relative(basePath, file.filePath);

      const hasChanges = file.contentStats.colBlocksRemoved > 0 ||
        file.contentStats.blankLinesRemoved > 0;

      if (hasChanges) {
        console.log(`  ✓ ${relativePath}`);
        if (file.contentStats.colBlocksRemoved > 0) {
          console.log(`    \`\`\`\`col blocks removed: ${file.contentStats.colBlocksRemoved}`);
        }
        if (file.contentStats.blankLinesRemoved > 0) {
          console.log(`    Blank lines cleaned: ${file.contentStats.blankLinesRemoved}`);
        }
        const sizeDiff = file.contentStats.originalLength - file.contentStats.transformedLength;
        if (sizeDiff > 0) {
          console.log(`    Size reduced: ${sizeDiff} characters`);
        }
        console.log("");
      }
    }

    // Show files with no changes
    const unchangedFiles = contentResult.processed.filter((f) =>
      f.contentStats.colBlocksRemoved === 0 && f.contentStats.blankLinesRemoved === 0
    );
    if (unchangedFiles.length > 0) {
      console.log(`  ℹ ${unchangedFiles.length} file(s) had no content changes\n`);
    }
  }
}

/**
 * Displays file writing results
 */
function displayWriteResults(
  writeResult: WriteResult,
  basePath: string,
  options: { dryRun: boolean; verbose: boolean },
): void {
  console.log(`\n💾 File Writing Results:`);

  if (options.dryRun) {
    console.log(`  ⊙ Dry run mode - no files were actually modified`);
    console.log(`  ✓ Files that would be written: ${writeResult.success}`);
  } else {
    console.log(`  ✓ Files written successfully: ${writeResult.success}`);
  }

  const skipped = writeResult.written.filter((f) => f.skipped && !f.error).length;
  const unchanged = writeResult.written.filter((f) =>
    f.skipped && !f.error && !options.dryRun
  ).length;

  if (unchanged > 0) {
    console.log(`  ⊘ Files with no changes: ${unchanged}`);
  }

  if (writeResult.failed > 0) {
    console.log(`  ✗ Files failed: ${writeResult.failed}`);
  }

  const backedUp = writeResult.written.filter((f) => f.backedUp).length;
  if (backedUp > 0) {
    console.log(`  📋 Backup files created: ${backedUp}`);
  }

  // Show errors if any
  const errors = writeResult.written.filter((f) => f.error && f.error !== "Skipped due to parse error");
  if (errors.length > 0) {
    console.log(`\n  Errors:`);
    for (const file of errors) {
      const relativePath = relative(basePath, file.filePath);
      console.log(`    ✗ ${relativePath}: ${file.error}`);
    }
  }

  if (options.verbose && !options.dryRun) {
    console.log("");
    const writtenFiles = writeResult.written.filter((f) => !f.skipped && !f.error);
    if (writtenFiles.length > 0) {
      console.log(`  Files modified:`);
      for (const file of writtenFiles) {
        const relativePath = relative(basePath, file.filePath);
        console.log(`    ✓ ${relativePath}${file.backedUp ? " (backup: " + relativePath + ".bak)" : ""}`);
      }
    }
  }
}

/**
 * Phase 6: File Renaming
 * Renames files by replacing spaces with hyphens
 */
function generateNewFileName(filePath: string): string | null {
  const parts = filePath.split(/[/\\]/);
  const fileName = parts[parts.length - 1];

  // Check if filename contains spaces
  if (!fileName.includes(' ')) {
    return null; // No spaces, no need to rename
  }

  // Replace spaces with hyphens in the filename
  const newFileName = fileName.replace(/ /g, '-');

  // Reconstruct the full path with the new filename
  parts[parts.length - 1] = newFileName;
  return parts.join('/');
}

/**
 * Renames files to replace spaces with hyphens
 */
async function renameFiles(
  files: string[],
  options: { dryRun: boolean; verbose: boolean },
): Promise<RenameResult> {
  const result: RenameResult = {
    success: 0,
    failed: 0,
    skipped: 0,
    renamed: [],
  };

  for (const filePath of files) {
    try {
      const newPath = generateNewFileName(filePath);

      if (!newPath) {
        // No spaces in filename, skip
        result.skipped++;
        if (options.verbose) {
          console.log(`  ⊘ ${filePath} (no spaces in filename)`);
        }
        continue;
      }

      // Dry run mode - don't actually rename
      if (options.dryRun) {
        result.renamed.push({ oldPath: filePath, newPath });
        result.success++;
        if (options.verbose) {
          console.log(`  ⊙ ${filePath} → ${newPath} (would be renamed - dry run)`);
        }
        continue;
      }

      // Actually rename the file
      await Deno.rename(filePath, newPath);
      result.renamed.push({ oldPath: filePath, newPath });
      result.success++;

      if (options.verbose) {
        console.log(`  ✓ ${filePath} → ${newPath}`);
      }
    } catch (error) {
      result.failed++;
      const errorMsg = error instanceof Error ? error.message : String(error);
      result.renamed.push({
        oldPath: filePath,
        newPath: filePath,
        error: errorMsg
      });

      if (options.verbose) {
        console.log(`  ✗ ${filePath} (error: ${errorMsg})`);
      }
    }
  }

  return result;
}

/**
 * Displays file renaming results
 */
function displayRenameResults(
  renameResult: RenameResult,
  basePath: string,
  options: { dryRun: boolean; verbose: boolean },
): void {
  console.log(`\n📝 File Renaming Results:`);

  if (options.dryRun) {
    console.log(`  ⊙ Dry run mode - no files were actually renamed`);
    console.log(`  ✓ Files that would be renamed: ${renameResult.success}`);
  } else {
    console.log(`  ✓ Files renamed successfully: ${renameResult.success}`);
  }

  console.log(`  ⊘ Files skipped (no spaces): ${renameResult.skipped}`);

  if (renameResult.failed > 0) {
    console.log(`  ✗ Files failed to rename: ${renameResult.failed}`);
  }

  if (options.verbose || !options.dryRun) {
    console.log("");
    const renamedFiles = renameResult.renamed.filter((f) => !f.error);
    if (renamedFiles.length > 0) {
      console.log(`  Renamed files:`);
      for (const file of renamedFiles) {
        const oldRelative = relative(basePath, file.oldPath);
        const newRelative = relative(basePath, file.newPath);
        console.log(`    ${oldRelative} → ${newRelative}`);
      }
    }
  }

  // Show errors if any
  const errors = renameResult.renamed.filter((f) => f.error);
  if (errors.length > 0) {
    console.log(`\n  Errors:`);
    for (const file of errors) {
      const relativePath = relative(basePath, file.oldPath);
      console.log(`    ✗ ${relativePath}: ${file.error}`);
    }
  }
}

/**
 * Main execution function
 */
export async function run(context: { args: string[] }): Promise<void> {
  const flags = parseArgs(context.args, {
    string: ["folder", "f"],
    boolean: ["recursive", "dry-run", "backup", "verbose", "help", "v"],
    default: {
      recursive: true,
      "dry-run": false,
      backup: false,
      verbose: false,
    },
    alias: {
      f: "folder",
      v: "verbose",
      h: "help",
    },
    negatable: ["recursive"],
  });

  // Show help
  if (flags.help) {
    console.log(`
Markdown File Processor - Complete Implementation (Phases 1-6)

Usage:
  deno task start markdown-processor --folder <path> [options]

Description:
  Processes markdown files to standardize front matter, clean content, and rename files.
  Automatically renames files by replacing spaces with hyphens in filenames.

Options:
  -f, --folder <path>   Path to folder containing markdown files (required)
  --recursive           Process subfolders recursively (default: true)
  --no-recursive        Only process files in the top-level folder
  --dry-run            Preview changes without modifying files
  --backup             Create .bak files before modification
  -v, --verbose        Show detailed output including full paths
  -h, --help           Show this help message

Processing Phases:
  1. File Discovery       - Find all .md files
  2. File Parsing         - Extract front matter and content
  3. Front Matter Transform - Standardize metadata fields
  4. Content Transform    - Remove unwanted blocks and clean formatting
  5. File Writing         - Save processed content
  6. File Renaming        - Replace spaces with hyphens in filenames

Examples:
  deno task start markdown-processor --folder ./docs
  deno task start markdown-processor -f ./notes --verbose
  deno task start markdown-processor -f ./content --no-recursive
  deno task start markdown-processor -f ./content --dry-run --verbose
    `);
    return;
  }

  // Validate folder argument
  const folderPath = flags.folder || flags.f;
  if (!folderPath) {
    console.error("❌ Error: --folder argument is required\n");
    console.log("Use --help for usage information");
    Deno.exit(1);
  }

  // Parse options
  const options: ProcessorOptions = {
    folder: folderPath,
    recursive: flags.recursive,
    dryRun: flags["dry-run"],
    backup: flags.backup,
    verbose: flags.verbose,
  };

  // Display processing information
  console.log("\n🔍 Markdown File Processor - Complete (Phases 1-6)");
  console.log("━".repeat(60));
  console.log(`Folder: ${options.folder}`);
  console.log(`Recursive: ${options.recursive ? "Yes" : "No"}`);
  console.log(`Dry Run: ${options.dryRun ? "Yes" : "No"}`);
  console.log(`Backup: ${options.backup ? "Yes" : "No"}`);
  if (options.verbose) {
    console.log(`Verbose: Yes`);
  }

  try {
    // Phase 1: Discover markdown files
    const markdownFiles = await discoverMarkdownFiles(options.folder, options.recursive);

    // Display results
    displayDiscoveredFiles(markdownFiles, options.folder, options.verbose);

    if (markdownFiles.length === 0) {
      console.log("━".repeat(60));
      console.log(`✅ File discovery complete: ${markdownFiles.length} file(s) found\n`);
      return;
    }

    // Phase 2: Parse markdown files
    console.log("━".repeat(60));
    console.log("\n🔍 Phase 2: Parsing markdown files...\n");

    const parseResult = await parseMarkdownFiles(markdownFiles, options.verbose);

    // Display parse results
    displayParseResults(parseResult, options.folder, options.verbose);

    // Phase 3: Transform front matter
    console.log("━".repeat(60));
    console.log("\n🔧 Phase 3: Transforming front matter...\n");

    const transformResult = transformMarkdownFiles(
      parseResult.parsed,
      DEFAULT_CONFIG,
      options.verbose,
    );

    // Display transformation results
    displayTransformResults(transformResult, options.folder, options.verbose);

    // Phase 4: Transform content
    console.log("━".repeat(60));
    console.log("\n📝 Phase 4: Transforming content...\n");

    const contentResult = transformContent(transformResult.transformed, options.verbose);

    // Display content transformation results
    displayContentResults(contentResult, options.folder, options.verbose);

    // Phase 5: Write files
    console.log("━".repeat(60));
    console.log("\n💾 Phase 5: Writing files...\n");

    const writeResult = await writeFiles(contentResult.processed, {
      dryRun: options.dryRun,
      backup: options.backup,
      verbose: options.verbose,
    });

    // Display write results
    displayWriteResults(writeResult, options.folder, {
      dryRun: options.dryRun,
      verbose: options.verbose,
    });

    // Phase 6: Rename files (replace spaces with hyphens)
    console.log("━".repeat(60));
    console.log("\n📝 Phase 6: Renaming files...\n");

    // Collect all file paths (use the new names if files were written)
    const filesToRename: string[] = [];

    if (!options.dryRun) {
      // After writing, use the processed file paths
      for (const file of contentResult.processed) {
        if (!file.parseError) {
          filesToRename.push(file.filePath);
        }
      }
    } else {
      // In dry run, use original paths
      filesToRename.push(...markdownFiles);
    }

    const renameResult = await renameFiles(filesToRename, {
      dryRun: options.dryRun,
      verbose: options.verbose,
    });

    // Display rename results
    displayRenameResults(renameResult, options.folder, {
      dryRun: options.dryRun,
      verbose: options.verbose,
    });

    // Summary
    console.log("\n━".repeat(60));
    console.log(`✅ Processing complete:`);
    console.log(`   Files discovered: ${markdownFiles.length}`);
    console.log(`   Successfully parsed: ${parseResult.success}`);
    console.log(`   Parse errors: ${parseResult.failed}`);
    console.log(`   Front matter transformed: ${transformResult.success}`);
    console.log(`   - Fields renamed: ${transformResult.stats.fieldsRenamed}`);
    console.log(`   - Fields added: ${transformResult.stats.fieldsAdded}`);
    console.log(`   - Fields removed: ${transformResult.stats.fieldsRemoved}`);
    console.log(`   Content processed: ${contentResult.success}`);
    console.log(`   - \`\`\`\`col blocks removed: ${contentResult.totalStats.colBlocksRemoved}`);
    console.log(`   - Blank lines cleaned: ${contentResult.totalStats.blankLinesRemoved}`);
    if (options.dryRun) {
      console.log(`   Files that would be written: ${writeResult.success} (dry run)`);
      console.log(`   Files that would be renamed: ${renameResult.success} (dry run)`);
    } else {
      console.log(`   Files written: ${writeResult.success}`);
      console.log(`   Files failed: ${writeResult.failed}`);
      console.log(`   Files renamed: ${renameResult.success}`);
      console.log(`   Rename failures: ${renameResult.failed}`);
    }
    console.log("");
  } catch (error) {
    console.error(`\n❌ Error: ${error instanceof Error ? error.message : String(error)}\n`);
    Deno.exit(1);
  }
}

// Allow direct execution for testing
if (import.meta.main) {
  await run({ args: Deno.args });
}
