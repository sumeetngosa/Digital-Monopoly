/**
 * §13's group colours, in one lookup.
 *
 * The board data names each colour group — `'Brown'`, `'Dark Blue'`, `'Light
 * Blue'` and so on — and §13 gives each name a colour as a left edge on the
 * spaces in it. This is the only place that knows which class a group name
 * means.
 *
 * **The class names are written out, not built from the group name.** Tailwind
 * reads its classes out of the source at build time, so a class assembled at
 * runtime — `bg-group-${slug}` — is a class Tailwind never sees and never
 * generates, and the edge would be invisible on the deployed app while looking
 * correct here. The eight literals are the price of that, and they are why this
 * is one file rather than a conditional in the ledger.
 *
 * The colours themselves are `--group-*` in `app/globals.css` and §13, which is
 * the only place a hex value may appear. If the look is ever revisited, it
 * changes there and this map stays as it is.
 */
const GROUP_CLASSES: Record<string, string> = {
  brown: "bg-group-brown",
  "light blue": "bg-group-light-blue",
  pink: "bg-group-pink",
  orange: "bg-group-orange",
  red: "bg-group-red",
  yellow: "bg-group-yellow",
  green: "bg-group-green",
  "dark blue": "bg-group-dark-blue",
};

/**
 * The class that paints a group's colour, or null when the name is not one of
 * §13's eight — a space with no group at all, or a name the board data gains
 * before §13 learns it. Null means no edge rather than a guessed colour, and the
 * group's name is still written beside it, which is what §13 actually requires.
 */
export function groupColourClass(groupName: string): string | null {
  return GROUP_CLASSES[groupName.trim().toLowerCase()] ?? null;
}
