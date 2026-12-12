# HEX ALLIANCE member table

The GitHub Pages site keeps its current public URL. Its member page is served as
static HTML, while password checks and member data are handled by a Cloudflare
Worker backed by D1. Viewing the table requires the view password; editing also
requires the separate edit password.

## Local Node setup

Requires Node.js 22.19 or newer.

```powershell
npm install
npm run setup:passwords
npm run db:migrate
npm run db:import -- "C:\path\to\member-workbook.xlsx"
npm start
```

Open `http://localhost:3000/members`. This local mode uses the Express server
and `data/hex-alliance.sqlite`; the server overrides `api-config.js` so the
page talks to the local API instead of the deployed Worker. The database,
`.env`, Cloudflare secrets, and generated import SQL are excluded from Git.

## Free Cloudflare D1 setup for GitHub Pages

The Cloudflare Workers Free plan currently includes up to 100,000 Worker
requests per day. D1 currently includes 5 GB storage, 5 million row reads per
day, and 100,000 row writes per day. Limits and pricing can change; when a free
quota is exceeded, requests can be rejected until the quota resets.

1. Install dependencies with Node.js 22.19 or newer. In the Cloudflare
   dashboard, create a D1 database named `hex-alliance-db`.
2. Put its database ID into `wrangler.jsonc`, replacing
   `REPLACE_WITH_D1_DATABASE_ID`.
3. Authenticate Wrangler and apply the initial migration:

   ```sh
   npx wrangler login
   npx wrangler d1 migrations apply hex-alliance-db --remote
   ```

4. Create two different passwords and the server-side secrets:

   ```sh
   npm run setup:cloudflare
   ```

   This writes `.cloudflare-secrets`, which is ignored by Git. In Cloudflare
   Worker settings, add the four values from that file as secrets:
   `SESSION_SECRET`, `PASSWORD_PEPPER`, `VIEW_PASSWORD_HASH`, and
   `EDIT_PASSWORD_HASH`. Never commit or share the file.
5. Generate a SQL import from the shared Google workbook, then run it once
   against the new D1 database:

   ```sh
   npm run d1:export -- "https://docs.google.com/spreadsheets/d/SPREADSHEET_ID/edit"
   npx wrangler d1 execute hex-alliance-db --remote --file "data/cloudflare-seed.sql"
   ```

   The export contains member personal data, so it is ignored by Git and must
   stay local. The SQL inserts without deleting records and will fail on
   duplicate sheet rows; do not rerun it after the table is in use.
6. Deploy the Worker:

   ```sh
   npx wrangler deploy
   ```

   Copy the `workers.dev` URL printed by Wrangler into `api-config.js`:

   ```js
   window.HAL_API_BASE = "https://hex-alliance-api.YOUR-SUBDOMAIN.workers.dev";
   ```

   Commit and push that non-secret URL. GitHub Pages will then publish the
   frontend at `https://dukapai.github.io/hex-alliance/`, including the member
   form at `/hex-alliance/members` (old `members.html` links are rewritten to
   that clean path in the address bar).

### GitHub Actions auto-deploy

The workflow in `.github/workflows/deploy-cloudflare-worker.yml` applies D1
migrations and deploys Worker changes on pushes to `main`. In GitHub repository
settings, add Actions secrets `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID`. The token needs permission to edit Workers and D1.
GitHub Pages continues publishing the static website from the branch.

## Import and privacy notes

- D1 schema migrations live in `workers/api/migrations/`; local SQLite
  migrations remain in `db/migrations/`.
- Workbook import requires `DASHBOARD`, `HEX ALLIANCE`, `HUONG_DAN`, and
  `DANH_MUC`; it imports all workbook sheets.
- The initial workbook snapshot in `data/cloudflare-seed.sql` contains member
  personal data and is not committed. The live member table is stored in
  Cloudflare D1; edits made through the website do not automatically update
  the seed file.
- Workbook status notes are preserved as notes. A separate Active/Inactive
  field drives the dashboard; only explicit out/off notes are initially
  classified as Inactive. Dashboard counts and charts refresh after edits.
