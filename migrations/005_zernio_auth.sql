-- No client-facing grants. Only the server's database role needs this schema.
CREATE SCHEMA signalnote_oauth;
REVOKE ALL ON SCHEMA signalnote_oauth FROM PUBLIC;

-- A public PKCE client can be reused by all viewers of the same redirect URI.
CREATE TABLE signalnote_oauth.clients (
  redirect_uri text PRIMARY KEY,
  client_id text,
  lease text,
  lease_until timestamptz
);

CREATE TABLE signalnote_oauth.owners (
  owner text PRIMARY KEY,
  -- Starting a new consent supersedes pending consent, not the current grant.
  state_hash text,
  verifier text,
  pending_client text,
  redirect_uri text,
  state_until timestamptz,
  client_id text,
  token_box text,
  access_until timestamptz,
  refresh_lease text,
  lease_until timestamptz
);
REVOKE ALL ON ALL TABLES IN SCHEMA signalnote_oauth FROM PUBLIC;
