# Brand

Seetiyo's name comes from *seeti*, the whistle a Tamil cinema crowd lets out when the hero walks on screen. The logo is that whistle, with a play button in its chamber and three sound lines.

## Colours

The pages' palette is Kanchi silk: the aubergine, ruby and zari gold of a Kanchipuram sari, and jasmine ivory.

| Name | Hex | Use |
|---|---|---|
| Zari gold | `#E3B04B` | The whistle, the app icon's tile, the main buttons, the woven border along the dark bands |
| Aubergine | `#160C14`, `#1E1018` | The page in dark mode and the apps' background; the whistle on the icon, the lettering and text in light mode, and text on gold |
| Jasmine ivory | `#FBF3E4` | The page in light mode; the lettering and text in dark mode |
| Silk ruby | `#9E1B3F`, `#8E1838` | The glow behind the bands; links in light mode |

The other colours of the pages (lines, quiet text, warnings) are at the top of `public/configure/page.css`, for dark and light mode.

## Type

The big headings on the pages (the setup page's top, section titles, page titles) are Baloo 2 ExtraBold, the logo's typeface: `public/fonts/baloo2-800-latin.woff2`, Latin letters only (about 19 KB), from Google Fonts, under the SIL Open Font Licence (`public/fonts/OFL.txt`). Everything else is the device's own font. Sizes come from one scale at the top of `public/configure/page.css` (`--fs-xs` to `--fs-hero`); add a size there rather than in a rule.

## Files

Everything is in `public/`, and the server serves each file at its path there (`public/brand/logo.png` is `/brand/logo.png`). The SVG files are the originals; the PNG and ICO files were exported from them.

| File | What it is |
|---|---|
| `brand/logo.svg`, `brand/logo.png` (256 px) | App icon: the aubergine whistle on a rounded gold tile. The PNG is the logo in each app's list of addons. |
| `brand/mark.svg` | The whistle alone, in gold |
| `brand/lockup-dark.svg` | Whistle and name for dark backgrounds: the name in ivory |
| `brand/lockup-light.svg` | Whistle and name for light backgrounds: the name in aubergine |
| `brand/background.svg`, `brand/background.png` (1920×1080) | Background on the addon's page in the apps |
| `brand/tmdb.svg` | Not ours: TMDB's approved short logo, unmodified, from themoviedb.org/about/logos-attribution. TMDB's terms require it beside the TMDB notice and smaller than Seetiyo's logo (docs/provider-register.md). |
| `favicon.ico` (16, 32, 48 px), `favicon.svg` | Browser tab icon. At 16 px the sound lines are left out. |
| `apple-touch-icon.png` (180 px) | Home-screen icon on iPhones and iPads (square: iOS rounds the corners) |
| `brand/share.jpg` (1200×630) | The picture a shared link to the setup or help page shows (WhatsApp, Telegram, Reddit, X): the lockup, the line "Cinema, right on your home screen.", the public server's address and twelve posters from the Latest Tamil and dubbed rows. Made from the design canvas by rendering it in a browser; the pages name it in their `og:image` tags (src/api/page-shell.js). |

The name in the lockups is set in Baloo 2 ExtraBold (SIL Open Font Licence) and turned into outlines, so no font file is needed to show it.

Apps cache these files for a day. After changing one, give apps a day to pick it up, or rename the file.
