import { describe, expect, it } from 'vitest';
import { headingDepths, headingMark, MAX_HEADING_MARKS } from '../src/ui/rsvp/heading-mark';

describe('RSVP heading marks relative to the document', () => {
  it('maps the shallowest level present to # and the next distinct ones to ##, ###', () => {
    const d = headingDepths([2, 3, 2, 4, 3]);
    expect(headingMark(2, d)).toBe('#');
    expect(headingMark(3, d)).toBe('##');
    expect(headingMark(4, d)).toBe('###');
  });

  it('counts distinct levels, not level numbers (h4 + h6 only -> # and ##)', () => {
    const d = headingDepths([4, 6, 6, 4]);
    expect(headingMark(4, d)).toBe('#');
    expect(headingMark(6, d)).toBe('##');
  });

  it(`caps the marks at ${MAX_HEADING_MARKS} and writes deeper levels as a number`, () => {
    const d = headingDepths([1, 2, 3, 4, 5, 6]);
    expect(headingMark(3, d)).toBe('###');
    expect(headingMark(4, d)).toBe('#4');
    expect(headingMark(6, d)).toBe('#6');
  });

  it('falls back to the raw level for a level the document did not list', () => {
    const d = headingDepths([]);
    expect(headingMark(2, d)).toBe('##');
    expect(headingMark(5, d)).toBe('#5');
  });
});
