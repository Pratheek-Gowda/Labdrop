# Labdrop

## Admin dashboard

Set `ADMIN_PIN` (or `ADMIN_PASSWORD`) and a unique, random `ADMIN_SESSION_SECRET` of at least 32 characters in Vercel. The dashboard is at `/admin`; its HttpOnly session cookie expires after eight hours. Keep `SUPABASE_SERVICE_ROLE_KEY` server-side and configure it with the Supabase URL and storage bucket as usual.

Site settings, admin audit history, and drop metadata are stored as JSON objects in the configured Storage bucket. The admin dashboard manages those settings and drop metadata; new uploads inherit the configured default expiry, and locked, flagged, or expired drops are rejected when opened. Optional upload browser, region, and IP metadata is only shown in the authenticated dashboard.

Set `SUPABASE_STORAGE_CAP_MB` to show a used-versus-cap storage meter; when unset, the dashboard displays usage without a configured cap. Admin file previews and individual downloads use five-minute signed URLs. ZIP downloads are limited to 250 MB per drop.