# LMS (placeholder name)

Simple LMS: create a space, share its join code, post announcements, and hand out assignments with submissions.
Stack: Node.js + Express, MySQL (Aiven), plain HTML/CSS/JS (Inter font). Tables are created automatically on start.

## Files
- `server.js` all API routes
- `db.js` database connection and table setup
- `public/style.css` all styling and colors (edit the variables at the top)
- `public/app.js` shared helpers and the app name (`APP_NAME`)
- `public/*.html` pages: login, dashboard, space, assignment

## Run locally
1. `npm install`
2. Copy `.env.example` to `.env` and fill in your Aiven details
3. `npm start`, then open http://localhost:3000

## Deploy (free)
1. Aiven: open your MySQL service and copy host, port, user, password, and database name (`defaultdb`).
2. Push this folder to GitHub (`.env` is ignored by `.gitignore`).
3. Render: New > Web Service > pick the repo. Build command `npm install`, start command `npm start`, free instance.
4. In Render > Environment, add `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, and `JWT_SECRET` (any long random string).
5. Keep it awake: point a free pinger such as UptimeRobot at `https://your-app.onrender.com/health` every 5 minutes.

## How roles work
- The space creator is the admin: posts assignments, sees all submissions and who has not submitted.
- Everyone in a space (including admin) can post announcements. Authors and the admin can delete them.
- Members submit text, a link, and/or files to an assignment and can resubmit. New files replace the old ones.

## File uploads
Up to 5 files per post, 10 MB each (change `MAX_MB` and `ALLOWED` at the top of `server.js`). Files are stored in the database
because Render's free disk is not permanent. Allowed: PowerPoint, Word, Excel, PDF, images, txt, zip.
Only space members can download files, and submitted work is visible only to the admin and the person who submitted it.

## Not included yet
Leaving or deleting a space, editing assignments, grading.
