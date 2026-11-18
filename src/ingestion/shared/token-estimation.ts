export const estimateTokenCount = (text: string): number => {
  const trimmed = text.trim();

  if (trimmed.length === 0) {
    return 0;
  }

  const wordCount = trimmed.split(/\s+/u).length;
  const charBasedEstimate = Math.ceil(trimmed.length / 4);

  return Math.max(1, Math.round((wordCount + charBasedEstimate) / 2));
};
