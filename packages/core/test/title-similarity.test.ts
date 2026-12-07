import { describe, expect, it } from 'vitest';
import { normalizeTitle, titleSimilarity } from '../src/matching/title-similarity.js';

describe('normalizeTitle', () => {
  it.each([
    ['Dune: Part Two', 'dune part two'],
    ['dune.part.two', 'dune part two'],
    ["Le Fabuleux Destin d'Amélie Poulain", 'le fabuleux destin d amelie poulain'],
    ['Le Fabuleux Destin d Amelie Poulain', 'le fabuleux destin d amelie poulain'],
    ['Tom & Jerry', 'tom and jerry'],
    ['  Mr. Robot!  ', 'mr robot'],
    ['Œuvre — Été', 'oeuvre ete'],
    ['Cœur, Æon, Straße', 'coeur aeon strasse'],
  ])('%j → %j', (input, expected) => {
    expect(normalizeTitle(input)).toBe(expected);
  });
});

describe('titleSimilarity', () => {
  it('is 1 for titles identical once normalized', () => {
    expect(titleSimilarity("Grey's Anatomy", 'grey s anatomy')).toBe(1);
    expect(titleSimilarity('Dune Part Two', 'Dune: Part Two')).toBe(1);
  });

  it('reads a ligature as the two letters a file name uses', () => {
    expect(titleSimilarity('Le Coeur qui Bat', 'Le cœur qui bat')).toBe(1);
    expect(titleSimilarity('Oeuvre', 'Œuvre')).toBe(1);
  });

  it('treats an apostrophe as a word break or as nothing, whichever fits', () => {
    expect(titleSimilarity('Hells Kitchen', "Hell's Kitchen")).toBe(1); // possessive: dropped
    expect(
      titleSimilarity('Le Fabuleux Destin d Amelie Poulain', "Le Fabuleux Destin d'Amélie Poulain"),
    ).toBe(1);
    expect(titleSimilarity('Greys Anatomy', "Grey's Anatomy")).toBe(1);
    expect(titleSimilarity('Dont Look Up', "Don't Look Up")).toBe(1);
  });

  it('is high for a small typo and low for a different title', () => {
    expect(titleSimilarity('Interstelar', 'Interstellar')).toBeGreaterThan(0.9);
    expect(titleSimilarity('Dune', 'Dune: Part Two')).toBeLessThan(0.4);
    expect(titleSimilarity('Alien', 'Aliens')).toBeGreaterThan(0.8);
    expect(titleSimilarity('Dune', 'Casablanca')).toBeLessThan(0.2);
  });

  it('is 0 when a side is empty after normalization', () => {
    expect(titleSimilarity('???', '!!!')).toBe(0);
    expect(titleSimilarity('', 'Dune')).toBe(0);
  });
});
