import { expect, test } from 'bun:test';
import { shouldShowEmptyImportPrompt } from './emptyPrompt';

test('does not show import prompt before graph loads', () => {
  expect(shouldShowEmptyImportPrompt(false, 0, false, false)).toBe(false);
});

test('shows import prompt only for a loaded empty real graph', () => {
  expect(shouldShowEmptyImportPrompt(true, 0, false, false)).toBe(true);
  expect(shouldShowEmptyImportPrompt(true, 2, false, false)).toBe(false);
  expect(shouldShowEmptyImportPrompt(true, 0, true, false)).toBe(false);
  expect(shouldShowEmptyImportPrompt(true, 0, false, true)).toBe(false);
});
