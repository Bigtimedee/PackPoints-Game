/** OCR letter fold shared by the release name and leak checks. No database import. */

export function normalizeNameLetters(value: string): string {
  return value.toLowerCase().replace(/0/g, "o").replace(/1/g, "i").replace(/5/g, "s").replace(/8/g, "b").replace(/6/g, "g").replace(/2/g, "z").replace(/[^a-z]/g, "");
}

const COMMON = new Set(["also", "back", "base", "been", "card", "come", "down", "each", "even", "ever", "find", "from", "give", "good", "have", "here", "home", "into", "just", "know", "last", "like", "long", "look", "made", "make", "many", "mint", "more", "most", "much", "only", "over", "said", "same", "some", "such", "take", "team", "than", "that", "them", "then", "they", "this", "time", "very", "want", "well", "were", "what", "when", "will", "with", "word", "work", "year", "your"]);

export function surnameOf(playerName: string): string {
  const parts = playerName.split(/[^A-Za-z]+/).map(normalizeNameLetters).filter((part) => part.length >= 2);
  return parts[parts.length - 1] ?? "";
}

function edits(left: string, right: string): number {
  if (Math.abs(left.length - right.length) > 1) return 2;
  const row = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i++) {
    let prev = row[0]!;
    row[0] = i;
    for (let j = 1; j <= right.length; j++) {
      const current = row[j]!;
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      row[j] = Math.min(prev + cost, row[j]! + 1, row[j - 1]! + 1);
      prev = current;
    }
  }
  return row[right.length]!;
}

/** Whole surname, a 4-letter run of it, or a one-edit fuzzy match. */
export function nameTokenHits(playerName: string, raw: string): boolean {
  const token = normalizeNameLetters(raw);
  const surname = surnameOf(playerName);
  if (token.length < 3 || !surname) return false;
  if (COMMON.has(token) && token !== surname) return false;
  if (token === surname || token.includes(surname)) return true;
  if (token.length >= 4 && surname.includes(token)) return true;
  return surname.length >= 5 && edits(surname, token) <= 1;
}
