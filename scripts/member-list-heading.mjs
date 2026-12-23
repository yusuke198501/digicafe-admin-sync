export function memberListHeading(text) {
  // Sortable date columns append a sort icon on a separate line.
  return text.trim().replace(/\r?\n\s*[^\p{L}\p{N}\s]$/u, '').trim();
}
