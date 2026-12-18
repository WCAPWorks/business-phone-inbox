# Brand

Business Phone Inbox is published by WCAP Works Inc. For guidance on identifying the software and crediting its source, see [Names and logos](../TRADEMARKS.md).

## Mark

The app icons are in `public/icons/`. The maskable icon leaves space around the symbol so devices can display it in different shapes. Notifications use `badge-96.png`.

## Color

| Token | Light | Dark | Contrast / Role |
| --- | --- | --- | --- |
| brand (Signal Pine) | `#0e7c5b` | `#35c48d` | `5.18:1` on `#ffffff` (AA normal text & UI) |
| deep-pine (Cradle) | `#0b684c` | `#28b884` | `6.78:1` on `#ffffff` / `7.71:1` on `#090d0b` |
| signal-emerald (Dialogue) | `#169a70` | `#5fe2b3` | `3.57:1` on `#ffffff` (non-text graphic accent only; never normal body text) |
| brand-pressed | `#0a6650` | `#2ba87a` | Interactive pressed states |
| background | `#f5f5f7` | `#000000` | Application canvas |
| surface-solid | `#ffffff` | `#1c1c1e` | Elevated cards and sheets |
| text-primary | `#111113` | `#f5f5f7` | Application body text |
| pine-ink (Brand Wordmark) | `#111513` | `#f4f7f5` | `17.07:1` on `#f4f7f5` / `18.13:1` on `#090d0b` |

App-icon tile surfaces use the restrained `#118E68 -> #084E39` gradient exclusively; marketing wordmarks and UI surfaces remain flat. Workspace accent presets (`lib/branding.ts`) let operators customize their own workspace colour while keeping the core product identity Signal Pine.

Semantic tokens (danger, success, separators, bubbles) live in `app/globals.css` and switch with system appearance or the explicit Settings → Appearance choice (`data-theme`).

## Type & motion

- **Brand wordmark & marketing assets:** Inter Variable (SIL Open Font License 1.1), `wght 650`, `opsz 32`, `-0.020em` tracking, casing **Business Phone Inbox**.
- **In-application UI:** Platform system font stack (`-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", system-ui, sans-serif`), no external webfonts to load or license.
- **Motion tokens:** fast `100ms`, standard `180ms`, sheet `300ms` with iOS/spring easings; honor `prefers-reduced-motion` at the OS level and keep effects off the critical path.

## Rebranding an install

Rename in `lib/constants.ts` (`APP_NAME`, `APP_SHORT_NAME`, `APP_ID`, descriptions), replace `public/icons/*` and `scripts/render-brand-icons.py` (regenerate with `npm run icons` after editing the SVGs), and adjust the brand tokens in `app/globals.css`. Keep the legal files (`LICENSE`, `NOTICE`, `TRADEMARKS.md`) truthful for your fork.
