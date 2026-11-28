# ADYAMOVE — Full-stack starter

A responsive movies + web-series web app with:
- User registration and login (JWT + bcrypt)
- Admin dashboard for adding, publishing, unpublishing and deleting titles
- Uploading your own/licensed MP4, WebM, OGG or MOV videos
- Official/external HTTP(S) video source URLs
- Browser video player with range requests for uploaded files
- Search, language filters (Kannada, Telugu, Tamil, Hindi, English), movie/series filter
- Per-user watchlist
- SQLite database; data persists locally

## Requirements
- Node.js 20 or newer
- npm

## Run locally
1. Extract the ZIP.
2. Open a terminal in the `adyamove` folder.
3. Install packages:
   ```bash
   npm install
   ```
4. Copy `.env.example` to `.env`.
5. Change `JWT_SECRET` to a long random secret. Set a strong `ADMIN_PASSWORD` and your admin email.
6. Start:
   ```bash
   npm start
   ```
7. Visit `http://localhost:3000`.

The first run creates the admin user from `.env` if the database has no users. Sign in with that email/password.

## Add content
Sign in as admin. The Admin link appears in the navigation.
- Fill in title, type, language, metadata.
- Add a poster image URL (optional).
- Either upload a video file you own / have permission to stream, or provide an official video URL that allows embedding/direct playback.
- Click Publish title.

External provider URLs may block playback due to DRM, CORS, hotlink restrictions, or provider terms. Do not bypass DRM, access controls, paywalls, or geo-restrictions. Use official APIs/embed players where required and only stream content you own, licensed, public-domain, or otherwise authorized to use.

## Important production work before public launch
This is a working local starter, not a production streaming service. For deployment:
- Use HTTPS and a managed database / backups.
- Store large videos in object storage/CDN, not on the app server disk.
- Add email verification, password reset, stronger admin account management, audit logs and CSRF/origin protections as appropriate.
- Add upload scanning, quotas, content moderation, copyright/takedown process and signed media URLs.
- Use HLS/DASH packaging and a licensed video delivery provider for adaptive streaming.
- Configure CORS/CSP for your real poster/video domains.
- Do not expose the admin password or `.env`.
- Review local laws, privacy requirements and licenses for every video and poster.

## Project structure
```
adyamove/
  public/
    index.html
    styles.css
    app.js
  uploads/
  data/                 # created automatically
  server.js
  package.json
  .env.example
```
