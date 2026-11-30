// Netlify Function (v1 format): proxies requests to the AWS Lambda storage API.
// Using .cjs + exports.handler for maximum compatibility.
//
// The caller names a pipeline project, never a storage path. Accepting a
// caller-supplied filepath let anyone with the endpoint fetch any object the
// Lambda's API key could reach.
//
// Design: docs/superpowers/specs/2026-08-19-aws-proxy-auth-design.md

// The helpers it shares with pipeline-labels-background live in
// netlify/lib/pipelineStorage.cjs.
const {
  OUTPUT_VIDEO_ID,
  keyFor,
  storageUrl,
  extractUrl,
  probeObject,
  headerValue,
  keyRole,
  checkVisibility,
} = require('../lib/pipelineStorage.cjs');

// The caller names a kind, never a path. `video` is fixed in code because it has
// never moved. `data` is deployment configuration (AWS_PIPELINE_DATA_KEY) so the
// frontend can ship before the pipeline team confirms the key, and start working
// the moment the variable is set. Either way the id keyFor substitutes is the
// regex-validated one, so no caller can reach an object of their choosing.
const KINDS = ['video', 'data'];

function json(statusCode, body) {
  return {
    statusCode,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    body: JSON.stringify(body),
  };
}

exports.handler = async function (event) {
  const outputVideoId =
    event.queryStringParameters && event.queryStringParameters.outputVideoId;

  if (!outputVideoId || !OUTPUT_VIDEO_ID.test(outputVideoId)) {
    return json(400, { error: 'Missing or invalid outputVideoId parameter' });
  }

  const kind =
    (event.queryStringParameters && event.queryStringParameters.kind) || 'video';

  if (!KINDS.includes(kind)) {
    return json(400, { error: 'Invalid kind parameter' });
  }

  const apiKey = process.env.AWS_STORAGE_API_KEY;
  const lambdaBaseUrl = process.env.AWS_STORAGE_API_URL;

  if (!apiKey || !lambdaBaseUrl) {
    return json(500, {
      error:
        'AWS storage API not configured. Set AWS_STORAGE_API_KEY and AWS_STORAGE_API_URL in Netlify env vars.',
    });
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;

  if (!supabaseUrl || !anonKey) {
    return json(500, {
      error:
        'Supabase not configured. Set SUPABASE_URL and SUPABASE_ANON_KEY in Netlify env vars.',
    });
  }

  // A service_role key here would bypass RLS and quietly authorize every
  // request. The two keys sit in the same dashboard panel, both labelled "key".
  //
  // keyRole only understands the legacy JWT-format key (three base64url segments
  // with a `role` claim). Supabase's newer sb_publishable_*/sb_secret_* keys are
  // not JWTs, so a correctly configured publishable key also returns null here.
  // The message below says so explicitly rather than only naming the
  // service_role case, so whoever hits this is not sent looking for the wrong
  // problem.
  if (keyRole(anonKey) !== 'anon') {
    return json(500, {
      error:
        'SUPABASE_ANON_KEY must be a JWT-format anon key (a sb_publishable_* key is not a JWT and will fail this check). A service_role key here would bypass RLS and must not be used either.',
    });
  }

  let visibility;
  try {
    visibility = await checkVisibility(
      outputVideoId,
      supabaseUrl,
      anonKey,
      headerValue(event.headers, 'authorization')
    );
  } catch (err) {
    // The detail (a DNS or TLS failure message, for example) is not for the end
    // user: it is parsed out by awsStorageService, rethrown, and rendered in a
    // notifyError toast by EditorView. Log it server-side and return a generic
    // message instead.
    console.error('Authorization check failed:', err);
    return json(502, { error: 'Authorization check failed' });
  }

  // Fail closed by construction: only an explicit 'allow' reaches the Lambda.
  // Any future return value, early return, or refactor slip lands on deny
  // rather than silently falling through to an allow.
  if (visibility !== 'allow') {
    return json(visibility === 'error' ? 502 : 403, {
      error:
        visibility === 'error'
          ? 'Authorization check failed'
          : 'Not authorized for this video',
    });
  }

  // Built here from a validated id. Never taken from the caller.
  const filepath = keyFor(kind, outputVideoId);
  if (!filepath) {
    return json(501, {
      error:
        'Pipeline data is not configured. Set AWS_PIPELINE_DATA_KEY in Netlify env vars to the object key template, using {id} for the pipeline id.',
    });
  }
  const targetUrl = storageUrl(lambdaBaseUrl, filepath);

  try {
    const res = await fetch(targetUrl, {
      headers: { 'x-api-key': apiKey },
    });

    const body = await res.text();

    // The video kind is proxied byte for byte, unchanged from before this
    // function learned about `kind` at all. The data kind is not: the client
    // cannot HEAD a presigned URL (SigV4 binds the method into the signature)
    // and cannot read Content-Range/Accept-Ranges off a cross-origin response
    // (not CORS-safelisted), so this function probes the object itself, where
    // neither restriction applies, and hands back an envelope instead of the
    // raw Lambda body.
    if (kind === 'data' && res.ok) {
      const signed = extractUrl(body);
      if (!signed) {
        return json(502, { error: 'Storage API returned no usable URL' });
      }
      const probe = await probeObject(signed);
      if (!probe) {
        // `noData: true` distinguishes this from the function's other 502s
        // (auth-check failure, an unusable Lambda response, a genuine
        // request failure below): those are real errors, this is not. The
        // client reads this field, never the message text, to decide.
        return json(502, {
          error: 'Pipeline data object is unreachable',
          noData: true,
        });
      }
      return json(200, {
        url: signed,
        size: probe.size,
        acceptsRanges: probe.acceptsRanges,
      });
    }

    return {
      statusCode: res.status,
      headers: {
        'content-type': res.headers.get('content-type') || 'application/json',
        'cache-control': 'no-store',
      },
      body: body,
    };
  } catch (err) {
    // Same reasoning as the authorization-check catch above: the detail (a DNS
    // or TLS failure message, for example) is not for the end user. It is
    // parsed out by awsStorageService, rethrown, and rendered in a notifyError
    // toast by EditorView. Log it server-side and return a generic message
    // instead. 'Storage request failed' rather than 'Proxy error' so the
    // message does not even reveal that a proxy is involved.
    console.error('Storage request failed:', err);
    return json(502, { error: 'Storage request failed' });
  }
};
