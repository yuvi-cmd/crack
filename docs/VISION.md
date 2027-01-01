# Vision v0.0.3 container delivery (panel-licensed)

This panel now speaks Vision's container-delivery v2 protocol. Vision
(`com.google.androidx`, versionCode 1, buildId
`00d643e853fcbde65869a7c7072189a68708262f233ac30e8bd207706ae78e6c`) points
at this Worker's base URL and downloads its `container.jar` from here.

## Public endpoints (POST, JSON)

| Endpoint | Purpose |
| --- | --- |
| `POST /v2/challenge` | Issues `{id, challenge}` (64-hex id, 32-byte base64 challenge) |
| `POST /v2/authorize` | Verifies hardware ECDSA proof over `vision-container-auth-v2`, returns 64-hex bearer token + RSA-signed manifest |
| `POST /v2/container` | Requires `Authorization: Bearer <token>` + download proof, returns the exact `container.jar` bytes |
| `GET /v2/status` | Public readiness probe (build id, container ready, license ready) |

The manifest is signed with RSASSA-PKCS1-v1_5/SHA-256 using a key generated
from `/sdk/vision` and stored in D1 (`vision_settings` /
`vision_containers`). No key is compiled into the Worker source.

## License enforcement

- `/v2/authorize` and `/v2/container` fail closed unless the panel is active,
  maintenance is off, and at least one unexpired `api_keys` row exists
  (override with `vision_require_key=0` for development).
- `container.jar` (`com.visionpro.runtime.ContainerEntry`) verifies the
  clipboard license key against `POST /apk/connect/YUVI_001` using the
  `APK_TOKEN_SALT` token contract (`MD5("PUBG-" + key + "-" + serial + "-" +
  OT5A4FX3TC4NLXYR)`). Device serial = `vision-<ANDROID_ID>`.
- The same `api_keys`, `key_devices`, expiry, block and maintenance gates
  from `src/backend/connect.js` apply.

## Admin setup (`/sdk/vision`, owner only)

1. Generate (or import) the RSA manifest key.
2. Upload the DEX-only `container.jar` (`classes*.dex` only, <= 25 MiB).
3. **Allowed APK certs** is the SHA-256 of the AndroidKeyStore attestation
   leaf certificate (rotates per launch), so leave it empty unless you pin a
   known cert.
4. Generate a panel key from `/generate` and copy it to the clipboard before
   starting Vision.

`/api/vision/{status,keys,settings,container}` provides the same operations
for automation. Private keys are never returned by the API.

## Patched Vision client

`vision_re/patch_vision.py` + `vision_re/build_patched.py` produce a signed
copy of Vision with:

- delivery URL -> `https://crack.itsalihasan75.workers.dev` (AES-GCM
  protected string re-encrypted with the original key),
- pinned manifest RSA public key -> the panel's public key,
- original signing-cert and APK inventory seal checks neutralised so the
  re-signed build can start.

The auto-deployed Worker is `crack` (`crack.itsalihasan75.workers.dev`);
`panel.itsalihasan75.workers.dev` is bound to an older Worker script and must
be pointed to `crack` to use the old URL.

The original `Vision-(v0.0.3).apk` is never modified.
