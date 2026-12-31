-- One live credential per parcel. Expiration is evaluated by the service at
-- redemption time; it is deliberately not part of this predicate.
CREATE UNIQUE INDEX pickup_credentials_one_active_per_parcel
  ON pickup_credentials(parcel_id)
  WHERE revoked_at IS NULL AND redeemed_at IS NULL;

ALTER TABLE pickup_credentials
  ADD CONSTRAINT pickup_credentials_token_hash_nonempty CHECK (length(token_hash) >= 64);
