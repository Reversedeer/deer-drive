/**
 * Hand-drawn filled glyphs for the file-kind badges.
 *
 * @tabler/icons ships no filled `file-type-*` icons, and the outline set cannot be filled without
 * losing the letter marks, so these are drawn here instead: one page silhouette filled with
 * `currentColor` (the CSS assigns the hue per kind) plus a white mark that names the type. Keeping
 * them in this module means a sprite regeneration reproduces them exactly.
 *
 * Geometry: the page is x 6–19, y 3–22 with the top-right corner chamfered; every mark stays
 * inside x 8.5–16.5, y 12.5–19 so it reads at 16–26px.
 */
const page = '<path fill="currentColor" stroke="none" d="M7 3h7l5 5v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/>';
const ink = body => `<g fill="none" stroke="#fff" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${body}</g>`;
const solid = body => `<g fill="#fff" stroke="none">${body}</g>`;

export const fileKindIcons = {
  // Word: the W is the fastest read at small sizes.
  'file-word': page + ink('<path d="M8.6 13l1.3 4.3 1.6-3 1.6 3 1.3-4.3"/>'),
  // Excel: a crossing X, as the formula bar shorthand.
  'file-excel': page + ink('<path d="M9.4 13l5.2 5M14.6 13l-5.2 5"/>'),
  // PowerPoint: a P whose bowl doubles as the slide.
  'file-powerpoint': page + ink('<path d="M10 18.2v-5.4h2.4a1.8 1.8 0 0 1 0 3.6H10"/>'),
  // PDF: a D, kept apart from PowerPoint by hue as well as shape.
  'file-pdf': page + ink('<path d="M9.7 18.2v-5.4h1.7a2.7 2.7 0 0 1 0 5.4H9.7"/>'),
  // Anything unclassified (txt and friends): plain text lines.
  'file-document': page + ink('<path d="M9 13.2h6M9 15.8h6M9 18.4h3.6"/>'),
  'file-image': page + solid('<circle cx="10" cy="13.4" r="1.3"/>') + ink('<path d="M8.6 18.6l3.1-3.4 2.1 2.3 1.6-1.6 2 2.1"/>'),
  'file-archive': page + ink('<path d="M12.5 12.6v1.5M12.5 15.3v1.5M12.5 18v1.5"/>'),
  'file-video': page + solid('<path d="M10.3 12.6l5.1 3.5-5.1 3.5z"/>'),
  'file-audio': page + solid('<circle cx="10.5" cy="17.3" r="1.6"/>') + ink('<path d="M12.1 17.3v-5.6l4.2-1.1v5.2"/>'),
  'file-code': page + ink('<path d="M10.7 13.2l-2.2 2.7 2.2 2.7M14.3 13.2l2.2 2.7-2.2 2.7"/>'),
};
