# Labdrop

## Admin dashboard

Set `ADMIN_PIN` (or `ADMIN_PASSWORD`) and a unique, random `ADMIN_SESSION_SECRET` of at least 32 characters in Vercel. The dashboard is at `/admin`; its HttpOnly session cookie expires after eight hours. Keep `SUPABASE_SERVICE_ROLE_KEY` server-side and configure it with the Supabase URL and storage bucket as usual.

Site settings are stored as `_labdrop_settings.json` in the configured Storage bucket. The admin dashboard manages drop metadata and those settings; new uploads inherit the configured default expiry, and expired drops are rejected when opened.