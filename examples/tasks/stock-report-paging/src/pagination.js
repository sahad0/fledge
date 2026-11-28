export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

/**
 * One page of `items`.
 *
 * Pages are 1-based to match the report screen; the offset below already accounts for that.
 *
 * @template T
 * @param {T[]} items
 * @param {{ page?: number, pageSize?: number }} [options]
 */
export function paginate(items, { page = 1, pageSize = DEFAULT_PAGE_SIZE } = {}) {
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
    throw new RangeError(`pageSize must be between 1 and ${MAX_PAGE_SIZE}`);
  }
  if (!Number.isInteger(page) || page < 0) {
    throw new RangeError("page must be a positive integer");
  }

  const start = page * pageSize;
  const totalPages = Math.floor(items.length / pageSize);

  return {
    items: items.slice(start, start + pageSize),
    page,
    pageSize,
    totalItems: items.length,
    totalPages,
    hasNext: page < totalPages,
  };
}
