/** Mirrors lifecycle::should_show_empty_import_prompt. */
export function shouldShowEmptyImportPrompt(
  graphLoaded: boolean,
  nodeCount: number,
  demo: boolean,
  filtered: boolean,
): boolean {
  return graphLoaded && nodeCount === 0 && !demo && !filtered;
}
