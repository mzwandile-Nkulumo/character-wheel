# Character Wheel

Your Life OS character sheet as an installable app. Log quests, earn XP, level up the 8 areas of your Wheel of Life, and share your character with friends **without sharing what you logged**.

## What's in it
| Tab | What it does |
|---|---|
| **Sheet** | Level, rank, class and streak, the character wheel (radar), stat bars per area, a 20-week habit heatmap, and a weekly 1–10 check-in drawn as a dashed overlay |
| **Quests** | Today's daily-habit checklist (feeds the streak), one-tap quests per area, custom quests, and a log book with private notes and undo |
| **Party** | A live preview of your share card, share by link or image, add friends, and compare wheels |
| **Me** | Profile and portrait, edit/add/reorder categories and their quests, backup export/import, theme, install |

The rules come from the vault's `90 System/Scripts/character/view.js`:
- Daily habits are +1 each. Catch-up is +3, dev task +5, assignment +10, book +20, essay +25.
- Overall level needs 100 XP, then 25 more per level.
- Each area levels on its own: 20 XP, then 10 more per level.
- The streak counts days with at least 3 daily habits done.
- Your class is the archetype of your strongest area. Two close leaders make a hybrid (e.g. `Scholar-Artificer`), and an even wheel makes a `Polymath`.

## Privacy model (why friends can't see your entries)
There is no server. Everything you log is stored only in your browser (`localStorage`).
A share link looks like `https://<you>.github.io/character-wheel/#c=<code>`. The code is just your name, motto, levels per area, rank, class, XP and streak (plus weekly self-ratings if you opt in). Quest names, notes and history are never encoded. The part after `#` is never sent to any server, not even GitHub's.
Links are **snapshots**. Share again after levelling up so friends see your new wheel. Opening a newer link from the same friend updates their card.

Because data is local, **export a backup** now and then (Me → Data). It's also how you move to a new phone.

## Deploy to GitHub Pages
Requires the GitHub CLI (`gh auth login`). From this folder in PowerShell:
```powershell
./deploy.ps1                 # creates public repo "character-wheel", pushes, enables Pages
./deploy.ps1 -Repo my-wheel  # custom repo name
```
The site goes live at `https://<your-username>.github.io/<repo>/` within 1–2 minutes. Open it on your phone, then:
- **Android/Chrome:** Me → Install app.
- **iPhone/Safari:** Share → Add to Home Screen.

### Updating after changes
1. Bump `CACHE` in `sw.js` (e.g. `v1.0.1`). Without this, installed apps keep the cached version.
2. Run `git commit -am "..." ; git push`. Open apps will show a "new version ready" toast.

## Develop
```powershell
npm test          # engine unit tests (node --test)
npm run serve     # http://localhost:8080
npm run icons     # regenerate icons
```
No build step: plain ES modules. Files:
- `js/engine.js`: levels, streak, share payload (pure, tested)
- `js/store.js`: storage and data repair
- `js/app.js`: UI
- `js/wheel.js`: radar SVG
- `js/card.js`: image card
- `js/defaults.js`: categories and quests

## Possible next steps
- Live sync for the party (e.g. Supabase or a GitHub Gist per player) so friends update without re-sharing.
- An Obsidian bridge: import daily-note habit properties (`word`, `exercise`, `study`, `reach_out`, `journal`) from the vault.
