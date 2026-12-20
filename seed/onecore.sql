-- OneCore gateway settings (auto-applied on deploy by the GitHub Actions
-- "Deploy panel" workflow: wrangler d1 execute DB --remote --file=seed/onecore.sql).
-- Idempotent: existing rows win (DO NOTHING on conflict), so panel-side
-- edits are never clobbered by a redeploy. The same defaults also live in
-- wrangler.toml [vars] (ONECORE_UPSTREAM_*), which the worker falls back
-- to when a row is absent — manual SQL is never required.
INSERT INTO mod_settings (setting_name, setting_value, panel_code) VALUES
  ('onecore_upstream_key', 'PERSONAL KEY', 'YUVI_001'),
  ('onecore_upstream_url', 'https://featurestic-shield-panel.vercel.app/s/cKQIENcUVWOkuhlW', 'YUVI_001'),
  ('onecore_upstream_device', 'c43c546e9574f773', 'YUVI_001')
ON CONFLICT(setting_name, panel_code) DO NOTHING;