- Capacity is measured from Active members assigned to each home branch, with
  55 seats per branch (330 total). Members marked as having left the guild do
  not use capacity. The dashboard shows branch fill, available seats, and any
  over-capacity count.
- Keep `.cloudflare-secrets`, `.env`, the local SQLite database, and other
  private data exports out of commits.
- The view password is read-only. The edit password elevates a view session.
  Password checks and signed, expiring sessions are handled server-side by the
  Worker. Browser CORS access is limited to the GitHub Pages origin; the API
  still enforces password authentication for non-browser requests.
- Reloading restores the view session until it expires (eight hours), but edit
  access must be unlocked again. The "Đã out quân đoàn" checkbox in the member
  form is stored independently from the original workbook note.
- On phones, members appear as compact rows; tap a row to expand its details,
  copy the game name, or edit it. Inactive members use muted gray styling.
- The "Đã đổi tên theo quân đoàn" checkbox stores `renamed_for_guild` separately
  from the original game name. Checked members display and copy `HALϟ Name`
  without duplicating an existing prefix; unchecked members keep the entered
  name. Search also matches the displayed name. Existing records default to
  unchecked. Apply the new database migration before running the updated API.
  When checked, pasting or saving collapses repeated tags (for example,
  `★HALϟ★HALϟName` becomes `★HALϟName`). Existing decorated tags are reused,
  not prepended again; the remaining name and its special characters are kept.
  The shared `member-game-name.js` formatter handles preview, display, copy,
  and API normalization. No tag is added to the stored base name.

## Community roles and in-game permissions

- `community_role` records the role in the community/box. Only one `owner`
  (Chủ quân đoàn) may exist across all six HAL branches. Community acting
  leaders and veterans are not limited by the game's slot counts.
  The global owner sees a read-only all-HAL summary instead of branch-permission
  selectors and does not occupy acting-leader/veteran game slots. Saving a
  promotion to owner with no branch assignments releases previous game slots;
  explicit branch assignments for an owner are rejected by both APIs.
- `member_game_roles` records a separate permission for each joined HAL:
  one acting leader (Quyền chủ quân đoàn), three veterans (Kì cựu), or an
  ordinary member. A member can have only one permission per HAL.
- The old `role` field is retained as reference data. The role-scope migration
  initially leaves both new scopes unconfirmed. The approved one-time backfill
  (`007_backfill_community_roles.sql`, or D1 `0007_backfill_community_roles.sql`)
  copies the five known legacy titles into blank box roles only. It preserves
  existing box assignments, original data, and all game permissions. Blank or
  unknown legacy titles stay unconfirmed; they are not demoted to ordinary
  member. Owner conflicts abort the backfill rather than choosing an owner.
  Game permissions must be assigned separately by an editor.
- These game permissions describe available in-game controls, not a ranking
  of contribution or preferential treatment. The roster shows both scopes
  separately and has a collapsible explanation with confirmed slot counts.
- The internal Instructions tab includes a plain-language example, role
  responsibilities, and a four-step appointment flow based on the
  [HAL management notice](https://drive.google.com/file/d/1URmEaPHN7nezEVN6IZgKa-4TtdoCc_Qm/view).
  It covers branch recruitment and scheduled group activity for veterans,
  cross-branch support and pinned notices for acting leaders, joining the
  management chat, helping new appointees, and protecting study/work time.
- Inactive members still hold their game slots while in the guild. Marking a
  member as out, explicitly removing a permission, or deleting the record
  releases its game slots. Leaving does not silently change the box role.
- SQLite/D1 constraints enforce the global owner and per-HAL limits inside
  each write transaction. Conflicting saves return HTTP 409 and roll back all
  changes to that member and their permissions.
- Apply local migrations `005_guild_name.sql` and `006_role_scopes.sql`, or
  D1 migrations `0005_guild_name.sql` and `0006_role_scopes.sql`, before starting
  the updated API. Deploy the API before publishing the updated member page.
