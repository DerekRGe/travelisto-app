/**
 * The mark that leads a problem's words (DESIGN.md, The Problem Rule): the warning triangle, as a CSS `url()` to draw as a mask in the
 * words' own ink. The app's stylesheet holds the same value as `--problem-mark` (src/index.css); the sign-in pages, which have no
 * stylesheet of their own, write it from here (worker/sign-in-pages.ts). problem.test.ts keeps the two the same.
 */
export const PROBLEM_MARK = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2.25' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3'/%3E%3Cpath d='M12 9v4'/%3E%3Cpath d='M12 17h.01'/%3E%3C/svg%3E")`;
