import { existsSync, readFileSync } from 'fs';
import { resolve } from 'path';

import { z } from 'zod';

import { EXOMEM_TOOL_CONTRACT } from '../mcp/contract';

import { PLUGIN_NAME, PLUGIN_SOURCE_PATHS } from './constants';

const httpsUrlSchema = z.url().refine((value) => {
  const url = new URL(value);
  return url.protocol === 'https:' && url.username === '' && url.password === '';
}, 'must be a credential-free https URL');

const TOOL_NAMES = new Set<string>(EXOMEM_TOOL_CONTRACT.map((entry) => entry.name));

const toolListSchema = z.string().refine(
  (value) => value.split(/,\s*/u).every((name) => TOOL_NAMES.has(name)),
  'names a tool that is not in the Exomem tool contract',
);

const reviewCaseSchema = z.object({
  description: z.string().min(1),
  prompt: z.string().min(1),
  tools_triggered: toolListSchema.optional(),
  expected_behavior: z.string().min(1).optional(),
});

// Mirrors the OpenAI portal's limits.
const openAiInterfaceSchema = z.object({
  displayName: z.string().min(1).max(30),
  shortDescription: z.string().min(1).max(30),
  longDescription: z.string().min(1).max(4000),
  category: z.string().min(1),
  capabilities: z.array(z.enum(['Read', 'Write'])).min(1),
  websiteURL: httpsUrlSchema,
  supportURL: httpsUrlSchema,
  privacyPolicyURL: httpsUrlSchema,
  termsOfServiceURL: httpsUrlSchema,
  defaultPrompt: z.array(z.string().min(1)).min(3),
  brandColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/u),
  composerIcon: z.literal('./assets/icon.png'),
  logo: z.literal('./assets/icon.png'),
  developerName: z.string().min(1),
});

export const openAiManifestSchema = z.object({
  $schema: z.literal('https://agent-plugins.org/schemas/1.0.0/plugin.schema.json'),
  name: z.literal(PLUGIN_NAME),
  version: z.string().regex(/^\d+\.\d+\.\d+$/u),
  description: z.string().min(1),
  author: z.object({ name: z.string().min(1) }),
  homepage: httpsUrlSchema,
  keywords: z.array(z.string().min(1)).optional(),
  extensions: z.object({
    'com.openai': z.object({
      onboardingSkill: z.string().regex(/^\.\/skills\/[a-z0-9-]+\/SKILL\.md$/u),
      interface: openAiInterfaceSchema,
      review: z.object({
        test_cases: z.object({
          positive: z
            .array(reviewCaseSchema.extend({ tools_triggered: toolListSchema, expected_behavior: z.string().min(1) }))
            .length(5),
          negative: z.array(reviewCaseSchema).length(3),
        }),
        demo_recording_url: httpsUrlSchema.optional(),
        commerce: z.literal(false),
      }).strict(),
      publication: z.object({ release_notes: z.string().min(1) }),
    }),
  }),
});

export type OpenAiManifest = z.infer<typeof openAiManifestSchema>;

const RESERVED_CLAUDE_NAMES = ['claude', 'anthropic', 'official', 'plugin', 'mcp', 'test'];

export const claudeManifestSchema = z.object({
  name: z
    .string()
    .regex(/^[a-z0-9-]{1,64}$/u)
    .refine((name) => !RESERVED_CLAUDE_NAMES.includes(name) && !/^(claude|anthropic|cc-plugin)-/u.test(name), 'reserved plugin name'),
  displayName: z.string().min(1),
  description: z.string().min(1),
  author: z.object({ name: z.string().min(1), email: z.email().optional(), url: httpsUrlSchema.optional() }),
  homepage: httpsUrlSchema,
  repository: httpsUrlSchema,
  license: z.string().min(1),
  keywords: z.array(z.string().min(1)).optional(),
  documentationUrl: httpsUrlSchema,
  supportUrl: httpsUrlSchema,
  privacyPolicyUrl: httpsUrlSchema,
  termsOfServiceUrl: httpsUrlSchema,
  icon: z.literal('./assets/icon.png'),
  skills: z.literal('./skills/'),
  mcpServers: z.literal('./.mcp.json'),
}).strict();

export type ClaudeManifest = z.infer<typeof claudeManifestSchema>;

export interface PluginSources {
  readonly openAi: OpenAiManifest;
  readonly claude: ClaudeManifest;
  // The OpenAI manifest's version is the single plugin version; the Claude
  // manifest gets it at packaging time.
  readonly version: string;
  readonly skillNames: readonly string[];
}

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8')) as unknown;

const parseOrThrow = <T>(schema: z.ZodType<T>, value: unknown, label: string): T => {
  const parsed = schema.safeParse(value);

  if (!parsed.success) {
    throw new Error(`${label} is invalid: ${parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`);
  }

  return parsed.data;
};

const readSkillNames = (skillsDirectory: string, required: readonly string[]): readonly string[] => {
  required.forEach((name) => {
    if (!existsSync(resolve(skillsDirectory, name, 'SKILL.md'))) {
      throw new Error(`Skill ${name} is missing ${resolve(skillsDirectory, name, 'SKILL.md')}.`);
    }
  });

  return required;
};

export const readPluginSources = (paths: typeof PLUGIN_SOURCE_PATHS = PLUGIN_SOURCE_PATHS): PluginSources => {
  const openAi = parseOrThrow(openAiManifestSchema, readJson(paths.openAiManifest), paths.openAiManifest);
  const claude = parseOrThrow(claudeManifestSchema, readJson(paths.claudeManifest), paths.claudeManifest);
  const onboardingSkill = openAi.extensions['com.openai'].onboardingSkill.split('/')[2] ?? '';

  if (claude.name !== openAi.name) {
    throw new Error(`Plugin names differ: OpenAI "${openAi.name}", Claude "${claude.name}".`);
  }

  return {
    openAi,
    claude,
    version: openAi.version,
    skillNames: readSkillNames(paths.skills, [PLUGIN_NAME, onboardingSkill]),
  };
};
