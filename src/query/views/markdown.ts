import { normalizeNullableString } from '../summary';

export const renderMarkdownDocument = (input: {
  readonly title?: string | null;
  readonly header?: string;
  readonly body?: string;
}): string => {
  const blocks = [
    input.header,
    normalizeNullableString(input.title) === undefined
      ? undefined
      : `# ${normalizeNullableString(input.title)}`,
    input.body,
  ].filter((value): value is string => value !== undefined && value.length > 0);

  return blocks.join('\n\n').trim();
};

export const renderSectionsAsMarkdown = (sections: readonly { readonly text: string }[]): string =>
  sections.map((section) => section.text).join('\n\n').trim();
