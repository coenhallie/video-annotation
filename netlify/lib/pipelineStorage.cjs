// Helpers shared by the Netlify functions that reach a pipeline project's
// objects in storage: aws-storage (the video and the data export, for the
// browser) and pipeline-labels-background (the data export, read whole to find
// its labels). Moved here from aws-storage.cjs unchanged, so both answer the
// same questions the same way: which object an id names, whether the caller
// can see it, and what the object is.
//
// Outside netlify/functions on purpose: Netlify treats every top-level entry
// of that directory as a function.

// An allowlist, not a blacklist: this excludes '/', '..', '%' and every other
// path-bearing character by construction. Every aws:* video id in the database
// is a UUID, so this rejects no valid id.
const OUTPUT_VIDEO_ID = /^[A-Za-z0-9_-]+$/;

function keyFor(kind, outputVideoId) {
  if (kind === 'video') {
    return 'pipeline-output/' + outputVideoId + '/streams/generated.mp4';
  }
  const template = process.env.AWS_PIPELINE_DATA_KEY;
  if (!template) return null;
  return template.split('{id}').join(outputVideoId);
}

/** The Lambda storage API's URL for one object, its whole path one encoded segment. */
function storageUrl(lambdaBaseUrl, filepath) {
  return lambdaBaseUrl + '/api/v1/storage/' + encodeURIComponent(filepath) + '/no-redirect';
}

/**
 * Pull the presigned URL out of whatever shape the Lambda answered with:
 * a bare string, a quoted JSON string, or an object under one of several keys.
 */
function extractUrl(text) {
  try {
    const data = JSON.parse(text);
    if (typeof data === 'string' && data.startsWith('http')) return data;
    if (data && typeof data === 'object') {
      const url =
        data.url || data.signedUrl || data.downloadUrl || data.presignedUrl || data.link || data.href;
      if (url) return url;
      if (data.data) {
        const nested = data.data;
        const nestedUrl =
          typeof nested === 'string' ? nested : nested.url || nested.signedUrl || nested.downloadUrl;
        if (nestedUrl) return nestedUrl;
      }
    }
  } catch (err) {
    // Not JSON. Fall through to the plain-text case.
  }
  const trimmed = String(text).trim();
  return trimmed.startsWith('http') ? trimmed : null;
}

/**
 * Learn an object's size and whether it can be read in byte ranges.
 *
 * Done here rather than in the browser for two reasons. A presigned URL is
 * signed for one HTTP method, so a HEAD against a playback URL fails signature
 * verification. And `Content-Range` and `Accept-Ranges` are not CORS-safelisted,
 * so a browser could not read them off a cross-origin response anyway. Server
 * side, neither restriction exists.
 *
 * A 206 answers both questions at once: `Content-Range: bytes 0-0/<size>` gives
 * the total. A 200 means the server ignored the Range header, so the object has
 * to be read whole. A Content-Encoding makes byte offsets refer to the encoded
 * stream, which is useless to a line-oriented reader, so that counts as no
 * range support either.
 *
 * The ETag, when the answer carries one, tells one version of an object from
 * another of the same size: the label scan keys its stored list on both.
 */
async function probeObject(url) {
  const res = await fetch(url, { headers: { Range: 'bytes=0-0' } });
  if (!res.ok) return null;

  const encoded = Boolean(res.headers.get('content-encoding'));
  const etag = res.headers.get('etag') || null;

  if (res.status === 206) {
    const match = /\/(\d+)\s*$/.exec(res.headers.get('content-range') || '');
    // A 206 promises a Content-Range naming the total size. If it does not
    // parse, `content-length` is just the length of the one-byte range body
    // (1), which would silently pose as the object's real size. Treat that
    // as a failed probe rather than pretend to have learned anything.
    if (!match) return null;
    return { size: Number(match[1]), acceptsRanges: !encoded, etag };
  }

  const size = Number(res.headers.get('content-length') || 0);
  return { size, acceptsRanges: false, etag };
}

/**
 * Netlify lowercases event headers, but nothing in the contract guarantees it,
 * and here a missed header degrades a signed-in caller to anonymous.
 */
function headerValue(headers, name) {
  const target = name.toLowerCase();
  for (const key of Object.keys(headers || {})) {
    if (key.toLowerCase() === target) return headers[key];
  }
  return undefined;
}

/**
 * A JWT is three base64url segments. Only the payload's `role` claim is read,
 * and only as a configuration sanity check, so no signature verification is
 * needed or attempted here.
 */
function keyRole(key) {
  try {
    const payload = JSON.parse(
      Buffer.from(String(key).split('.')[1], 'base64url').toString('utf8')
    );
    return payload.role;
  } catch (err) {
    return null;
  }
}

/**
 * Ask the database one question: can this caller see this video?
 *
 * The caller's own credentials are forwarded, so PostgREST verifies the JWT and
 * applies the `videos` SELECT policy. For a row that exists, the answer this
 * produces matches the app's own rule and cannot drift from it.
 *
 * That is weaker than "authorized" sounds, though: the row itself is
 * caller-creatable. `findOrCreateOutputVideo` creates it before requesting the
 * URL, precisely so this check passes on first ingest - but that means any
 * signed-in caller who knows an outputVideoId can create the row this function
 * then finds visible. There is no signed-in shortcut in this function, but the
 * effective rule enforced end-to-end is "a session plus knowledge of the id",
 * not verified ownership. See
 * docs/superpowers/specs/2026-08-19-aws-proxy-auth-design.md sections 5 and 11.
 *
 * Returns 'allow', 'deny' or 'error'. Throws only on a network or parse failure,
 * which the caller turns into 502.
 */
async function checkVisibility(outputVideoId, supabaseUrl, anonKey, authHeader) {
  const url =
    supabaseUrl + '/rest/v1/videos?select=id&videoId=eq.aws:' + outputVideoId;
  const ask = (auth) =>
    fetch(url, { headers: { apikey: anonKey, authorization: auth } });

  let res = await ask(authHeader || 'Bearer ' + anonKey);

  // A forged, malformed or expired token makes PostgREST answer 401. Retry as
  // anonymous rather than rejecting, so a share-link viewer whose session lapsed
  // can still play a public video.
  //
  // Deliberately narrow to 401, not any non-ok status: a transient 5xx during a
  // legitimate first ingest would otherwise retry as anonymous, get an empty
  // result, and 403 the video's own owner - who the client then reacts to by
  // deleting the row it just created. Any other non-ok falls through to 'error'
  // below, which is the truthful answer for a real failure.
  if (res.status === 401 && authHeader) {
    res = await ask('Bearer ' + anonKey);
  }
  if (!res.ok) return 'error';

  const rows = await res.json();
  return Array.isArray(rows) && rows.length > 0 ? 'allow' : 'deny';
}

module.exports = {
  OUTPUT_VIDEO_ID,
  keyFor,
  storageUrl,
  extractUrl,
  probeObject,
  headerValue,
  keyRole,
  checkVisibility,
};
