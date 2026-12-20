# Hand & Foot Scorekeeper

A mobile- and desktop-friendly static web app for scoring the card game **Hand & Foot**, built for **GitHub Pages** with zero build steps.

## Features

- **Bulletproof Persistence**: Every keystroke, checkbox toggle, and round score is saved immediately to both `localStorage` and `IndexedDB` (with `pagehide`/`visibilitychange` flush and `navigator.storage.persist()`), so putting your phone down for hours or having the browser reload the tab will never lose your game.
- **New Game**: Choose player count (2–8, with Teams of 2 or Individual mode) and enter team and player names.
- **Resume Game**: Start mid-game by picking any starting round (1–4) and entering each team's starting score.
- **4-Round Scoring Flow**:
  - Checkbox for which team **went out first** (`+100` pts).
  - **Team book points** for each team.
  - **Player points** for each individual player (with a mobile-friendly `+/-` toggle for negative scores).
  - **Round Scoreboard** after rounds 1–3 with standings, round breakdown, score sheet, **Next Round**, and **Finish Game** buttons.
  - **Final Scores** screen automatically shown at the end of Round 4.
- **Offline Ready**: Includes a web app manifest and service worker (`sw.js`) so you can add it to your phone's home screen.

## Deploying to GitHub Pages

1. Push the contents of this folder (`index.html`, `styles.css`, `app.js`, `manifest.json`, `sw.js`) to a GitHub repository.
2. In your repository on GitHub, open **Settings → Pages**.
3. Under **Build and deployment → Source**, choose **Deploy from a branch**.
4. Select `main` and `/ (root)`, then click **Save**.
5. Your scorekeeper will be live at `https://<your-username>.github.io/<repo-name>/`.
