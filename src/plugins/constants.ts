import { resolve } from 'path';

import { REPOSITORY_ROOT } from '../config/repository-paths';

export const PLUGIN_NAME = 'exomemory';
// Names the plugin was mirrored under before: a mirror whose HEAD manifest
// carries one of them is still this plugin's mirror.
export const FORMER_PLUGIN_NAMES: readonly string[] = ['exomem'];
// The permanent MCP origin. OpenAI cannot change it after publication, so the
// packager refuses to emit any other endpoint.
export const PERMANENT_MCP_URL = 'https://mcp.exomem.io/mcp';
export const PLUGIN_ICON_SIZES = [512, 1024] as const;
export const PLUGIN_ICON_SIZE = 512;
export const MAX_PLUGIN_FILE_BYTES = 256 * 1024;
export const MIN_README_WORDS = 40;

export const PLUGIN_SOURCE_PATHS = {
  root: resolve(REPOSITORY_ROOT, 'plugins'),
  openAiManifest: resolve(REPOSITORY_ROOT, 'plugins/openai/plugin.json'),
  claudeManifest: resolve(REPOSITORY_ROOT, 'plugins/claude/.claude-plugin/plugin.json'),
  skills: resolve(REPOSITORY_ROOT, 'plugins/shared/skills'),
  iconSvg: resolve(REPOSITORY_ROOT, 'plugins/shared/brand/icon.svg'),
  packageReadme: resolve(REPOSITORY_ROOT, 'plugins/shared/README.md'),
  license: resolve(REPOSITORY_ROOT, 'LICENSE'),
} as const;

// Files that exist only in the plugin repository layout. The OpenAI package is
// that layout minus these paths, so the ZIP is always a subset of what the
// mirror commits (the mirror is the record of everything sent to either store).
export const CLAUDE_ONLY_PACKAGE_PATHS: readonly string[] = ['.claude-plugin', '.mcp.json', 'LICENSE'];
export const MIRROR_TAG_PREFIX = 'v';

export const DEFAULT_PLUGIN_OUTPUT_DIRECTORY = resolve(REPOSITORY_ROOT, 'output/plugins');
export const DEFAULT_PLUGIN_MIRROR_DIRECTORY = resolve(REPOSITORY_ROOT, '../exomemory-plugin');

export const OPENAI_MCP_SCHEMA_URL = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json';
