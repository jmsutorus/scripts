# Markdown File Processor - Implementation Plan

## Overview
Create a script that processes markdown files in a folder to standardize front matter and clean content by removing specific code block sections.

## Core Functionality

### 1. Front Matter Processing
The script should:
- Parse YAML front matter from markdown files (content between `---` delimiters at the start of files)
- Rename specified fields to standardize naming conventions across all files
- Add missing required fields with default values
- Remove unwanted/deprecated fields
- Preserve field values during renaming operations

### 2. Content Processing
The script should:
- Remove all content blocks between ````col` and ```` markers
- Preserve all other content in the file
- Maintain proper spacing and formatting after removal

## Configuration Structure

### Field Mapping Configuration
Define in the script:
```typescript
const fieldMappings = {
  // Maps old field names to new standardized names
  'oldFieldName': 'newFieldName',
  'title': 'title',  // Keep unchanged
  'date': 'created',  // Rename
  // etc.
}

const requiredFields = {
  // Fields that must exist with their default values
  'title': 'Untitled',
  'created': new Date().toISOString(),
  'tags': [],
  'published': false,
  // etc.
}

const fieldsToRemove = [
  // Fields to remove entirely
  'deprecated_field',
  'old_metadata',
  // etc.
]
```

## Implementation Steps

### Phase 1: File Discovery
1. Accept a folder path as input (command line argument or configured path)
2. Recursively find all `.md` files in the folder
3. Create a list of files to process

### Phase 2: File Parsing
For each markdown file:
1. Read file content
2. Detect and extract front matter (content between `---` delimiters)
3. Parse front matter as YAML
4. Extract the remaining content after front matter

### Phase 3: Front Matter Transformation
1. Create a new front matter object
2. Apply field renaming based on `fieldMappings`
3. Add any missing fields from `requiredFields`
4. Remove fields listed in `fieldsToRemove`
5. Serialize back to YAML format

### Phase 4: Content Transformation
1. Use regex or string parsing to find all ````col` ... ```` blocks
2. Remove these blocks entirely
3. Clean up excessive blank lines if needed

### Phase 5: File Writing
1. Combine transformed front matter and content
2. Write back to the original file (or optionally to a new location)
3. Log any errors

## Technical Considerations

### Front Matter Parsing
- Use a YAML parser library (e.g., `js-yaml` for Node.js, `std/yaml` for Deno)
- Handle edge cases:
  - Files without front matter
  - Malformed YAML
  - Empty front matter
  - Non-standard delimiters

### Content Parsing
- Regex pattern for finding ````col blocks: `` ````col\s*\n[\s\S]*?\n```` ``
- Handle nested code blocks carefully
- Preserve other triple-backtick code blocks

### Error Handling
- Validate file read/write permissions
- Handle YAML parsing errors gracefully
- Log files that couldn't be processed
- Option to create backups before modification

### Safety Features
- Dry-run mode to preview changes without modifying files
- Backup creation before modification
- Detailed logging of all changes made
- Validation of output before writing

## Script Interface

### Command Line Arguments
```bash
# Basic usage
script --folder ./path/to/markdown/files

# With options
script --folder ./path --dry-run --backup --verbose

# Options:
# --folder, -f: Path to folder containing markdown files
# --recursive, -r: Process subfolders (default: true)
# --dry-run: Preview changes without modifying files
# --backup: Create .bak files before modification
# --verbose, -v: Detailed logging
```

## Testing Strategy

### Test Cases
1. File with complete, valid front matter
2. File with missing required fields
3. File with deprecated fields to remove
4. File with fields that need renaming
5. File without front matter
6. File with malformed front matter
7. File with multiple ````col blocks in content
8. File with other code blocks that should be preserved
9. File with nested code blocks

### Sample Test Files
Create test markdown files covering various scenarios to validate the script works correctly.

## Output and Logging

### Console Output
- Number of files found
- Number of files processed successfully
- Number of files skipped (errors)
- Summary of changes made

### Detailed Logging (in verbose mode)
- Each file being processed
- Front matter fields added/removed/renamed
- Content blocks removed
- Any errors or warnings

## Future Enhancements
- Configuration file support (JSON/YAML) instead of hardcoded values
- Interactive mode to approve changes
- Undo/rollback functionality
- Support for TOML front matter
- Parallel processing for large file sets
- Git integration to track changes
