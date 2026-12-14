# LifeForge

*Build yourself. Build together.* An RPG-inspired, gamified life system (formerly "Character Wheel").

Live at **https://lifeforge.web.app** (Firebase Hosting). The old GitHub Pages address shows a "we've moved" notice.

Your Life OS character sheet as an installable app. Log quests, earn XP, level up the 8 areas of your Wheel of Life, play it with a **group** that votes on custom quests, and sync it across your own devices with an **account**.

New characters get a three-step tutorial. Preview the XP from an activity or log it privately, then see the change on the character wheel. Skip at any point, resume an unfinished tutorial from Sheet, or replay from **Me → Getting started**.

## What's in it
| Tab | What it does |
|---|---|
| **Sheet** | Level, rank, class and streak, the character wheel (radar), stat bars per area, a 20-week habit heatmap, and a weekly 1–10 check-in drawn as a dashed overlay |
| **Quests** | Today's daily-habit checklist (feeds the streak), quests per area with a visibility choice, custom quests, and a log book with private notes and undo |
| **Group** | Create or join a group by invite link. See each member's shared wheel, shared quests and recent shared entries. The **Council** is where custom quests get voted on |
| **Me** | Profile, accent colour, **account** (sync between devices), categories and their quests, backup export/import, theme, install |

The rules come from the vault's `90 System/Scripts/character/view.js`:
- Daily habits are +1 each. Catch-up is +3, dev task +5, assignment +10, book +20, essay +25.
- Overall level needs 100 XP, then 25 more per level.
- Each area levels on its own: 20 XP, then 10 more per level.
- The streak counts days with at least 3 daily habits done.
- Your class is the archetype of your strongest area. Two close leaders make a hybrid (e.g. `Scholar-Artificer`), and an even wheel makes a `Polymath`.

## Groups and the council
- Standard quests (the defaults at their default XP) count straight away.
- A **new shared quest**, an **XP change** or a **one-off custom entry** is a proposal. It earns 0 XP (shown as "+X pending") until the group decides.
- Majority of the whole group decides, and the proposer counts as a yes. Alone in a group, a proposal waits for someone to join.
- The agreed XP is the **median** of the proposer's XP and every approver's suggested XP. A rejected quest's entries are void.
- Voters are fixed when the proposal is made. If someone leaves without voting they stop counting, and votes already cast stand.
- These rules are enforced by `firestore.rules`: you can only write your own profile and entries, only vote with your own vote, never on your own proposal, and XP is limited to 1–100.

## Privacy model
| Who | Sees |
|---|---|
| Your group | Name, motto, accent colour, wheel and levels from shared XP, shared quests and their status, shared entries from the last 30 days (name, area, XP, date). **Only me** entries, notes and portraits stay private. |
| Your other devices (account) | Everything, including private notes |
| Anyone else | Nothing. A group can only be read by its members, and joining needs the invite secret |

Without an account, data lives only in this browser (`localStorage`), so export a backup now and then (Me → Data).
With an account, your data is stored under `users/<your id>` in the Firebase project, which only your signed-in account can read. As with any cloud service, the Firebase project owner (whoever runs `setup-firebase.ps1`) could technically see stored data in the Firebase console.

## Accounts (sync between devices)
Me → Account → **Create account** (email + password). This upgrades your current identity, so your group membership and votes stay.
On another device, choose **Sign in** (or Me → Account → Sign in). If that device already has entries, you choose to add them to your account or discard them.
Changes sync live in both directions and work offline (they sync when you're back online). **Sign out** erases this device's copy; the account keeps everything. **Forgot password?** sends a reset email.

## Reminders and notifications

Choose a daily time on Sheet or Quests, or open **Me → Daily reminder** later. Import the generated calendar event and enable its alert. The event repeats at local time while LifeForge is closed. Change its time or remove the series in your calendar.

**Group → Notifications** keeps recent proposals and votes from other members. The Group badge shows unread activity, or outstanding votes once notifications have been read. Read status is saved per device and group.

Choose **Only me** when logging an entry or adding a reusable quest. It earns personal XP immediately. The group wheel, image card, quest list, feed, and council exclude that progress. Signed-in users can still access it on their own devices.

## Turn on Groups and Accounts (one-time)
The app works solo with no setup. Groups and accounts need a free Firebase project (the Spark plan is enough):
```powershell
./setup-firebase.ps1                    # login, create project + web app, write js/firebase-config.js, create Firestore, deploy rules
./setup-firebase.ps1 -ProjectId my-id -Location eur3   # reuse a project / pick a region
```
The script opens the Firebase console at the end. Enable **Anonymous** and **Email/Password** under Authentication → Sign-in method. Then run `./deploy.ps1`.
The values in `js/firebase-config.js` are public by design. Security comes from `firestore.rules`. To change the rules later: `npx firebase-tools@13 deploy --only firestore:rules`.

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
1. Bump `CACHE` in `sw.js` (e.g. `v2.1.1`). Without this, installed apps keep the cached version.
2. Run `git commit -am "..." ; git push`. Open apps will show a "new version ready" toast.

## Develop
```powershell
npm test          # engine unit tests (node --test)
npm run serve     # http://localhost:8080
npm run icons     # regenerate icons
npx firebase-tools@13 emulators:start --only auth,firestore --project demo-character-wheel
# then open http://localhost:<port>/?emulator to use the local emulators instead of Firebase
```
No build step: plain ES modules. Files:
- `js/engine.js`: levels, streak, council decisions (pure, tested)
- `js/store.js`: storage and data repair
- `js/sync.js`: Firebase (groups, votes, accounts), loaded lazily
- `js/merge.js`: merging a device into an account (pure, tested)
- `firestore.rules`: who can read and write what
- `js/app.js`: UI
- `js/wheel.js`: radar SVG
- `js/card.js`: image card
- `js/defaults.js`: categories and quests

## Possible next steps
- Delete-my-account button (today: the project owner can delete `users/<id>` in the console).
- An Obsidian bridge: import daily-note habit properties (`word`, `exercise`, `study`, `reach_out`, `journal`) from the vault.
