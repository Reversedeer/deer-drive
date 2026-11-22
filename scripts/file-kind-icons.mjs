/** Filled SVG artwork shared by the shipped sprite and the asset builder. */
const page = '<path fill="currentColor" stroke="none" d="M6 2h8l6 6v12.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 20.5V4a2 2 0 0 1 2-2Z"/><path fill="#fff" fill-opacity=".36" stroke="none" d="M14 2v5a1 1 0 0 0 1 1h5Z"/>';
const ink = body => `<g fill="none" stroke="var(--file-mark-ink,#fff)" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">${body}</g>`;
const solid = body => `<g fill="var(--file-mark-ink,#fff)" stroke="none">${body}</g>`;

export const folderIcon = '<path fill="currentColor" stroke="none" d="M2 6.5A2.5 2.5 0 0 1 4.5 4H9l2.5 2.5h8A2.5 2.5 0 0 1 22 9v9a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 18Z"/><path fill="#fff" fill-opacity=".25" stroke="none" d="M2 6.5A2.5 2.5 0 0 1 4.5 4H9l2.5 2.5h8A2.5 2.5 0 0 1 22 9H2Z"/>';

export const fileKindIcons = {
  'file-word': page + ink('<path d="m7.3 11.8 1.9 6.2 2.8-4 2.8 4 1.9-6.2"/>'),
  'file-excel': page + ink('<path d="M8.4 11.5 15.6 18.5M15.6 11.5 8.4 18.5"/>'),
  'file-powerpoint': page + ink('<path d="M7.5 11.4h9v5.4h-9zM12 16.8v2m-1.9 0h3.8m-4.4-4.3 1.5-1.3 1.5 1 2.1-1.5"/>'),
  'file-pdf': page + ink('<path d="M8.2 18.4c-1.8.8-.5-1.3.6-1.8 1.9-.9 5.4-1.8 6.9-1.3 1.7.6.9 1.9-.6 1.3-1.6-.6-3.4-2.7-3.7-4.5-.2-1.4.8-1.9 1.1-.6.4 1.8-1.6 5.5-4.3 6.9Z"/>'),
  'file-document': page + ink('<path d="M8 12h8m-8 3.3h8m-8 3.3h5"/>'),
  'file-image': page + solid('<circle cx="10" cy="12.4" r="1.25"/>') + ink('<path d="m7.5 18.7 3.2-3.6 2.1 2.1 1.9-2.3 1.8 2.2v1.6Z"/>'),
  'file-archive': page + ink('<path d="M10.4 10.8h1.5m0 2h1.5m-3 2h1.5"/><rect x="10.5" y="16.8" width="3" height="2.6" rx=".6"/>'),
  'file-video': page + solid('<path d="M9.3 11.2a.55.55 0 0 1 .85-.45l6 3.85c.38.24.38.8 0 1.04l-6 3.85a.55.55 0 0 1-.85-.45Z"/>'),
  'file-audio': page + solid('<ellipse cx="10.2" cy="17.6" rx="2.1" ry="1.6"/>') + ink('<path d="M12.3 17.6v-6l3.6 1.2"/>'),
  'file-code': page + ink('<path d="m10 12.1-2.7 2.9 2.7 2.9m4.1-5.8 2.6 2.9-2.6 2.9m-.9-6.2L11 18.3"/>'),
};
