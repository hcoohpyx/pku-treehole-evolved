import type { FilterablePost, FilterSettings } from './model';
import { countContentLength, normalizeSearchText, toLocalDateKey } from './text';

export function matchesFilters(post: FilterablePost, filters: FilterSettings): boolean {
  const searchText = normalizeSearchText(post.searchText);
  const excludeKeywords = filters.excludeKeywords
    .map(normalizeSearchText)
    .filter(Boolean);
  if (excludeKeywords.some((keyword) => searchText.includes(keyword))) {
    return false;
  }

  if (filters.dateFrom || filters.dateTo) {
    if (!post.date) return false;
    const dateKey = toLocalDateKey(post.date);
    if (filters.dateFrom && dateKey < filters.dateFrom) return false;
    if (filters.dateTo && dateKey > filters.dateTo) return false;
  }

  const length = countContentLength(post.content);
  if (filters.minLength !== null && length < filters.minLength) return false;
  if (filters.maxLength !== null && length > filters.maxLength) return false;

  return true;
}
