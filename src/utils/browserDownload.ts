/**
 * Hand a URL to the browser's own download manager, which saves the response
 * straight to disk with its own progress, pause and resume. For files far too
 * large for the page to hold, such as a match's pipeline data.
 *
 * A followed link, not a fetch: the page never sees the bytes. The response
 * must be one the browser saves rather than shows (not text or JSON), or the
 * editor would navigate away to it. A link's `download` attribute cannot make
 * it so, since browsers ignore it for another origin.
 *
 * The link is in the document while it is clicked: Firefox follows only a
 * link that is.
 */
export function startBrowserDownload(url: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
  }
}
