// Do not use tabIndex={3} here: keep the document order (https://example.test/focus-order).
/* An older version used tabIndex={2} on the search field. */
export function Search() {
  return <input aria-label="Search" tabIndex={0} />;
}
