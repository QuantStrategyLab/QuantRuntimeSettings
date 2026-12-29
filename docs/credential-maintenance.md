# IBKR report token maintenance

Settings shows connection information. The `ibkr_flex` expiry belongs to
the shared credential. A registered date records operator input and cannot
prove the token still works.

Read `GET /api/credential-maintenance` before changing an expiry. Use a
timezone-aware instant and the metadata revision. The server stores UTC.
Only an administrator can save through `POST /api/credential-maintenance`.
On a conflict, read the latest state before trying again. Saving the same
expiry preserves the revision and delivery history.

The internal maintenance routes support read, claim and acknowledgement
with a separate machine credential. An unknown expiry requires attention.
The Cloud Run digest does not call the reminder claim or acknowledgement
routes. Do not rely on a reminder to verify renewal.

## Rotation

`/api/credential-rotation/` separates staging, finalization and cancellation.
Writes require owner authorization, a same-origin request and step-up
verification. Staging leaves the earlier version enabled. Verify downstream
consumers before confirming finalization. Cancellation disables only the
newly staged version.

An uncertain result blocks further writes until reconciled. Check status
before retrying. Keep credentials, verification codes and expiry records out
of logs, screenshots and Git. See [the rotation handler](../web/strategy-switch-console/secretRotation.js).
