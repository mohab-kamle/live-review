import { describe, expect, it } from 'vitest';
import { bareTitle, titleWithPresence } from '../src/overlay/title.ts';

describe('titleWithPresence', () => {
  it('leaves the title alone when fewer than two people are here', () => {
    expect(titleWithPresence('Pricing', 0)).toBe('Pricing');
    expect(titleWithPresence('Pricing', 1)).toBe('Pricing');
  });

  it('puts the count in front of the title when two or more are here', () => {
    expect(titleWithPresence('Pricing', 2)).toBe('👥2 · Pricing');
    expect(titleWithPresence('Pricing', 7)).toBe('👥7 · Pricing');
  });

  it('restores the app title when the crowd goes', () => {
    expect(titleWithPresence('👥2 · Pricing', 1)).toBe('Pricing');
  });

  it('never stacks a second count on an already counted title', () => {
    expect(titleWithPresence('👥2 · Pricing', 3)).toBe('👥3 · Pricing');
    expect(bareTitle('👥2 · 👥3 · Pricing')).toBe('Pricing');
  });

  it('leaves a title that merely starts with a number alone', () => {
    expect(bareTitle('3 · Pricing')).toBe('3 · Pricing');
    expect(titleWithPresence('3 · Pricing', 2)).toBe('👥2 · 3 · Pricing');
  });

  it('keeps an empty title empty', () => {
    expect(titleWithPresence('', 1)).toBe('');
  });
});
