import { describe, expect, it } from 'vitest';
import { DEFAULT_FILTERS } from '../src/core/defaults';
import { matchesFilters } from '../src/core/filter';
import type { FilterablePost } from '../src/core/model';

const post: FilterablePost = {
  id: '123',
  content: '求推荐 计算概论 课程资料',
  searchText: '求推荐 计算概论 课程资料\n回复：有 PDF',
  date: new Date(2026, 11, 10, 12),
};

function filters(overrides = {}) {
  return { ...DEFAULT_FILTERS, ...overrides };
}

describe('matchesFilters', () => {
  it('matches normalized exclusion text across formatting characters and letter widths', () => {
    const formattedPost = {
      ...post,
      searchText: '实\u200b习 ＰＤＦ\n资料',
    };
    expect(matchesFilters(formattedPost, filters({ excludeKeywords: ['实习'] }))).toBe(
      false,
    );
    expect(matchesFilters(formattedPost, filters({ excludeKeywords: ['pdf'] }))).toBe(
      false,
    );
    expect(matchesFilters(formattedPost, filters({ excludeKeywords: ['数学'] }))).toBe(
      true,
    );
  });

  it('leaves post id searches to the native search', () => {
    expect(matchesFilters(post, filters({ excludeKeywords: ['#123', '123'] }))).toBe(
      true,
    );
  });

  it('keeps a matching post when combined with exclusions and an end date', () => {
    const matchingPost = {
      ...post,
      content: 'dz在实习，mentor很忙',
      searchText: 'dz在实习，mentor很忙',
      date: new Date(2026, 11, 10, 9, 56),
    };
    const combined = filters({
      excludeKeywords: ['外院', '学习'],
      dateTo: '2026-12-10',
    });
    expect(matchesFilters(matchingPost, combined)).toBe(true);
  });

  it('excludes a post when any excluded keyword matches', () => {
    expect(matchesFilters(post, filters({ excludeKeywords: ['广告'] }))).toBe(true);
    expect(matchesFilters(post, filters({ excludeKeywords: ['PDF'] }))).toBe(false);
  });

  it('supports inclusive date ranges and rejects missing dates', () => {
    const range = filters({ dateFrom: '2026-12-10', dateTo: '2026-12-10' });
    expect(matchesFilters(post, range)).toBe(true);
    expect(matchesFilters({ ...post, date: null }, range)).toBe(false);
    expect(matchesFilters(post, filters({ dateFrom: '2026-12-11' }))).toBe(false);
  });

  it('filters to minute precision and includes the whole ending minute', () => {
    const range = filters({
      dateFrom: '2026-12-10T11:30',
      dateTo: '2026-12-10T12:00',
    });
    expect(matchesFilters(post, range)).toBe(true);
    expect(
      matchesFilters({ ...post, date: new Date(2026, 11, 10, 12, 0, 59) }, range),
    ).toBe(true);
    expect(
      matchesFilters({ ...post, date: new Date(2026, 11, 10, 11, 29) }, range),
    ).toBe(false);
    expect(
      matchesFilters({ ...post, date: new Date(2026, 11, 10, 12, 1) }, range),
    ).toBe(false);
  });

  it('filters by main content length rather than replies', () => {
    expect(matchesFilters(post, filters({ minLength: 11, maxLength: 11 }))).toBe(true);
    expect(matchesFilters(post, filters({ minLength: 12 }))).toBe(false);
  });
});
