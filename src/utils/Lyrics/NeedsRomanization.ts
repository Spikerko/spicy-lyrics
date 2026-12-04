// Whether text has letters outside the Latin script, the only kind that can
// need romanizing. Digits, punctuation and accented Latin letters don't.
export const NeedsRomanization = (text: string): boolean =>
  [...text].some((c) => /\p{L}/u.test(c) && !/\p{Script=Latin}/u.test(c));
