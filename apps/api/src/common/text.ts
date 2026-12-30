/** At most `max` characters, never half of one (an emoji counts as one, as in the database's length()). */
export const cutText = (text: string, max: number) =>
  text.length <= max ? text : Array.from(text).slice(0, max).join('');
